const express = require("express");
const { getDatabase, ServerValue } = require("../firebaseAdmin");
const { requireAdminSdkReady } = require("../middleware/auth");
const { sendNotification } = require("../utils/notifications");
const {
    sanitizeText,
    getRazorpayCredentials,
    getRazorpayWebhookSecret,
    verifyRazorpayWebhookSignature,
    finalizeVerifiedPayment,
    recordFailedPayment
} = require("../utils/razorpay");

const router = express.Router();

/**
 * POST /api/webhooks/razorpay
 * Mounted BEFORE global express.json() so raw Buffer is preserved for HMAC-SHA256 verification.
 */
router.post("/razorpay", requireAdminSdkReady, async (req, res) => {
    try {
        const webhookSecret = getRazorpayWebhookSecret();
        if (!webhookSecret) {
            console.warn("[VITALDESK][Webhook] Request received while RAZORPAY_WEBHOOK_SECRET is not configured.");
            return res.status(503).json({
                error: "RAZORPAY_WEBHOOK_SECRET is not configured on the server."
            });
        }

        const signature = req.headers["x-razorpay-signature"];
        const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from(String(req.body || ""), "utf8");
        if (!verifyRazorpayWebhookSignature(rawBody, signature, webhookSecret)) {
            console.warn("[VITALDESK][Webhook] Invalid Razorpay webhook HMAC signature rejected.");
            return res.status(400).json({ error: "Invalid Razorpay webhook signature." });
        }

        let eventPayload;
        try {
            eventPayload = JSON.parse(rawBody.toString("utf8"));
        } catch (parseErr) {
            console.warn("[VITALDESK][Webhook] Malformed webhook JSON payload:", parseErr.message);
            return res.status(400).json({ error: "Malformed webhook JSON payload." });
        }

        const eventName = sanitizeText(eventPayload && eventPayload.event, 80);
        const paymentEntity =
            eventPayload &&
            eventPayload.payload &&
            eventPayload.payload.payment &&
            eventPayload.payload.payment.entity;
        const orderEntity =
            eventPayload &&
            eventPayload.payload &&
            eventPayload.payload.order &&
            eventPayload.payload.order.entity;
        const refundEntity =
            eventPayload &&
            eventPayload.payload &&
            eventPayload.payload.refund &&
            eventPayload.payload.refund.entity;

        const rtdb = getDatabase();
        const rzpCreds = getRazorpayCredentials();

        if (eventName === "payment.captured" || eventName === "order.paid") {
            const orderId = sanitizeText(
                (paymentEntity && paymentEntity.order_id) || (orderEntity && orderEntity.id),
                64
            );
            const paymentId = sanitizeText(paymentEntity && paymentEntity.id, 64);

            if (orderId && paymentId && /^[a-zA-Z0-9_]+$/.test(orderId) && /^[a-zA-Z0-9_]+$/.test(paymentId)) {
                const outcome = await finalizeVerifiedPayment({
                    orderId,
                    paymentId,
                    mode: rzpCreds.mode !== "unconfigured" ? rzpCreds.mode : "test",
                    source: "webhook",
                    method: paymentEntity && paymentEntity.method,
                    payerEmail: paymentEntity && paymentEntity.email,
                    payerContact: paymentEntity && paymentEntity.contact
                });
                return res.json({
                    received: true,
                    event: eventName,
                    paymentId,
                    status: outcome.alreadyProcessed ? "duplicate_ignored" : outcome.notFound ? "unknown_order" : "recorded"
                });
            }
            return res.json({ received: true, event: eventName, status: "ignored_missing_ids" });
        }

        if (eventName === "payment.failed" && paymentEntity) {
            const orderId = sanitizeText(paymentEntity.order_id, 64);
            const paymentId = sanitizeText(paymentEntity.id, 64);
            const reason = sanitizeText(paymentEntity.error_description || paymentEntity.error_reason || "Payment failed at gateway", 240);
            const method = sanitizeText(paymentEntity.method, 40) || null;

            await recordFailedPayment({
                orderId,
                paymentId,
                reason,
                method,
                source: "webhook"
            });
            return res.json({ received: true, event: eventName, paymentId: paymentId || null });
        }

        if ((eventName === "refund.created" || eventName === "refund.processed") && refundEntity) {
            const paymentId = sanitizeText(refundEntity.payment_id, 64);
            const refundId = sanitizeText(refundEntity.id, 64);
            const refundAmountInr = Math.round(Number(refundEntity.amount || 0)) / 100;
            const nowIso = new Date().toISOString();

            if (paymentId && /^[a-zA-Z0-9_]+$/.test(paymentId)) {
                const directSnap = await rtdb.ref(`payments/${paymentId}`).once("value");
                let matchedKey = directSnap.exists() ? paymentId : null;
                let matchedVal = directSnap.exists() ? (directSnap.val() || {}) : null;

                if (!matchedVal) {
                    const paymentsSnap = await rtdb.ref("payments").once("value");
                    paymentsSnap.forEach((child) => {
                        const v = child.val();
                        if (v && v.razorpayPaymentId === paymentId) {
                            matchedKey = child.key;
                            matchedVal = v;
                        }
                    });
                }

                if (matchedKey && matchedVal) {
                    const totalPaid = Number(matchedVal.amountInr || matchedVal.amount || 0);
                    const nextStatus = totalPaid > 0 && refundAmountInr < totalPaid ? "Partially Refunded" : "Refunded";

                    await rtdb.ref(`payments/${matchedKey}`).update({
                        status: nextStatus,
                        refundAmountInr,
                        refundId,
                        webhookConfirmed: true,
                        refundedAtIso: nowIso,
                        updatedAtIso: nowIso,
                        serverTimestamp: ServerValue.TIMESTAMP || Date.now()
                    });

                    if (matchedVal.linkedCollection && matchedVal.linkedRecordKey) {
                        await rtdb.ref(`${matchedVal.linkedCollection}/${matchedVal.linkedRecordKey}`).update({
                            paymentStatus: nextStatus,
                            refundAmountInr,
                            refundId
                        });
                    }

                    if (matchedVal.uid) {
                        await sendNotification({
                            targetUid: matchedVal.uid,
                            targetEmail: matchedVal.patientEmail || matchedVal.email,
                            title: `Payment ${nextStatus}`,
                            message: `Refund of ₹${refundAmountInr} for ${matchedVal.summary || matchedKey} has been processed.`,
                            category: "payments",
                            relatedId: matchedKey
                        });
                    }
                }
            }
            return res.json({ received: true, event: eventName });
        }

        return res.json({ received: true, event: eventName || "unhandled" });
    } catch (err) {
        console.error("[VITALDESK][Webhook] /api/webhooks/razorpay processing error:", err);
        return res.status(500).json({ error: "Webhook processing failed." });
    }
});

module.exports = router;
