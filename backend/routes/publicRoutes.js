const express = require("express");
const { rateLimit } = require("express-rate-limit");
const { getDatabase, getStorage, getSuperAdminUid } = require("../firebaseAdmin");
const { requireAdminSdkReady } = require("../middleware/auth");
const { sendNotification } = require("../utils/notifications");
const { readCmsSnapshot } = require("../utils/cmsStore");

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
 * GET /api/public/cms/bootstrap
 * Public read-only endpoint returning all active/published dynamic CMS website content.
 */
router.get("/cms/bootstrap", requireAdminSdkReady, async (req, res) => {
    try {
        res.setHeader("Cache-Control", "no-store");
        const cms = await readCmsSnapshot({ includeInactive: false });
        return res.json(cms);
    } catch (err) {
        console.error("[VITALDESK][CMS] /api/public/cms/bootstrap error:", err.message);
        return res.status(500).json({ error: "Failed to load hospital website content." });
    }
});

router.get("/cms/doctors", requireAdminSdkReady, async (req, res) => {
    try {
        res.setHeader("Cache-Control", "no-store");
        const cms = await readCmsSnapshot({ includeInactive: false });
        return res.json({ doctors: cms.doctors });
    } catch (err) {
        console.error("[VITALDESK][CMS] /api/public/cms/doctors error:", err.message);
        return res.status(500).json({ error: "Failed to load doctors." });
    }
});

router.get("/cms/medicines", requireAdminSdkReady, async (req, res) => {
    try {
        res.setHeader("Cache-Control", "no-store");
        const cms = await readCmsSnapshot({ includeInactive: false });
        return res.json({ medicines: cms.medicines });
    } catch (err) {
        console.error("[VITALDESK][CMS] /api/public/cms/medicines error:", err.message);
        return res.status(500).json({ error: "Failed to load medicines." });
    }
});

router.get("/cms/services", requireAdminSdkReady, async (req, res) => {
    try {
        res.setHeader("Cache-Control", "no-store");
        const cms = await readCmsSnapshot({ includeInactive: false });
        return res.json({ services: cms.services });
    } catch (err) {
        console.error("[VITALDESK][CMS] /api/public/cms/services error:", err.message);
        return res.status(500).json({ error: "Failed to load services." });
    }
});

router.get("/cms/content", requireAdminSdkReady, async (req, res) => {
    try {
        res.setHeader("Cache-Control", "no-store");
        const cms = await readCmsSnapshot({ includeInactive: false });
        return res.json({ siteContent: cms.siteContent, contentItems: cms.contentItems });
    } catch (err) {
        console.error("[VITALDESK][CMS] /api/public/cms/content error:", err.message);
        return res.status(500).json({ error: "Failed to load website content." });
    }
});

/**
 * GET /api/public/cms/media/:folder/:filename
 * Streams public CMS images (doctor photos, medicine photos, services, gallery) stored in Firebase Storage.
 */
router.get("/cms/media/:folder/:filename", requireAdminSdkReady, async (req, res) => {
    try {
        const folder = String(req.params.folder || "").trim();
        const filename = String(req.params.filename || "").trim();
        if (!/^(doctors|medicines|services|gallery|general)$/.test(folder) || !/^[a-zA-Z0-9._-]+$/.test(filename)) {
            return res.status(400).json({ error: "Invalid media path." });
        }
        const storagePath = `cms/${folder}/${filename}`;
        const file = getStorage().bucket().file(storagePath);
        const [exists] = await file.exists();
        if (!exists) {
            return res.status(404).json({ error: "Media file not found." });
        }
        const [meta] = await file.getMetadata().catch(() => [{}]);
        const [buffer] = await file.download();
        res.setHeader("Content-Type", (meta && meta.contentType) || "image/jpeg");
        res.setHeader("Cache-Control", "public, max-age=300");
        return res.send(buffer);
    } catch (err) {
        console.error("[VITALDESK][CMS] /api/public/cms/media error:", err.message);
        return res.status(500).json({ error: "Failed to load media file." });
    }
});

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
