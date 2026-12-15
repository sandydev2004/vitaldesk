const express = require("express");
const { getDatabase, getStorage } = require("../firebaseAdmin");
const { verifyFirebaseToken, requireDoctorRole } = require("../middleware/auth");
const { sendNotification } = require("../utils/notifications");

const router = express.Router();

// Every route requires a valid non-revoked token AND custom-claim role === 'doctor'
router.use(verifyFirebaseToken, requireDoctorRole);

const ALLOWED_APPT_STATUSES = new Set(["Confirmed", "Completed", "Cancelled"]);

async function fetchDoctorScopedCollection(collectionName, doctorUid) {
    const snap = await getDatabase().ref(collectionName).once("value");
    const items = [];
    snap.forEach((child) => {
        const val = child.val();
        if (val && typeof val === "object" && val.doctorUid === doctorUid) {
            items.push({ key: child.key, ...val });
        }
    });
    return items.reverse();
}

/**
 * GET /api/doctor/me
 */
router.get("/me", (req, res) => {
    return res.json({
        uid: req.user.uid,
        email: req.user.email,
        displayName: req.user.displayName || (req.user.email ? req.user.email.split("@")[0] : "Doctor"),
        role: req.user.role
    });
});

/**
 * GET /api/doctor/appointments
 */
router.get("/appointments", async (req, res) => {
    try {
        const appointments = await fetchDoctorScopedCollection("appointments", req.user.uid);
        return res.json({ appointments });
    } catch (err) {
        console.error("[VITALDESK] /api/doctor/appointments error:", err.message);
        return res.status(500).json({ error: "Failed to load assigned appointments." });
    }
});

/**
 * PATCH /api/doctor/appointments/:key/status
 */
router.patch("/appointments/:key/status", async (req, res) => {
    try {
        const key = String(req.params.key || "").trim();
        const nextStatus = String(req.body.status || "").trim();

        if (!key || !/^[a-zA-Z0-9_-]+$/.test(key)) {
            return res.status(400).json({ error: "Invalid appointment key." });
        }
        if (!ALLOWED_APPT_STATUSES.has(nextStatus)) {
            return res.status(400).json({
                error: "Status must be Confirmed, Completed, or Cancelled."
            });
        }

        const apptRef = getDatabase().ref(`appointments/${key}`);
        const snap = await apptRef.once("value");
        if (!snap.exists()) {
            return res.status(404).json({ error: "Appointment not found." });
        }

        const record = snap.val() || {};
        if (record.doctorUid !== req.user.uid) {
            return res.status(403).json({
                error: "Forbidden: You can only update appointments assigned to you."
            });
        }

        await apptRef.update({ status: nextStatus });

        if (record.uid) {
            await sendNotification({
                targetUid: record.uid,
                title: `Appointment ${nextStatus}`,
                message: `Dr. ${req.user.displayName || "Assigned Doctor"} marked your appointment as "${nextStatus}".`,
                category: "appointments",
                relatedId: key
            });
        }

        return res.json({ key, status: nextStatus });
    } catch (err) {
        console.error("[VITALDESK] /api/doctor/appointments/:key/status error:", err.message);
        return res.status(500).json({ error: "Failed to update appointment status." });
    }
});

/**
 * GET /api/doctor/lab-bookings
 */
router.get("/lab-bookings", async (req, res) => {
    try {
        const labBookings = await fetchDoctorScopedCollection("lab_bookings", req.user.uid);
        return res.json({ labBookings });
    } catch (err) {
        console.error("[VITALDESK] /api/doctor/lab-bookings error:", err.message);
        return res.status(500).json({ error: "Failed to load assigned lab bookings." });
    }
});

/**
 * GET /api/doctor/prescriptions
 */
router.get("/prescriptions", async (req, res) => {
    try {
        const prescriptions = await fetchDoctorScopedCollection("uploaded_prescriptions", req.user.uid);
        return res.json({ prescriptions });
    } catch (err) {
        console.error("[VITALDESK] /api/doctor/prescriptions error:", err.message);
        return res.status(500).json({ error: "Failed to load assigned prescriptions." });
    }
});

/**
 * GET /api/doctor/prescriptions/:key/file
 * Streams prescription document ONLY if assigned to this Doctor's UID.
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
        if (record.doctorUid !== req.user.uid) {
            return res.status(403).json({
                error: "Forbidden: You can only view prescription files assigned to you."
            });
        }
        if (!record.storagePath) {
            return res.status(404).json({ error: "No binary file stored for this record." });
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
        console.error("[VITALDESK] GET /api/doctor/prescriptions/:key/file error:", err.message);
        return res.status(500).json({ error: "Failed to download assigned prescription file." });
    }
});

/**
 * GET /api/doctor/notifications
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
        console.error("[VITALDESK] GET /api/doctor/notifications error:", err.message);
        return res.status(500).json({ error: "Failed to load doctor notifications." });
    }
});

module.exports = router;
