const crypto = require("crypto");
const express = require("express");
const { rateLimit } = require("express-rate-limit");
const {
    FieldValue,
    getAuth,
    getFirestore,
    isSuperAdminUid,
    syncUserDocument
} = require("../firebaseAdmin");
const {
    requireAdminSdkReady,
    verifyFirebaseToken
} = require("../middleware/auth");

const router = express.Router();

const failedLoginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 30,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Too many authentication requests. Please try again later." }
});

const bootstrapLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 5,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Too many bootstrap attempts. Try again later." }
});

function nowIso() {
    return new Date().toISOString();
}

function timingSafeMatch(a, b) {
    const bufA = Buffer.from(String(a || ""), "utf8");
    const bufB = Buffer.from(String(b || ""), "utf8");
    if (bufA.length === 0 || bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * GET /api/auth/me
 * Verifies ID token and returns the user's authoritative role and profile.
 */
router.get("/me", verifyFirebaseToken, async (req, res) => {
    try {
        const synced = await syncUserDocument(req.user.authUser, req.user.role, req.user.isSuperAdmin);
        return res.json({
            uid: synced.uid,
            email: synced.email,
            displayName: synced.fullName,
            role: synced.role,
            isSuperAdmin: Boolean(synced.isSuperAdmin),
            accountStatus: synced.accountStatus
        });
    } catch (err) {
        console.error("[VITALDESK] /api/auth/me error:", err.message);
        return res.status(500).json({ error: "Failed to load user profile." });
    }
});

/**
 * POST /api/auth/register-profile
 * Persists a newly registered user's metadata in Firestore.
 * Public self-registration NEVER grants admin privileges.
 */
router.post("/register-profile", verifyFirebaseToken, async (req, res) => {
    try {
        const assignedRole = isSuperAdminUid(req.user.uid) ? "admin" : "patient";
        const fullName =
            typeof req.body.fullName === "string" && req.body.fullName.trim()
                ? req.body.fullName.trim().slice(0, 120)
                : req.user.displayName;

        const authUser = req.user.authUser;
        if (fullName && fullName !== authUser.displayName) {
            await getAuth().updateUser(authUser.uid, { displayName: fullName });
        }
        const refreshed = await getAuth().getUser(authUser.uid);
        const synced = await syncUserDocument(refreshed, assignedRole, isSuperAdminUid(req.user.uid));

        return res.status(201).json({
            uid: synced.uid,
            email: synced.email,
            displayName: synced.fullName,
            role: synced.role
        });
    } catch (err) {
        console.error("[VITALDESK] /api/auth/register-profile error:", err.message);
        return res.status(500).json({ error: "Failed to save user profile." });
    }
});

/**
 * POST /api/auth/bootstrap-super-admin
 * Secure one-time Super Admin bootstrap mechanism.
 * Requires a valid Firebase ID token AND matching server-side ADMIN_BOOTSTRAP_KEY,
 * and permanently locks after the first Super Admin is established.
 */
router.post("/bootstrap-super-admin", bootstrapLimiter, verifyFirebaseToken, async (req, res) => {
    try {
        const configuredKey = (process.env.ADMIN_BOOTSTRAP_KEY || "").trim();
        if (!configuredKey || configuredKey.length < 16) {
            return res.status(403).json({
                error: "One-time bootstrap is disabled. Configure ADMIN_BOOTSTRAP_KEY (min 16 chars) or use npm run set-admin."
            });
        }

        const providedKey = typeof req.body.bootstrapKey === "string" ? req.body.bootstrapKey.trim() : "";
        if (!timingSafeMatch(providedKey, configuredKey)) {
            return res.status(403).json({ error: "Invalid bootstrap key." });
        }

        const db = getFirestore();
        const bootstrapRef = db.collection("system_config").doc("bootstrap");
        const bootstrapSnap = await bootstrapRef.get();
        if (bootstrapSnap.exists && bootstrapSnap.data().completed === true) {
            return res.status(409).json({
                error: "Super Admin bootstrap has already been completed and is permanently locked."
            });
        }

        // Also reject if any admin already exists in Firestore users
        const existingAdmins = await db.collection("users").where("role", "==", "admin").limit(1).get();
        if (!existingAdmins.empty) {
            await bootstrapRef.set(
                { completed: true, lockedAt: FieldValue.serverTimestamp() },
                { merge: true }
            );
            return res.status(409).json({
                error: "An administrator already exists. One-time bootstrap is now locked."
            });
        }

        const synced = await syncUserDocument(req.user.authUser, "admin", true);
        await bootstrapRef.set({
            completed: true,
            superAdminUid: req.user.uid,
            completedAt: FieldValue.serverTimestamp()
        });

        return res.json({
            message: "Super Admin role assigned and one-time bootstrap locked.",
            uid: synced.uid,
            email: synced.email,
            role: synced.role,
            isSuperAdmin: true
        });
    } catch (err) {
        console.error("[VITALDESK] /api/auth/bootstrap-super-admin error:", err.message);
        return res.status(500).json({ error: "Bootstrap failed." });
    }
});

/**
 * POST /api/auth/login-event
 * Records a verified successful login event in Cloud Firestore (never stores passwords or tokens).
 */
router.post("/login-event", verifyFirebaseToken, async (req, res) => {
    try {
        const synced = await syncUserDocument(req.user.authUser, req.user.role, req.user.isSuperAdmin);
        const db = getFirestore();
        const timestampIso = nowIso();

        const logData = {
            uid: req.user.uid,
            email: req.user.email || "",
            loginTimestamp: FieldValue.serverTimestamp(),
            loginTimestampIso: timestampIso,
            logoutTimestamp: null,
            logoutTimestampIso: null,
            outcome: "success",
            failureReason: null,
            provider: req.user.provider || "password",
            sessionStatus: "Active"
        };

        const docRef = await db.collection("auth_logs").add(logData);

        return res.status(201).json({
            logId: docRef.id,
            uid: req.user.uid,
            email: req.user.email,
            role: synced.role,
            isSuperAdmin: Boolean(synced.isSuperAdmin)
        });
    } catch (err) {
        console.error("[VITALDESK] /api/auth/login-event error:", err.message);
        return res.status(500).json({ error: "Failed to record login event." });
    }
});

/**
 * POST /api/auth/failed-login
 * Rate-limited endpoint to record failed sign-in attempts in Firestore without storing credentials.
 */
router.post("/failed-login", failedLoginLimiter, requireAdminSdkReady, async (req, res) => {
    try {
        const rawEmail = typeof req.body.email === "string" ? req.body.email.trim().toLowerCase() : "";
        const email = rawEmail.slice(0, 254);
        if (!email || !email.includes("@")) {
            return res.status(400).json({ error: "Valid email is required." });
        }

        const rawError = typeof req.body.errorCode === "string" ? req.body.errorCode.trim() : "auth/login-failed";
        const safeErrorCode = rawError.replace(/[^a-zA-Z0-9/_-]/g, "").slice(0, 64) || "auth/login-failed";

        const rawProvider = typeof req.body.provider === "string" ? req.body.provider.trim() : "password";
        const safeProvider = rawProvider.replace(/[^a-zA-Z0-9._-]/g, "").slice(0, 40) || "password";

        let resolvedUid = null;
        try {
            const userRecord = await getAuth().getUserByEmail(email);
            resolvedUid = userRecord.uid;
        } catch (_) {
            resolvedUid = null;
        }

        await getFirestore().collection("auth_logs").add({
            uid: resolvedUid,
            email,
            loginTimestamp: FieldValue.serverTimestamp(),
            loginTimestampIso: nowIso(),
            logoutTimestamp: null,
            logoutTimestampIso: null,
            outcome: "failure",
            failureReason: safeErrorCode,
            provider: safeProvider,
            sessionStatus: "Failed"
        });

        return res.status(201).json({ recorded: true });
    } catch (err) {
        console.error("[VITALDESK] /api/auth/failed-login error:", err.message);
        return res.status(500).json({ error: "Failed to record failed login event." });
    }
});

/**
 * POST /api/auth/logout-event
 * Marks the active Firestore auth_logs session for the authenticated user as Logged Out.
 */
router.post("/logout-event", verifyFirebaseToken, async (req, res) => {
    try {
        const db = getFirestore();
        const logId = typeof req.body.logId === "string" ? req.body.logId.trim() : "";
        const logoutIso = nowIso();
        const updatePayload = {
            logoutTimestamp: FieldValue.serverTimestamp(),
            logoutTimestampIso: logoutIso,
            sessionStatus: "Logged Out"
        };

        let updatedCount = 0;

        if (logId) {
            const docRef = db.collection("auth_logs").doc(logId);
            const snap = await docRef.get();
            if (snap.exists && snap.data().uid === req.user.uid && snap.data().sessionStatus === "Active") {
                await docRef.update(updatePayload);
                updatedCount += 1;
            }
        }

        if (updatedCount === 0) {
            const activeSnap = await db.collection("auth_logs").where("uid", "==", req.user.uid).get();
            const batch = db.batch();
            activeSnap.forEach((doc) => {
                if (doc.data().sessionStatus === "Active") {
                    batch.update(doc.ref, updatePayload);
                    updatedCount += 1;
                }
            });
            if (updatedCount > 0) {
                await batch.commit();
            }
        }

        return res.json({ loggedOut: true, updatedSessions: updatedCount });
    } catch (err) {
        console.error("[VITALDESK] /api/auth/logout-event error:", err.message);
        return res.status(500).json({ error: "Failed to record logout event." });
    }
});

/**
 * GET /api/auth/doctors
 * Authenticated endpoint returning active Doctor names and UIDs for patient booking forms.
 */
router.get("/doctors", verifyFirebaseToken, async (req, res) => {
    try {
        const auth = getAuth();
        const doctors = [];
        let pageToken;
        do {
            const page = await auth.listUsers(1000, pageToken);
            page.users.forEach((u) => {
                const role = u.customClaims && typeof u.customClaims.role === "string"
                    ? u.customClaims.role.toLowerCase()
                    : "";
                if (role === "doctor" && !u.disabled) {
                    doctors.push({
                        uid: u.uid,
                        fullName: u.displayName || (u.email ? u.email.split("@")[0] : "Doctor")
                    });
                }
            });
            pageToken = page.pageToken;
        } while (pageToken);

        return res.json({ doctors });
    } catch (err) {
        console.error("[VITALDESK] /api/auth/doctors error:", err.message);
        return res.status(500).json({ error: "Failed to load doctors list." });
    }
});

module.exports = router;
