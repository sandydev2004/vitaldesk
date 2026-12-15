const express = require("express");
const { rateLimit } = require("express-rate-limit");
const { getDatabase, getSuperAdminUid } = require("../firebaseAdmin");
const { requireAdminSdkReady } = require("../middleware/auth");
const { sendNotification } = require("../utils/notifications");

const router = express.Router();

const ambulanceLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 5,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Too many ambulance requests from this IP. Please call 102 directly." }
});

const contactLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 5,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Too many contact submissions from this IP. Please try again in 15 minutes." }
});

function sanitizeText(value, maxLen) {
    if (typeof value !== "string") return "";
    return value
        .replace(/[\u0000-\u001F\u007F]/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, maxLen);
}

/**
 * POST /api/public/ambulance
 * Public emergency ambulance dispatch request (validated, rate-limited, written via Admin SDK).
 */
router.post("/ambulance", ambulanceLimiter, requireAdminSdkReady, async (req, res) => {
    try {
        const name = sanitizeText(req.body.name, 100);
        const phone = sanitizeText(req.body.phone, 24);
        const address = sanitizeText(req.body.address, 300);

        if (name.length < 2) {
            return res.status(400).json({ error: "Please enter a valid patient name (at least 2 characters)." });
        }
        if (!/^[0-9+\-\s()]{7,20}$/.test(phone)) {
            return res.status(400).json({ error: "Please enter a valid contact phone number (7–20 digits)." });
        }
        if (address.length < 5) {
            return res.status(400).json({ error: "Please provide a complete emergency address (at least 5 characters)." });
        }

        const ref = await getDatabase().ref("ambulance_requests").push({
            name,
            phone,
            address,
            status: "Requested",
            time: new Date().toLocaleString(),
            createdAtIso: new Date().toISOString()
        });

        const adminUid = getSuperAdminUid();
        if (adminUid) {
            await sendNotification({
                targetUid: adminUid,
                title: "Emergency Ambulance Request",
                message: `${name} (${phone}) requested an ambulance at: ${address}`,
                category: "ambulance_requests",
                relatedId: ref.key
            });
        }

        return res.status(201).json({ id: ref.key, status: "Requested" });
    } catch (err) {
        console.error("[VITALDESK] /api/public/ambulance error:", err.message);
        return res.status(500).json({ error: "Failed to submit emergency ambulance request." });
    }
});

/**
 * POST /api/public/contact
 * Public contact inquiry submission (validated, rate-limited, written via Admin SDK).
 */
router.post("/contact", contactLimiter, requireAdminSdkReady, async (req, res) => {
    try {
        const name = sanitizeText(req.body.name, 100);
        const email = sanitizeText(req.body.email, 254).toLowerCase();
        const message = sanitizeText(req.body.message, 2000);

        if (name.length < 2) {
            return res.status(400).json({ error: "Please enter a valid name (at least 2 characters)." });
        }
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            return res.status(400).json({ error: "Please enter a valid email address." });
        }
        if (message.length < 5) {
            return res.status(400).json({ error: "Message must be at least 5 characters." });
        }

        const ref = await getDatabase().ref("contact_messages").push({
            name,
            email,
            message,
            status: "New",
            date: new Date().toLocaleString(),
            createdAtIso: new Date().toISOString()
        });

        return res.status(201).json({ id: ref.key, status: "New" });
    } catch (err) {
        console.error("[VITALDESK] /api/public/contact error:", err.message);
        return res.status(500).json({ error: "Failed to submit contact message." });
    }
});

module.exports = router;
