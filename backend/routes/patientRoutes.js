const express = require("express");
const { getAuth, getDatabase, getStorage, ServerValue, normalizeRole } = require("../firebaseAdmin");
const { verifyFirebaseToken } = require("../middleware/auth");
const {
    APPOINTMENT_FEE_INR,
    LAB_BOOKING_FEE_INR,
    MEDICINE_CATALOG,
    getMedicinePrice,
    resolveMedicineEntry,
    getLiveMedicineCatalogMap,
    resolveDoctorConsultationFee
} = require("../utils/pricing");
const { sendNotification } = require("../utils/notifications");
const {
    sanitizeText,
    getRazorpayCredentials,
    verifyRazorpayPaymentSignature,
    razorpayApiRequest,
    finalizeVerifiedPayment,
    recordFailedPayment
} = require("../utils/razorpay");

const router = express.Router();

// Every patient endpoint requires a verified, non-revoked Firebase ID token
router.use(verifyFirebaseToken);

const MAX_PRESCRIPTION_BYTES = 5 * 1024 * 1024; // 5 MB

function detectFileSignature(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 4) return null;
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
    if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return "image/png";
    if (buf.subarray(0, 5).toString("ascii") === "%PDF-") return "application/pdf";
    return null;
}

async function fetchUserOwnedCollection(collectionName, uid) {
    const snap = await getDatabase().ref(collectionName).once("value");
    const items = [];
    snap.forEach((child) => {
        const val = child.val();
        if (val && typeof val === "object" && val.uid === uid) {
            items.push({ key: child.key, ...val });
        }
    });
    return items.reverse();
}

async function buildValidatedOrderPayload(flowType, input, uid) {
    if (flowType === "orders") {
        const medicine = sanitizeText(input.medicine, 120) || "Paracetamol";
        const quantity = Number(input.quantity);
        const address = sanitizeText(input.address, 300);

        if (!Number.isInteger(quantity) || quantity < 1 || quantity > 100) {
            return { error: "Quantity must be an integer between 1 and 100." };
        }
        if (address.length < 5) {
            return { error: "Please provide a valid delivery address (at least 5 characters)." };
        }

        const entry = await resolveMedicineEntry(medicine);
        if (!entry.active || entry.availability === "Out of Stock") {
            return { error: `${entry.name} is currently out of stock or unavailable.` };
        }

        const prescriptionKey = sanitizeText(input.prescriptionKey, 128);
        let verifiedPrescriptionKey = null;
        if (prescriptionKey) {
            if (!/^[a-zA-Z0-9_-]+$/.test(prescriptionKey)) {
                return { error: "Invalid prescription reference." };
            }
            const rxSnap = await getDatabase().ref(`uploaded_prescriptions/${prescriptionKey}`).once("value");
            if (!rxSnap.exists() || (rxSnap.val() || {}).uid !== uid) {
                return { error: "Selected prescription record was not found for your account." };
            }
            verifiedPrescriptionKey = prescriptionKey;
        }

        if (entry.requiresPrescription && !verifiedPrescriptionKey) {
            return {
                error: `${entry.name} is a prescription medicine. Please select an uploaded doctor prescription before ordering.`
            };
        }

        const unitPrice = entry.price;
        const totalBill = quantity * unitPrice;
        const orderId = sanitizeText(input.id, 32) || ("ORD" + Math.floor(100000 + Math.random() * 900000));

        return {
            amountInr: totalBill,
            summary: `Medicine: ${entry.name} x ${quantity}`,
            record: {
                uid,
                id: orderId,
                medicine: entry.name,
                category: entry.category,
                requiresPrescription: Boolean(entry.requiresPrescription),
                prescriptionKey: verifiedPrescriptionKey,
                quantity,
                unit_price: unitPrice,
                address,
                total_bill: totalBill,
                status: "Paid & Pending",
                date: new Date().toLocaleString(),
                createdAtIso: new Date().toISOString()
            }
        };
    }

    if (flowType === "lab_bookings") {
        const testType = sanitizeText(input.test_type, 100);
        const patientName = sanitizeText(input.patient_name, 100);
        const patientPhone = sanitizeText(input.patient_phone, 24);

        if (testType.length < 2) {
            return { error: "Valid lab test type is required." };
        }
        if (patientName.length < 2) {
            return { error: "Valid patient name is required." };
        }
        if (!/^[0-9+\-\s()]{7,20}$/.test(patientPhone)) {
            return { error: "Valid contact phone number (7–20 digits) is required." };
        }

        const labId = sanitizeText(input.id, 32) || ("LAB" + Math.floor(100000 + Math.random() * 900000));
        return {
            amountInr: LAB_BOOKING_FEE_INR,
            summary: `Lab Test: ${testType}`,
            record: {
                uid,
                id: labId,
                test_type: testType,
                patient_name: patientName,
                patient_phone: patientPhone,
                amount: LAB_BOOKING_FEE_INR,
                booking_time: new Date().toLocaleString(),
                status: "Paid",
                createdAtIso: new Date().toISOString()
            }
        };
    }

    if (flowType === "appointments") {
        const name = sanitizeText(input.name, 100);
        const phone = sanitizeText(input.phone, 24);
        const doctor = sanitizeText(input.doctor, 100);
        const requestedDoctorUid = sanitizeText(input.doctorUid, 128);

        if (name.length < 2) {
            return { error: "Valid patient name is required." };
        }
        if (!/^[0-9+\-\s()]{7,20}$/.test(phone)) {
            return { error: "Valid phone number (7–20 digits) is required." };
        }
        if (doctor.length < 2) {
            return { error: "Please select a doctor." };
        }

        const doctorId = sanitizeText(input.doctorId, 128);
        const appointmentDate = sanitizeText(input.appointmentDate, 40);
        const appointmentSlot = sanitizeText(input.appointmentSlot, 60);

        let verifiedDoctorUid = null;
        const docLookup = await resolveDoctorConsultationFee({
            doctorId,
            doctorUid: requestedDoctorUid,
            doctorName: doctor
        });
        const lookupUid = requestedDoctorUid || (docLookup.doctorProfile && docLookup.doctorProfile.doctorUid) || "";
        if (lookupUid) {
            try {
                const docUser = await getAuth().getUser(lookupUid);
                const docRole = normalizeRole(docUser.customClaims && docUser.customClaims.role);
                if (docRole === "doctor" && !docUser.disabled) {
                    verifiedDoctorUid = docUser.uid;
                }
            } catch (_) {
                verifiedDoctorUid = null;
            }
        }

        const feeInr = docLookup.feeInr || APPOINTMENT_FEE_INR;
        return {
            amountInr: feeInr,
            summary: `Consultation: ${doctor}`,
            record: {
                uid,
                name,
                phone,
                doctor,
                doctorId: (docLookup.doctorProfile && docLookup.doctorProfile.id) || doctorId || null,
                doctorUid: verifiedDoctorUid,
                appointmentDate: appointmentDate || null,
                appointmentSlot: appointmentSlot || null,
                amount: feeInr,
                createdAt: new Date().toLocaleString(),
                status: "Paid",
                createdAtIso: new Date().toISOString()
            }
        };
    }

    return { error: "Invalid payment flowType. Expected orders, lab_bookings, or appointments." };
}

/**
 * GET /api/patient/payment/config
 * Returns public Razorpay mode/keyId (never secrets) and server-authoritative pricing catalog.
 */
router.get("/payment/config", async (req, res) => {
    const rzp = getRazorpayCredentials();
    const liveMedicines = await getLiveMedicineCatalogMap();
    return res.json({
        configured: rzp.configured,
        mode: rzp.mode,
        liveBlocked: rzp.liveBlocked,
        keyId: rzp.keyId,
        fees: {
            appointment: APPOINTMENT_FEE_INR,
            lab: LAB_BOOKING_FEE_INR
        },
        medicinePrices: liveMedicines
    });
});

/**
 * POST /api/patient/payment/create-order
 * Creates a verified Razorpay order on the backend and records a pending payment_intent under req.user.uid.
 */
router.post("/payment/create-order", async (req, res) => {
    try {
        const rzp = getRazorpayCredentials();
        if (!rzp.configured) {
            return res.status(503).json({
                error: rzp.liveBlocked
                    ? "Live Razorpay keys detected without ALLOW_LIVE_PAYMENTS=1. Configure Razorpay Test Mode credentials (rzp_test_*) in .env."
                    : "Payment gateway not configured. Configure RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET (Test Mode) in .env."
            });
        }

        const flowType = sanitizeText(req.body && req.body.flowType, 32);
        const input = (req.body && req.body.data && typeof req.body.data === "object") ? req.body.data : {};
        const validated = await buildValidatedOrderPayload(flowType, input, req.user.uid);
        if (validated.error) {
            return res.status(400).json({ error: validated.error });
        }

        const amountPaise = Math.round(validated.amountInr * 100);
        const receipt = `vd_${flowType.slice(0, 6)}_${Date.now()}`.slice(0, 40);
        const authBasic = Buffer.from(`${rzp.keyId}:${rzp.keySecret}`).toString("base64");

        const rzpRes = await fetch("https://api.razorpay.com/v1/orders", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "Authorization": "Basic " + authBasic
            },
            body: JSON.stringify({
                amount: amountPaise,
                currency: "INR",
                receipt,
                notes: {
                    uid: req.user.uid,
                    flowType
                }
            })
        });

        const rzpOrder = await rzpRes.json().catch(() => ({}));
        if (!rzpRes.ok || !rzpOrder.id) {
            console.error("[VITALDESK][Razorpay] Order creation rejected by Razorpay:", {
                uid: req.user.uid,
                flowType,
                status: rzpRes.status,
                error: (rzpOrder && rzpOrder.error && rzpOrder.error.description) || "Unknown Razorpay error"
            });
            return res.status(502).json({
                error: (rzpOrder && rzpOrder.error && rzpOrder.error.description) || "Failed to initialize Razorpay order."
            });
        }

        const nowIso = new Date().toISOString();
        await getDatabase().ref(`payment_intents/${rzpOrder.id}`).set({
            uid: req.user.uid,
            flowType,
            amountInr: validated.amountInr,
            amountPaise: rzpOrder.amount,
            summary: validated.summary,
            paymentMode: rzp.mode,
            pendingRecord: validated.record,
            status: "created",
            serverTimestamp: ServerValue.TIMESTAMP || Date.now(),
            createdAt: new Date().toLocaleString(),
            createdAtIso: nowIso
        });

        return res.status(201).json({
            orderId: rzpOrder.id,
            amount: rzpOrder.amount,
            amountInr: validated.amountInr,
            currency: rzpOrder.currency || "INR",
            keyId: rzp.keyId,
            mode: rzp.mode,
            flowType,
            summary: validated.summary
        });
    } catch (err) {
        console.error("[VITALDESK] /api/patient/payment/create-order error:", err.message);
        return res.status(500).json({ error: "Failed to create payment order." });
    }
});

/**
 * POST /api/patient/payment/verify
 * Verifies Razorpay HMAC-SHA256 signature server-side BEFORE marking any booking/order Paid.
 */
router.post("/payment/verify", async (req, res) => {
    try {
        const rzp = getRazorpayCredentials();
        if (!rzp.configured) {
            return res.status(503).json({
                error: "Payment gateway is not configured on the server."
            });
        }

        const orderId = sanitizeText(req.body && req.body.razorpay_order_id, 64);
        const paymentId = sanitizeText(req.body && req.body.razorpay_payment_id, 64);
        const signature = sanitizeText(req.body && req.body.razorpay_signature, 128);

        if (!orderId || !paymentId || !signature || !/^[a-zA-Z0-9_]+$/.test(orderId) || !/^[a-zA-Z0-9_]+$/.test(paymentId)) {
            console.warn("[VITALDESK][Razorpay] Missing or malformed /verify payload:", { uid: req.user.uid, orderId, paymentId });
            return res.status(400).json({ error: "Missing Razorpay payment verification parameters." });
        }

        const rtdb = getDatabase();
        const intentRef = rtdb.ref(`payment_intents/${orderId}`);
        const [intentSnap, existingPaySnap] = await Promise.all([
            intentRef.once("value"),
            rtdb.ref(`payments/${paymentId}`).once("value")
        ]);

        if (existingPaySnap.exists()) {
            const existingPay = existingPaySnap.val() || {};
            if (existingPay.status === "Paid" || existingPay.status === "Refunded" || existingPay.status === "Partially Refunded") {
                console.warn("[VITALDESK][Razorpay] Duplicate verification attempt blocked by paymentId:", { uid: req.user.uid, paymentId, orderId });
                return res.status(409).json({ error: "This Razorpay payment ID has already been verified and recorded." });
            }
        }

        if (!intentSnap.exists()) {
            console.warn("[VITALDESK][Razorpay] Payment intent not found during /verify:", { uid: req.user.uid, orderId, paymentId });
            return res.status(404).json({ error: "Payment order intent not found." });
        }

        const intent = intentSnap.val() || {};
        if (intent.uid !== req.user.uid) {
            console.warn("[VITALDESK][Razorpay] Unauthorized /verify user mismatch:", { callerUid: req.user.uid, ownerUid: intent.uid, orderId });
            return res.status(403).json({ error: "Forbidden: Payment order does not belong to your account." });
        }
        if (intent.status === "paid" && intent.savedKey) {
            console.warn("[VITALDESK][Razorpay] Duplicate order replay blocked:", { uid: req.user.uid, orderId, paymentId });
            return res.status(409).json({ error: "This payment order has already been verified and recorded." });
        }

        if (!verifyRazorpayPaymentSignature(orderId, paymentId, signature, rzp.keySecret)) {
            console.warn("[VITALDESK][Razorpay] Invalid HMAC signature rejected:", { uid: req.user.uid, orderId, paymentId });
            await recordFailedPayment({
                orderId,
                paymentId,
                reason: "Invalid HMAC signature verification attempt.",
                source: "verify_api"
            });
            await intentRef.update({ status: "signature_failed" });
            return res.status(400).json({ error: "Invalid payment signature. Record was NOT marked as Paid." });
        }

        // Fetch authoritative payment method & payer metadata directly from Razorpay Payments API
        let fetchedMethod = null;
        let fetchedEmail = null;
        let fetchedContact = null;
        try {
            const pDetails = await razorpayApiRequest(`/payments/${encodeURIComponent(paymentId)}`, rzp);
            if (pDetails.ok && pDetails.data) {
                fetchedMethod = pDetails.data.method || null;
                fetchedEmail = pDetails.data.email || null;
                fetchedContact = pDetails.data.contact || null;
            } else {
                console.warn("[VITALDESK][Razorpay] Payment detail lookup returned non-OK status:", { paymentId, status: pDetails.status });
            }
        } catch (fetchErr) {
            console.warn("[VITALDESK][Razorpay] Payment method enrichment skipped:", fetchErr.message);
        }

        const finalized = await finalizeVerifiedPayment({
            orderId,
            paymentId,
            mode: rzp.mode,
            source: "verify_api",
            method: fetchedMethod,
            payerEmail: fetchedEmail,
            payerContact: fetchedContact
        });

        if (finalized.alreadyProcessed) {
            return res.status(409).json({ error: "This payment order has already been verified and recorded." });
        }
        if (finalized.invalidIntent || finalized.notFound || finalized.invalidPaymentId) {
            console.error("[VITALDESK][Razorpay] Finalization failed due to invalid intent:", { orderId, paymentId });
            return res.status(400).json({ error: "Invalid payment intent record." });
        }

        return res.status(201).json({
            success: true,
            verified: true,
            key: finalized.key,
            folder: finalized.folder,
            record: finalized.record,
            payment: finalized.payment
        });
    } catch (err) {
        console.error("[VITALDESK][Razorpay] /api/patient/payment/verify unexpected error:", err);
        return res.status(500).json({ error: "Failed to verify payment signature." });
    }
});

/**
 * POST /api/patient/payment/failed
 * Records a failed Razorpay checkout attempt against a pending payment_intent owned by req.user.uid.
 */
router.post("/payment/failed", async (req, res) => {
    try {
        const orderId = sanitizeText(req.body && req.body.razorpay_order_id, 64);
        const paymentId = sanitizeText(req.body && req.body.razorpay_payment_id, 64);
        const reason = sanitizeText(req.body && req.body.reason, 240) || "Payment failed during checkout.";

        if (!orderId || !/^[a-zA-Z0-9_]+$/.test(orderId)) {
            return res.status(400).json({ error: "Valid razorpay_order_id is required." });
        }

        const rtdb = getDatabase();
        const intentSnap = await rtdb.ref(`payment_intents/${orderId}`).once("value");
        if (!intentSnap.exists()) {
            return res.status(404).json({ error: "Payment order intent not found." });
        }
        const intent = intentSnap.val() || {};
        if (intent.uid !== req.user.uid) {
            return res.status(403).json({ error: "Forbidden: Payment order does not belong to your account." });
        }
        if (intent.status === "paid") {
            return res.status(409).json({ error: "Cannot mark an already Paid order as Failed." });
        }

        await recordFailedPayment({
            orderId,
            paymentId,
            reason,
            source: "checkout_failed"
        });

        return res.json({ orderId, paymentId: paymentId || null, status: "Failed" });
    } catch (err) {
        console.error("[VITALDESK][Razorpay] /api/patient/payment/failed error:", err);
        return res.status(500).json({ error: "Failed to record payment failure." });
    }
});

/**
 * Legacy endpoint /api/patient/payment disabled from marking unverified records Paid.
 */
router.post("/payment", (req, res) => {
    const rzp = getRazorpayCredentials();
    return res.status(rzp.configured ? 400 : 503).json({
        error: rzp.configured
            ? "Unverified direct payments are disabled. Complete checkout via /api/patient/payment/create-order and /api/patient/payment/verify."
            : "Payment gateway is not configured. Configure Razorpay Test Mode keys (RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET) in .env."
    });
});

/**
 * GET /api/patient/appointments
 */
router.get("/appointments", async (req, res) => {
    try {
        const appointments = await fetchUserOwnedCollection("appointments", req.user.uid);
        return res.json({ appointments });
    } catch (err) {
        console.error("[VITALDESK] /api/patient/appointments error:", err.message);
        return res.status(500).json({ error: "Failed to load your appointments." });
    }
});

/**
 * PATCH /api/patient/appointments/:key/cancel
 * Allows authenticated patient to cancel ONLY their own non-completed appointment.
 */
router.patch("/appointments/:key/cancel", async (req, res) => {
    try {
        const key = String(req.params.key || "").trim();
        if (!key || !/^[a-zA-Z0-9_-]+$/.test(key)) {
            return res.status(400).json({ error: "Invalid appointment key." });
        }

        const apptRef = getDatabase().ref(`appointments/${key}`);
        const snap = await apptRef.once("value");
        if (!snap.exists()) {
            return res.status(404).json({ error: "Appointment not found." });
        }

        const record = snap.val() || {};
        if (record.uid !== req.user.uid) {
            return res.status(403).json({ error: "Forbidden: You can only cancel your own appointments." });
        }

        if (record.status === "Completed" || record.status === "Cancelled") {
            return res.status(400).json({ error: `Cannot cancel an appointment that is already ${record.status}.` });
        }

        const cancelledAtIso = new Date().toISOString();
        await apptRef.update({
            status: "Cancelled",
            cancelledAtIso,
            cancelledByUid: req.user.uid
        });

        await sendNotification({
            targetUid: req.user.uid,
            targetEmail: req.user.email,
            title: "Appointment Cancelled",
            message: `Your appointment with ${record.doctor || "Doctor"} has been cancelled.`,
            category: "appointments",
            relatedId: key
        });

        if (record.doctorUid) {
            await sendNotification({
                targetUid: record.doctorUid,
                title: "Appointment Cancelled by Patient",
                message: `Appointment for ${record.name || "Patient"} was cancelled by the patient.`,
                category: "appointments",
                relatedId: key
            });
        }

        return res.json({ key, status: "Cancelled", cancelledAtIso });
    } catch (err) {
        console.error("[VITALDESK] /api/patient/appointments/:key/cancel error:", err.message);
        return res.status(500).json({ error: "Failed to cancel appointment." });
    }
});

/**
 * GET /api/patient/orders
 */
router.get("/orders", async (req, res) => {
    try {
        const orders = await fetchUserOwnedCollection("orders", req.user.uid);
        return res.json({ orders });
    } catch (err) {
        console.error("[VITALDESK] /api/patient/orders error:", err.message);
        return res.status(500).json({ error: "Failed to load your orders." });
    }
});

/**
 * GET /api/patient/lab-bookings
 */
router.get("/lab-bookings", async (req, res) => {
    try {
        const labBookings = await fetchUserOwnedCollection("lab_bookings", req.user.uid);
        return res.json({ labBookings });
    } catch (err) {
        console.error("[VITALDESK] /api/patient/lab-bookings error:", err.message);
        return res.status(500).json({ error: "Failed to load your lab bookings." });
    }
});

/**
 * GET /api/patient/prescriptions
 */
router.get("/prescriptions", async (req, res) => {
    try {
        const prescriptions = await fetchUserOwnedCollection("uploaded_prescriptions", req.user.uid);
        return res.json({ prescriptions });
    } catch (err) {
        console.error("[VITALDESK] GET /api/patient/prescriptions error:", err.message);
        return res.status(500).json({ error: "Failed to load your prescriptions." });
    }
});

/**
 * POST /api/patient/prescriptions
 * Validates JPG/PNG/PDF bytes, uploads to Firebase Storage, and saves secure reference in RTDB.
 */
router.post("/prescriptions", async (req, res) => {
    try {
        const rawName = sanitizeText(req.body && req.body.patient_file_name, 200);
        const details = sanitizeText(req.body && req.body.details, 500);
        const rawBase64 = typeof (req.body && req.body.file_base64) === "string" ? req.body.file_base64.trim() : "";

        if (!rawName) {
            return res.status(400).json({ error: "Prescription file name is required." });
        }
        if (!rawBase64) {
            return res.status(400).json({ error: "Prescription file content (JPG, PNG, or PDF) is required." });
        }

        const base64Body = rawBase64.replace(/^data:[^;]+;base64,/i, "");
        const fileBuffer = Buffer.from(base64Body, "base64");
        if (!fileBuffer.length || fileBuffer.length > MAX_PRESCRIPTION_BYTES) {
            return res.status(400).json({ error: "Prescription file must be non-empty and at most 5 MB." });
        }

        const detectedMime = detectFileSignature(fileBuffer);
        if (!detectedMime) {
            return res.status(400).json({ error: "Unsupported file format. Only valid JPG, PNG, and PDF files are allowed." });
        }

        const safeFileName = rawName.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120) || "prescription";
        const storagePath = `prescriptions/${req.user.uid}/${Date.now()}_${safeFileName}`;

        const bucket = getStorage().bucket();
        const [bucketExists] = await bucket.exists();
        if (!bucketExists) {
            return res.status(503).json({
                error: "Firebase Storage bucket is not initialized in Firebase Console yet. Enable Storage for vitaldesk-88ef4 before uploading prescriptions."
            });
        }

        await bucket.file(storagePath).save(fileBuffer, {
            resumable: false,
            metadata: {
                contentType: detectedMime,
                metadata: {
                    ownerUid: req.user.uid
                }
            }
        });

        const record = {
            uid: req.user.uid,
            patient_file_name: safeFileName,
            file_type: detectedMime,
            file_size: fileBuffer.length,
            storagePath,
            details,
            status: "Recorded on Cloud",
            time: new Date().toLocaleString(),
            createdAtIso: new Date().toISOString()
        };

        const ref = await getDatabase().ref("uploaded_prescriptions").push(record);

        await sendNotification({
            targetUid: req.user.uid,
            targetEmail: req.user.email,
            title: "Prescription Uploaded",
            message: `Your prescription (${safeFileName}) has been securely stored for medical review.`,
            category: "uploaded_prescriptions",
            relatedId: ref.key
        });

        return res.status(201).json({ success: true, key: ref.key, record });
    } catch (err) {
        console.error("[VITALDESK] POST /api/patient/prescriptions error:", err.message);
        return res.status(500).json({ error: "Failed to upload prescription." });
    }
});

/**
 * GET /api/patient/prescriptions/:key/file
 * Streams a patient's own stored prescription file from Firebase Storage.
 */
router.get("/prescriptions/:key/file", async (req, res) => {
    try {
        const key = String(req.params.key || "").trim();
        if (!key || !/^[a-zA-Z0-9_-]+$/.test(key)) {
            return res.status(400).json({ error: "Invalid prescription key." });
        }

        const snap = await getDatabase().ref(`uploaded_prescriptions/${key}`).once("value");
        if (!snap.exists()) {
            return res.status(404).json({ error: "Prescription record not found." });
        }

        const record = snap.val() || {};
        if (record.uid !== req.user.uid) {
            return res.status(403).json({ error: "Forbidden: You can only view your own prescription files." });
        }
        if (!record.storagePath) {
            return res.status(404).json({ error: "No binary file stored for this legacy metadata record." });
        }

        const file = getStorage().bucket().file(record.storagePath);
        const [exists] = await file.exists();
        if (!exists) {
            return res.status(404).json({ error: "Stored file not found in Firebase Storage." });
        }

        const [buffer] = await file.download();
        res.setHeader("Content-Type", record.file_type || "application/octet-stream");
        res.setHeader("Content-Disposition", `inline; filename="${(record.patient_file_name || "prescription").replace(/"/g, "")}"`);
        return res.send(buffer);
    } catch (err) {
        console.error("[VITALDESK] GET /api/patient/prescriptions/:key/file error:", err.message);
        return res.status(500).json({ error: "Failed to download prescription file." });
    }
});

/**
 * GET /api/patient/notifications
 */
router.get("/notifications", async (req, res) => {
    try {
        const snap = await getDatabase().ref(`notifications/${req.user.uid}`).once("value");
        const notifications = [];
        snap.forEach((child) => {
            const val = child.val();
            if (val && typeof val === "object") {
                notifications.push({ key: child.key, ...val });
            }
        });
        return res.json({ notifications: notifications.reverse() });
    } catch (err) {
        console.error("[VITALDESK] GET /api/patient/notifications error:", err.message);
        return res.status(500).json({ error: "Failed to load notifications." });
    }
});

/**
 * PATCH /api/patient/notifications/:key/read
 */
router.patch("/notifications/:key/read", async (req, res) => {
    try {
        const key = String(req.params.key || "").trim();
        if (!key || !/^[a-zA-Z0-9_-]+$/.test(key)) {
            return res.status(400).json({ error: "Invalid notification key." });
        }
        const nRef = getDatabase().ref(`notifications/${req.user.uid}/${key}`);
        const snap = await nRef.once("value");
        if (!snap.exists()) {
            return res.status(404).json({ error: "Notification not found." });
        }
        await nRef.update({ read: true, readAtIso: new Date().toISOString() });
        return res.json({ key, read: true });
    } catch (err) {
        console.error("[VITALDESK] PATCH /api/patient/notifications/:key/read error:", err.message);
        return res.status(500).json({ error: "Failed to mark notification as read." });
    }
});

module.exports = router;
