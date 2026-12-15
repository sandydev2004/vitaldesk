const {
    isFirebaseAdminReady,
    getInitError,
    getAuth,
    getSuperAdminUid,
    isSuperAdminUid,
    resolveUserRole
} = require("../firebaseAdmin");

/**
 * Ensures Firebase Admin SDK is configured before processing protected API requests.
 */
function requireAdminSdkReady(req, res, next) {
    if (!isFirebaseAdminReady()) {
        return res.status(503).json({
            error: "Firebase Admin SDK is not configured on the server.",
            details: getInitError()
        });
    }
    return next();
}

/**
 * Verifies the Bearer Firebase ID token on the backend with checkRevoked=true
 * and resolves user role strictly from Firebase Auth custom claims.
 */
async function verifyFirebaseToken(req, res, next) {
    if (!isFirebaseAdminReady()) {
        return res.status(503).json({
            error: "Firebase Admin SDK is not configured on the server.",
            details: getInitError()
        });
    }

    const authHeader = req.headers.authorization || "";
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (!match || !match[1]) {
        return res.status(401).json({ error: "Authentication required. Missing Bearer token." });
    }

    const idToken = match[1].trim();
    try {
        // checkRevoked = true enforces revoked-token rejection immediately after revokeRefreshTokens()
        const decoded = await getAuth().verifyIdToken(idToken, true);
        const userRecord = await getAuth().getUser(decoded.uid);

        if (userRecord.disabled) {
            return res.status(403).json({ error: "This account has been disabled by an administrator." });
        }

        const customClaims = userRecord.customClaims || {};
        const tokenClaims = {
            role: decoded.role,
            admin: decoded.admin,
            superAdmin: decoded.superAdmin
        };
        const mergedClaims = { ...tokenClaims, ...customClaims };

        const role = await resolveUserRole(decoded.uid, mergedClaims);
        const superUid = getSuperAdminUid();
        const hasSuperClaim = Boolean(mergedClaims.superAdmin === true);
        const isSuperAdmin = superUid
            ? decoded.uid === superUid && (hasSuperClaim || isSuperAdminUid(decoded.uid))
            : hasSuperClaim;

        req.user = {
            uid: decoded.uid,
            email: userRecord.email || decoded.email || "",
            displayName: userRecord.displayName || decoded.name || "",
            provider: (decoded.firebase && decoded.firebase.sign_in_provider) || "password",
            role,
            isSuperAdmin,
            customClaims,
            authUser: userRecord,
            decodedToken: decoded
        };

        return next();
    } catch (err) {
        const code = err && err.code ? err.code : "";
        if (code === "auth/id-token-revoked" || code === "auth/user-disabled") {
            return res.status(401).json({ error: "Session revoked or account disabled. Please log in again." });
        }
        return res.status(401).json({ error: "Invalid or expired authentication token." });
    }
}

/**
 * Rejects any authenticated user who is not the verified Super Admin.
 */
function requireSuperAdminRole(req, res, next) {
    if (!req.user) {
        return res.status(401).json({ error: "Authentication required." });
    }
    if (!req.user.isSuperAdmin || req.user.role !== "admin") {
        return res.status(403).json({
            error: "Forbidden: Verified Super Admin privileges are required to access this resource."
        });
    }
    return next();
}

/**
 * Rejects any authenticated user whose verified custom claim role is not 'doctor'.
 */
function requireDoctorRole(req, res, next) {
    if (!req.user) {
        return res.status(401).json({ error: "Authentication required." });
    }
    if (req.user.role !== "doctor") {
        return res.status(403).json({
            error: "Forbidden: Doctor privileges are required to access this resource."
        });
    }
    return next();
}

module.exports = {
    requireAdminSdkReady,
    verifyFirebaseToken,
    requireAdminRole: requireSuperAdminRole,
    requireSuperAdminRole,
    requireDoctorRole
};
