const crypto = require("crypto");
const { getDatabase, getAuth, ServerValue } = require("../firebaseAdmin");
const { sendNotification } = require("./notifications");

function sanitizeText(value, maxLen) {
    if (typeof value !== "string") return "";
    return value
        .replace(/[\u0000-\u001F\u007F]/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, maxLen);
}

function getRazorpayCredentials() {
    const keyId = (process.env.RAZORPAY_KEY_ID || "").trim();
    const keySecret = (process.env.RAZORPAY_KEY_SECRET || "").trim();
    if (!keyId || !keySecret) {
        return { configured: false, mode: "unconfigured", liveBlocked: false, keyId: null, keySecret: null };
    }
    const isLive = keyId.startsWith("rzp_live_");
    const allowLive = process.env.ALLOW_LIVE_PAYMENTS === "1";
    if (isLive && !allowLive) {
        return { configured: false, mode: "live_blocked", liveBlocked: true, keyId: null, keySecret: null };
    }
    return {
        configured: true,
        mode: isLive ? "live" : "test",
        liveBlocked: false,
        keyId,
        keySecret
    };
}

function getRazorpayWebhookSecret() {
    return (process.env.RAZORPAY_WEBHOOK_SECRET || "").trim();
}

function timingSafeHexMatch(actual, expected) {
    const bufA = Buffer.from(String(actual || ""), "utf8");
    const bufB = Buffer.from(String(expected || ""), "utf8");
    if (!bufA.length || bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
}

function verifyRazorpayPaymentSignature(orderId, paymentId, signature, keySecret) {
    const expected = crypto
        .createHmac("sha256", keySecret)
        .update(`${orderId}|${paymentId}`)
        .digest("hex");
    return timingSafeHexMatch(signature, expected);
}

function verifyRazorpayWebhookSignature(rawBody, signatureHeader, webhookSecret) {
    if (!webhookSecret || !signatureHeader) return false;
    const expected = crypto
        .createHmac("sha256", webhookSecret)
        .update(rawBody)
        .digest("hex");
    return timingSafeHexMatch(String(signatureHeader).trim(), expected);
}

async function razorpayApiRequest(endpointPath, creds, options = {}) {
    if (!creds || !creds.configured) {
        throw new Error("Razorpay credentials are not configured.");
    }
    const authBasic = Buffer.from(`${creds.keyId}:${creds.keySecret}`).toString("base64");
    const headers = {
        "Authorization": "Basic " + authBasic,
        ...(options.body ? { "Content-Type": "application/json" } : {})
    };
    const resp = await fetch(`https://api.razorpay.com/v1${endpointPath}`, {
        method: options.method || "GET",
        headers,
        body: options.body ? JSON.stringify(options.body) : undefined
    });
    const data = await resp.json().catch(() => ({}));
    return { ok: resp.ok, status: resp.status, data };
}

function getPurposeLabel(flowType) {
    if (flowType === "appointments") return "Appointment";
    if (flowType === "orders") return "Medicine Order";
    if (flowType === "lab_bookings") return "Lab Booking";
    return "Hospital Service";
}

/**
 * Idempotently persists a verified Razorpay payment under /payments/{paymentId}
 * along with the operational record (/appointments, /orders, or /lab_bookings)
 * and updates /payment_intents/{orderId}.
 * Prevents duplicates by both razorpayPaymentId and razorpayOrderId.
 */
async function finalizeVerifiedPayment({
    orderId,
    paymentId,
    mode,
    source = "verify_api",
    method = null,
    payerEmail = null,
    payerContact = null
}) {
    const safePaymentId = sanitizeText(paymentId, 64);
    const safeOrderId = sanitizeText(orderId, 64);
    if (!safePaymentId || !/^[a-zA-Z0-9_]+$/.test(safePaymentId)) {
        return { invalidPaymentId: true };
    }
    if (!safeOrderId || !/^[a-zA-Z0-9_]+$/.test(safeOrderId)) {
        return { invalidOrderId: true };
    }

    const rtdb = getDatabase();
    const payRef = rtdb.ref(`payments/${safePaymentId}`);
    const intentRef = rtdb.ref(`payment_intents/${safeOrderId}`);

    const [paySnap, intentSnap] = await Promise.all([
        payRef.once("value"),
        intentRef.once("value")
    ]);

    const existingPay = paySnap.exists() ? (paySnap.val() || {}) : null;
    const nowIso = new Date().toISOString();

    // Prevent duplicate records using razorpayPaymentId
    if (existingPay && (existingPay.status === "Paid" || existingPay.status === "Refunded" || existingPay.status === "Partially Refunded")) {
        const patch = { updatedAtIso: nowIso };
        if (method && !existingPay.method) patch.method = sanitizeText(method, 40);
        if (source === "webhook" && !existingPay.webhookConfirmed) patch.webhookConfirmed = true;
        if (Object.keys(patch).length > 1) {
            await payRef.update(patch);
        }
        return {
            alreadyProcessed: true,
            payment: { ...existingPay, ...patch },
            linkedKey: existingPay.linkedRecordKey || null,
            folder: existingPay.flowType || null
        };
    }

    if (!intentSnap.exists()) {
        return { notFound: true };
    }

    const intent = intentSnap.val() || {};

    // Also guard against replay by orderId if another paymentId already finalized this order
    if (intent.status === "paid" && intent.savedKey) {
        return {
            alreadyProcessed: true,
            payment: existingPay || null,
            linkedKey: intent.savedKey,
            folder: intent.flowType
        };
    }

    const folder = intent.flowType;
    const allowedFolders = new Set(["appointments", "orders", "lab_bookings"]);
    if (!allowedFolders.has(folder) || !intent.pendingRecord) {
        return { invalidIntent: true };
    }

    let authUser = null;
    if (intent.uid) {
        try {
            authUser = await getAuth().getUser(intent.uid);
        } catch (_) {
            authUser = null;
        }
    }

    const patientName =
        intent.pendingRecord.name ||
        intent.pendingRecord.patient_name ||
        (authUser && authUser.displayName) ||
        "Patient";
    const patientEmail =
        (authUser && authUser.email) ||
        payerEmail ||
        "";
    const patientPhone =
        intent.pendingRecord.phone ||
        intent.pendingRecord.patient_phone ||
        payerContact ||
        "";

    const finalRecord = {
        ...intent.pendingRecord,
        uid: intent.uid,
        status: folder === "orders" ? "Paid & Pending" : "Paid",
        paymentGateway: "razorpay",
        paymentMode: mode || intent.paymentMode || "test",
        razorpayOrderId: safeOrderId,
        razorpayPaymentId: safePaymentId,
        paymentMethod: method ? sanitizeText(method, 40) : null,
        paymentVerified: true,
        verifiedAtIso: nowIso
    };

    const savedRef = await rtdb.ref(folder).push(finalRecord);

    const canonicalPayment = {
        paymentId: safePaymentId,
        orderId: safeOrderId,
        razorpayOrderId: safeOrderId,
        razorpayPaymentId: safePaymentId,
        uid: intent.uid || null,
        patientName: sanitizeText(String(patientName), 120),
        email: sanitizeText(String(patientEmail), 254),
        patientEmail: sanitizeText(String(patientEmail), 254),
        patientPhone: sanitizeText(String(patientPhone), 24),
        amount: Number(intent.amountInr || finalRecord.amount || finalRecord.total_bill || 0),
        amountInr: Number(intent.amountInr || finalRecord.amount || finalRecord.total_bill || 0),
        amountPaise: Number(intent.amountPaise || 0),
        currency: "INR",
        flowType: folder,
        purpose: getPurposeLabel(folder),
        summary: intent.summary || getPurposeLabel(folder),
        method: method ? sanitizeText(method, 40) : "razorpay",
        status: "Paid",
        verified: true,
        signatureVerifiedVia: source,
        webhookConfirmed: source === "webhook",
        paymentMode: mode || intent.paymentMode || "test",
        linkedCollection: folder,
        linkedRecordKey: savedRef.key,
        refundAmountInr: 0,
        refundId: null,
        failureReason: null,
        serverTimestamp: ServerValue.TIMESTAMP || Date.now(),
        createdAt: intent.createdAt || new Date().toLocaleString(),
        createdAtIso: intent.createdAtIso || nowIso,
        paidAtIso: nowIso,
        updatedAtIso: nowIso
    };

    await Promise.all([
        payRef.set(canonicalPayment),
        intentRef.update({
            status: "paid",
            razorpayPaymentId: safePaymentId,
            savedKey: savedRef.key,
            verifiedAtIso: nowIso
        })
    ]);

    if (intent.uid) {
        await sendNotification({
            targetUid: intent.uid,
            targetEmail: patientEmail,
            title: folder === "appointments" ? "Appointment Confirmed & Paid" : folder === "orders" ? "Medicine Order Confirmed" : "Lab Test Booked",
            message: `${intent.summary} has been verified (Payment ID: ${safePaymentId}).`,
            category: folder,
            relatedId: savedRef.key
        });
    }

    if (folder === "appointments" && finalRecord.doctorUid) {
        await sendNotification({
            targetUid: finalRecord.doctorUid,
            title: "New Paid Appointment Assigned",
            message: `Patient ${finalRecord.name} booked an appointment with you.`,
            category: "appointments",
            relatedId: savedRef.key
        });
    }

    return {
        alreadyProcessed: false,
        key: savedRef.key,
        folder,
        record: finalRecord,
        payment: canonicalPayment
    };
}

/**
 * Records a failed Razorpay attempt safely without ever overwriting an already Paid transaction.
 */
async function recordFailedPayment({
    orderId,
    paymentId = null,
    reason = "Payment failed at gateway.",
    method = null,
    source = "checkout"
}) {
    const safeOrderId = sanitizeText(orderId, 64);
    const safePaymentId = paymentId && /^[a-zA-Z0-9_]+$/.test(String(paymentId).trim())
        ? String(paymentId).trim().slice(0, 64)
        : null;
    const safeReason = sanitizeText(reason, 240) || "Payment failed at gateway.";
    const nowIso = new Date().toISOString();

    if (!safeOrderId || !/^[a-zA-Z0-9_]+$/.test(safeOrderId)) {
        return { invalidOrderId: true };
    }

    const rtdb = getDatabase();
    const intentRef = rtdb.ref(`payment_intents/${safeOrderId}`);
    const intentSnap = await intentRef.once("value");
    const intent = intentSnap.exists() ? (intentSnap.val() || {}) : null;

    if (intent && intent.status === "paid") {
        return { alreadyPaid: true };
    }

    const ops = [];
    if (intentSnap.exists()) {
        ops.push(intentRef.update({
            status: "failed",
            razorpayPaymentId: safePaymentId || intent.razorpayPaymentId || null,
            failureReason: safeReason,
            lastAttemptIso: nowIso
        }));
    }

    if (safePaymentId) {
        const payRef = rtdb.ref(`payments/${safePaymentId}`);
        const paySnap = await payRef.once("value");
        const existingPay = paySnap.exists() ? (paySnap.val() || {}) : {};
        if (existingPay.status !== "Paid" && existingPay.status !== "Refunded" && existingPay.status !== "Partially Refunded") {
            let patientEmail = existingPay.patientEmail || existingPay.email || "";
            let patientName = existingPay.patientName || (intent && intent.pendingRecord && (intent.pendingRecord.name || intent.pendingRecord.patient_name)) || "Patient";
            if (!patientEmail && intent && intent.uid) {
                try {
                    const u = await getAuth().getUser(intent.uid);
                    patientEmail = u.email || "";
                    if (!patientName || patientName === "Patient") patientName = u.displayName || patientName;
                } catch (_) {}
            }

            ops.push(payRef.set({
                paymentId: safePaymentId,
                orderId: safeOrderId,
                razorpayOrderId: safeOrderId,
                razorpayPaymentId: safePaymentId,
                uid: (intent && intent.uid) || existingPay.uid || null,
                patientName: sanitizeText(String(patientName), 120),
                email: sanitizeText(String(patientEmail), 254),
                patientEmail: sanitizeText(String(patientEmail), 254),
                amount: Number((intent && intent.amountInr) || existingPay.amountInr || 0),
                amountInr: Number((intent && intent.amountInr) || existingPay.amountInr || 0),
                currency: "INR",
                flowType: (intent && intent.flowType) || existingPay.flowType || "",
                purpose: getPurposeLabel(intent && intent.flowType),
                summary: (intent && intent.summary) || existingPay.summary || "Payment Attempt",
                method: method ? sanitizeText(method, 40) : (existingPay.method || null),
                status: "Failed",
                verified: false,
                webhookConfirmed: source === "webhook",
                paymentMode: (intent && intent.paymentMode) || "test",
                failureReason: safeReason,
                serverTimestamp: ServerValue.TIMESTAMP || Date.now(),
                createdAtIso: (intent && intent.createdAtIso) || nowIso,
                updatedAtIso: nowIso
            }));
        }
    }

    await Promise.all(ops);

    if (intent && intent.uid) {
        await sendNotification({
            targetUid: intent.uid,
            title: "Payment Failed",
            message: `Payment for ${intent.summary || safeOrderId} failed: ${safeReason}`,
            category: "payments",
            relatedId: safePaymentId || safeOrderId
        });
    }

    return { recorded: true, orderId: safeOrderId, paymentId: safePaymentId };
}

module.exports = {
    sanitizeText,
    getRazorpayCredentials,
    getRazorpayWebhookSecret,
    verifyRazorpayPaymentSignature,
    verifyRazorpayWebhookSignature,
    razorpayApiRequest,
    getPurposeLabel,
    finalizeVerifiedPayment,
    recordFailedPayment
};
