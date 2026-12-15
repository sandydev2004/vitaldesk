const fs = require("fs");
const path = require("path");
if (!process.env.VERCEL && fs.existsSync(path.resolve(__dirname, "..", ".env"))) {
    require("dotenv").config();
}
const {
    initializeApp,
    getApps,
    cert,
    applicationDefault
} = require("firebase-admin/app");
const { getAuth: getAdminAuth } = require("firebase-admin/auth");
const { getFirestore: getAdminFirestore, FieldValue } = require("firebase-admin/firestore");
const { getDatabase: getAdminDatabase, ServerValue } = require("firebase-admin/database");
const { getStorage: getAdminStorage } = require("firebase-admin/storage");

const PROJECT_ID = process.env.FIREBASE_PROJECT_ID || "vitaldesk-88ef4";
const DATABASE_URL =
    process.env.FIREBASE_DATABASE_URL ||
    "https://vitaldesk-88ef4-default-rtdb.firebaseio.com/";
const STORAGE_BUCKET =
    process.env.FIREBASE_STORAGE_BUCKET ||
    "vitaldesk-88ef4.firebasestorage.app";

const VALID_ROLES = new Set(["admin", "doctor", "patient", "staff"]);

let adminReady = false;
let initError = null;

function validateServiceAccountObject(serviceAccount, sourceLabel) {
    if (!serviceAccount || typeof serviceAccount !== "object") {
        throw new Error(`Invalid service account format in ${sourceLabel}.`);
    }
    const projectId = serviceAccount.project_id || serviceAccount.projectId;
    const clientEmail = serviceAccount.client_email || serviceAccount.clientEmail;
    const privateKey = serviceAccount.private_key || serviceAccount.privateKey;

    if (!projectId || !clientEmail || !privateKey) {
        throw new Error(
            `Service account in ${sourceLabel} is missing project_id, client_email, or private_key.`
        );
    }
    if (!String(privateKey).includes("BEGIN PRIVATE KEY")) {
        throw new Error(`Service account private_key in ${sourceLabel} is invalid.`);
    }
}

function loadServiceAccountFromFile(filePath, label) {
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw);
    validateServiceAccountObject(parsed, label);
    return {
        credential: cert(parsed),
        source: label
    };
}

function resolveServiceAccountCredential() {
    const rootDir = path.resolve(__dirname, "..");
    const explicitPath = (process.env.FIREBASE_SERVICE_ACCOUNT_PATH || "").trim();

    if (explicitPath) {
        const resolvedExplicit = path.resolve(rootDir, explicitPath);
        if (fs.existsSync(resolvedExplicit)) {
            return loadServiceAccountFromFile(resolvedExplicit, path.basename(resolvedExplicit));
        }
    }

    const defaultKeyPath = path.join(rootDir, "serviceAccountKey.json");
    if (fs.existsSync(defaultKeyPath)) {
        return loadServiceAccountFromFile(defaultKeyPath, "serviceAccountKey.json");
    }

    // Also detect standard Firebase Console download name (*-firebase-adminsdk-*.json)
    const rootFiles = fs.readdirSync(rootDir);
    const adminSdkFile = rootFiles.find((f) =>
        /^.*firebase-adminsdk.*\.json$/i.test(f)
    );
    if (adminSdkFile) {
        return loadServiceAccountFromFile(path.join(rootDir, adminSdkFile), adminSdkFile);
    }

    if (process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
        const parsed = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON);
        validateServiceAccountObject(parsed, "FIREBASE_SERVICE_ACCOUNT_JSON");
        return {
            credential: cert(parsed),
            source: "FIREBASE_SERVICE_ACCOUNT_JSON"
        };
    }

    if (
        process.env.FIREBASE_PROJECT_ID &&
        process.env.FIREBASE_CLIENT_EMAIL &&
        process.env.FIREBASE_PRIVATE_KEY
    ) {
        const keyObj = {
            project_id: process.env.FIREBASE_PROJECT_ID,
            client_email: process.env.FIREBASE_CLIENT_EMAIL,
            private_key: process.env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, "\n")
        };
        validateServiceAccountObject(keyObj, "FIREBASE_* environment variables");
        return {
            credential: cert({
                projectId: keyObj.project_id,
                clientEmail: keyObj.client_email,
                privateKey: keyObj.private_key
            }),
            source: "FIREBASE_* env vars"
        };
    }

    if (process.env.GOOGLE_APPLICATION_CREDENTIALS) {
        return {
            credential: applicationDefault(),
            source: "GOOGLE_APPLICATION_CREDENTIALS"
        };
    }

    return null;
}

function initFirebaseAdmin() {
    if (getApps().length > 0) {
        adminReady = true;
        return;
    }

    try {
        const resolved = resolveServiceAccountCredential();
        if (!resolved) {
            initError =
                "Firebase Admin credentials not found. Place serviceAccountKey.json in the project root or configure FIREBASE_* variables in .env.";
            console.warn("[VITALDESK] Warning:", initError);
            return;
        }

        initializeApp({
            credential: resolved.credential,
            projectId: PROJECT_ID,
            databaseURL: DATABASE_URL,
            storageBucket: STORAGE_BUCKET
        });

        adminReady = true;
        initError = null;
        console.log(`[VITALDESK] Firebase Admin SDK initialized (${resolved.source}).`);
    } catch (err) {
        adminReady = false;
        initError = err.message || "Failed to initialize Firebase Admin SDK.";
        console.error("[VITALDESK] Firebase Admin initialization error:", initError);
    }
}

function isFirebaseAdminReady() {
    return adminReady;
}

function getInitError() {
    return initError;
}

function getAuth() {
    if (!adminReady) {
        throw new Error(initError || "Firebase Admin SDK is not initialized.");
    }
    return getAdminAuth();
}

function getFirestore() {
    if (!adminReady) {
        throw new Error(initError || "Firebase Admin SDK is not initialized.");
    }
    return getAdminFirestore();
}

function getDatabase() {
    if (!adminReady) {
        throw new Error(initError || "Firebase Admin SDK is not initialized.");
    }
    return getAdminDatabase();
}

function getStorage() {
    if (!adminReady) {
        throw new Error(initError || "Firebase Admin SDK is not initialized.");
    }
    return getAdminStorage();
}

function normalizeRole(role) {
    if (typeof role !== "string") return null;
    const lowered = role.trim().toLowerCase();
    return VALID_ROLES.has(lowered) ? lowered : null;
}

function getSuperAdminUid() {
    return (process.env.SUPER_ADMIN_UID || "").trim();
}

function isSuperAdminUid(uid) {
    const superUid = getSuperAdminUid();
    return Boolean(uid && superUid && uid === superUid);
}

/**
 * Resolves the authoritative role strictly from Super Admin UID config and Firebase Auth custom claims.
 * Does not fall back to mutable Firestore documents.
 */
async function resolveUserRole(uid, claims = {}) {
    if (isSuperAdminUid(uid)) {
        return "admin";
    }

    if (claims && (claims.superAdmin === true || claims.admin === true)) {
        return "admin";
    }

    const claimRole = normalizeRole(claims && claims.role);
    if (claimRole) {
        return claimRole;
    }

    return "patient";
}

/**
 * Ensures the user's metadata document exists in Firestore without ever storing passwords or tokens.
 */
async function syncUserDocument(authUser, roleOverride, superAdminFlag) {
    const db = getFirestore();
    const userRef = db.collection("users").doc(authUser.uid);
    const snap = await userRef.get();
    const existing = snap.exists ? snap.data() : {};

    const isSuper =
        Boolean(superAdminFlag) ||
        isSuperAdminUid(authUser.uid) ||
        Boolean(authUser.customClaims && authUser.customClaims.superAdmin === true) ||
        Boolean(existing.isSuperAdmin === true);

    const role =
        (isSuper ? "admin" : null) ||
        normalizeRole(roleOverride) ||
        normalizeRole(authUser.customClaims && authUser.customClaims.role) ||
        normalizeRole(existing.role) ||
        "patient";

    const currentClaimRole = normalizeRole(authUser.customClaims && authUser.customClaims.role);
    const currentClaimSuper = Boolean(authUser.customClaims && authUser.customClaims.superAdmin === true);

    if (currentClaimRole !== role || currentClaimSuper !== isSuper) {
        await getAuth().setCustomUserClaims(authUser.uid, {
            ...(authUser.customClaims || {}),
            role,
            admin: role === "admin",
            superAdmin: isSuper
        });
    }

    const payload = {
        uid: authUser.uid,
        fullName: authUser.displayName || existing.fullName || (authUser.email ? authUser.email.split("@")[0] : "User"),
        email: authUser.email || existing.email || "",
        role,
        isSuperAdmin: isSuper,
        accountStatus: authUser.disabled ? "disabled" : "active",
        createdAt: (authUser.metadata && authUser.metadata.creationTime) || existing.createdAt || null,
        lastSignInAt: (authUser.metadata && authUser.metadata.lastSignInTime) || existing.lastSignInAt || null,
        updatedAt: FieldValue.serverTimestamp()
    };

    await userRef.set(payload, { merge: true });
    return { ...payload, role, isSuperAdmin: isSuper };
}

initFirebaseAdmin();

module.exports = {
    FieldValue,
    ServerValue,
    VALID_ROLES,
    STORAGE_BUCKET,
    isFirebaseAdminReady,
    getInitError,
    getAuth,
    getFirestore,
    getDatabase,
    getStorage,
    normalizeRole,
    getSuperAdminUid,
    isSuperAdminUid,
    resolveUserRole,
    syncUserDocument
};
