const express = require("express");
const {
    FieldValue,
    ServerValue,
    VALID_ROLES,
    getAuth,
    getFirestore,
    getDatabase,
    getStorage,
    normalizeRole,
    isSuperAdminUid
} = require("../firebaseAdmin");
const {
    verifyFirebaseToken,
    requireSuperAdminRole
} = require("../middleware/auth");
const { sendNotification } = require("../utils/notifications");
const {
    getRazorpayCredentials,
    getRazorpayWebhookSecret,
    razorpayApiRequest,
    getPurposeLabel,
    finalizeVerifiedPayment,
    recordFailedPayment
} = require("../utils/razorpay");

const router = express.Router();

// Protect every route in this router with strict backend token + verified Super Admin check
router.use(verifyFirebaseToken, requireSuperAdminRole);

function toIsoString(ts, fallbackIso) {
    if (ts && typeof ts.toDate === "function") {
        return ts.toDate().toISOString();
    }
    if (typeof ts === "string" && ts) {
        return ts;
    }
    return fallbackIso || null;
}

function formatAuthLog(doc) {
    const data = doc.data() || {};
    return {
        id: doc.id,
        uid: data.uid || null,
        email: data.email || "N/A",
        loginTimestamp: toIsoString(data.loginTimestamp, data.loginTimestampIso),
        logoutTimestamp: toIsoString(data.logoutTimestamp, data.logoutTimestampIso),
        outcome: data.outcome || "unknown",
        failureReason: data.failureReason || null,
        provider: data.provider || "password",
        sessionStatus: data.sessionStatus || (data.outcome === "failure" ? "Failed" : "Active")
    };
}

function formatRoleLabel(role, isSuperAdmin) {
    if (isSuperAdmin) return "Super Admin";
    const normalized = normalizeRole(role) || "patient";
    return normalized.charAt(0).toUpperCase() + normalized.slice(1);
}

/**
 * Retrieves all Firebase Auth users via Admin SDK and merges Firestore role metadata.
 */
async function listAllUsersMerged() {
    const auth = getAuth();
    const db = getFirestore();

    const [authUsers, fsSnap] = await Promise.all([
        (async () => {
            const collected = [];
            let pageToken;
            do {
                const res = await auth.listUsers(1000, pageToken);
                collected.push(...res.users);
                pageToken = res.pageToken;
            } while (pageToken);
            return collected;
        })(),
        db.collection("users").get()
    ]);

    const fsMap = new Map();
    fsSnap.forEach((doc) => {
        fsMap.set(doc.id, doc.data() || {});
    });

    return authUsers.map((u) => {
        const fsData = fsMap.get(u.uid) || {};
        const isSuper =
            isSuperAdminUid(u.uid) ||
            Boolean(u.customClaims && u.customClaims.superAdmin === true) ||
            Boolean(fsData.isSuperAdmin === true);

        const roleKey =
            (isSuper ? "admin" : null) ||
            (u.customClaims && u.customClaims.admin === true ? "admin" : null) ||
            normalizeRole(u.customClaims && u.customClaims.role) ||
            normalizeRole(fsData.role) ||
            "patient";

        const createdAt = (u.metadata && u.metadata.creationTime) || fsData.createdAt || null;
        const lastSignInAt = (u.metadata && u.metadata.lastSignInTime) || fsData.lastSignInAt || null;

        return {
            uid: u.uid,
            fullName: u.displayName || fsData.fullName || (u.email ? u.email.split("@")[0] : "Unnamed User"),
            email: u.email || fsData.email || "N/A",
            role: roleKey,
            isSuperAdmin: isSuper,
            roleLabel: formatRoleLabel(roleKey, isSuper),
            createdAt,
            lastSignInAt,
            disabled: Boolean(u.disabled),
            status: u.disabled ? "Disabled" : "Active",
            emailVerified: Boolean(u.emailVerified),
            providers: (u.providerData || []).map((p) => p.providerId)
        };
    });
}

/**
 * GET /api/admin/me
 * Confirms administrator verification on the backend.
 */
router.get("/me", (req, res) => {
    return res.json({
        uid: req.user.uid,
        email: req.user.email,
        displayName: req.user.displayName,
        role: req.user.role,
        isSuperAdmin: Boolean(req.user.isSuperAdmin),
        roleLabel: formatRoleLabel(req.user.role, req.user.isSuperAdmin)
    });
});

/**
 * GET /api/admin/analytics
 * Computes live user counts, active sessions, login success/failure metrics, and recent activities.
 */
router.get("/analytics", async (req, res) => {
    try {
        const [users, logsSnap] = await Promise.all([
            listAllUsersMerged(),
            getFirestore().collection("auth_logs").orderBy("loginTimestamp", "desc").get()
        ]);

        const roleBreakdown = { admin: 0, doctor: 0, patient: 0, staff: 0 };
        users.forEach((u) => {
            if (Object.prototype.hasOwnProperty.call(roleBreakdown, u.role)) {
                roleBreakdown[u.role] += 1;
            }
        });

        let activeSessions = 0;
        let successfulLogins = 0;
        let failedLogins = 0;
        const recentActivities = [];

        logsSnap.forEach((doc) => {
            const entry = formatAuthLog(doc);
            if (entry.sessionStatus === "Active") activeSessions += 1;
            if (entry.outcome === "success") successfulLogins += 1;
            if (entry.outcome === "failure") failedLogins += 1;
            if (recentActivities.length < 10) {
                recentActivities.push(entry);
            }
        });

        return res.json({
            totalUsers: users.length,
            activeSessions,
            successfulLogins,
            failedLogins,
            roleBreakdown,
            recentActivities
        });
    } catch (err) {
        console.error("[VITALDESK] /api/admin/analytics error:", err.message);
        return res.status(500).json({ error: "Failed to load authentication analytics." });
    }
});

/**
 * GET /api/admin/users
 * Lists Firebase Auth users with search, role/status filtering, and pagination.
 */
router.get("/users", async (req, res) => {
    try {
        const search = String(req.query.search || "").trim().toLowerCase();
        const roleFilter = String(req.query.role || "all").trim().toLowerCase();
        const statusFilter = String(req.query.status || "all").trim().toLowerCase();
        const page = Math.max(1, parseInt(req.query.page, 10) || 1);
        const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 10));

        let users = await listAllUsersMerged();

        users.sort((a, b) => {
            if (a.isSuperAdmin !== b.isSuperAdmin) return a.isSuperAdmin ? -1 : 1;
            const ta = a.createdAt ? new Date(a.createdAt).getTime() : 0;
            const tb = b.createdAt ? new Date(b.createdAt).getTime() : 0;
            return tb - ta;
        });

        if (search) {
            users = users.filter(
                (u) =>
                    u.uid.toLowerCase().includes(search) ||
                    u.fullName.toLowerCase().includes(search) ||
                    u.email.toLowerCase().includes(search)
            );
        }

        if (roleFilter !== "all" && VALID_ROLES.has(roleFilter)) {
            users = users.filter((u) => u.role === roleFilter);
        }

        if (statusFilter === "active") {
            users = users.filter((u) => !u.disabled);
        } else if (statusFilter === "disabled") {
            users = users.filter((u) => u.disabled);
        }

        const total = users.length;
        const totalPages = Math.max(1, Math.ceil(total / limit));
        const safePage = Math.min(page, totalPages);
        const start = (safePage - 1) * limit;
        const paginated = users.slice(start, start + limit);

        return res.json({
            users: paginated,
            total,
            page: safePage,
            totalPages,
            limit
        });
    } catch (err) {
        console.error("[VITALDESK] /api/admin/users error:", err.message);
        return res.status(500).json({ error: "Failed to retrieve users." });
    }
});

/**
 * PATCH /api/admin/users/:uid/role
 * Updates a user's role in Firebase Auth custom claims and Firestore users collection.
 * Protects the Super Admin account from demotion.
 */
router.patch("/users/:uid/role", async (req, res) => {
    try {
        const uid = String(req.params.uid || "").trim();
        const nextRole = normalizeRole(req.body.role);

        if (!uid || !nextRole) {
            return res.status(400).json({ error: "Valid UID and role (admin, doctor, patient, staff) are required." });
        }

        if (uid === req.user.uid && nextRole !== "admin") {
            return res.status(400).json({ error: "You cannot remove your own administrator role." });
        }

        const auth = getAuth();
        const userRecord = await auth.getUser(uid);
        const targetIsSuper =
            isSuperAdminUid(uid) ||
            Boolean(userRecord.customClaims && userRecord.customClaims.superAdmin === true);

        if (targetIsSuper && nextRole !== "admin") {
            return res.status(403).json({ error: "Forbidden: The Super Admin account cannot be demoted." });
        }

        await auth.setCustomUserClaims(uid, {
            ...(userRecord.customClaims || {}),
            role: nextRole,
            admin: nextRole === "admin",
            superAdmin: targetIsSuper
        });

        // Revoke active refresh tokens so stale custom claims are rejected immediately
        await auth.revokeRefreshTokens(uid);

        const db = getFirestore();
        const activeSnap = await db.collection("auth_logs").where("uid", "==", uid).get();
        const batch = db.batch();
        let endedCount = 0;
        activeSnap.forEach((doc) => {
            if (doc.data().sessionStatus === "Active") {
                batch.update(doc.ref, {
                    logoutTimestamp: FieldValue.serverTimestamp(),
                    logoutTimestampIso: new Date().toISOString(),
                    sessionStatus: "Logged Out"
                });
                endedCount += 1;
            }
        });
        if (endedCount > 0) await batch.commit();

        await db
            .collection("users")
            .doc(uid)
            .set(
                {
                    uid,
                    fullName: userRecord.displayName || (userRecord.email ? userRecord.email.split("@")[0] : "User"),
                    email: userRecord.email || "",
                    role: nextRole,
                    isSuperAdmin: targetIsSuper,
                    accountStatus: userRecord.disabled ? "disabled" : "active",
                    updatedAt: FieldValue.serverTimestamp()
                },
                { merge: true }
            );

        return res.json({
            uid,
            role: nextRole,
            isSuperAdmin: targetIsSuper,
            roleLabel: formatRoleLabel(nextRole, targetIsSuper)
        });
    } catch (err) {
        if (err && err.code === "auth/user-not-found") {
            return res.status(404).json({ error: "User not found." });
        }
        console.error("[VITALDESK] /api/admin/users/:uid/role error:", err.message);
        return res.status(500).json({ error: "Failed to update user role." });
    }
});

/**
 * PATCH /api/admin/users/:uid/status
 * Enables or disables a Firebase Auth user account and revokes active sessions if disabled.
 * Protects the Super Admin account from being disabled.
 */
router.patch("/users/:uid/status", async (req, res) => {
    try {
        const uid = String(req.params.uid || "").trim();
        const disabled = req.body.disabled;

        if (!uid || typeof disabled !== "boolean") {
            return res.status(400).json({ error: "Valid UID and boolean 'disabled' flag are required." });
        }

        if (uid === req.user.uid && disabled) {
            return res.status(400).json({ error: "You cannot disable your own administrator account." });
        }

        const auth = getAuth();
        const db = getFirestore();
        const existingUser = await auth.getUser(uid);
        const targetIsSuper =
            isSuperAdminUid(uid) ||
            Boolean(existingUser.customClaims && existingUser.customClaims.superAdmin === true);

        if (targetIsSuper && disabled) {
            return res.status(403).json({ error: "Forbidden: The Super Admin account cannot be disabled." });
        }

        const updatedUser = await auth.updateUser(uid, { disabled });

        if (disabled) {
            await auth.revokeRefreshTokens(uid);
            const activeSnap = await db.collection("auth_logs").where("uid", "==", uid).get();
            const batch = db.batch();
            let count = 0;
            activeSnap.forEach((doc) => {
                if (doc.data().sessionStatus === "Active") {
                    batch.update(doc.ref, {
                        logoutTimestamp: FieldValue.serverTimestamp(),
                        logoutTimestampIso: new Date().toISOString(),
                        sessionStatus: "Logged Out"
                    });
                    count += 1;
                }
            });
            if (count > 0) await batch.commit();
        }

        await db
            .collection("users")
            .doc(uid)
            .set(
                {
                    uid,
                    email: updatedUser.email || "",
                    accountStatus: disabled ? "disabled" : "active",
                    updatedAt: FieldValue.serverTimestamp()
                },
                { merge: true }
            );

        return res.json({
            uid,
            disabled: Boolean(updatedUser.disabled),
            status: updatedUser.disabled ? "Disabled" : "Active"
        });
    } catch (err) {
        if (err && err.code === "auth/user-not-found") {
            return res.status(404).json({ error: "User not found." });
        }
        console.error("[VITALDESK] /api/admin/users/:uid/status error:", err.message);
        return res.status(500).json({ error: "Failed to update account status." });
    }
});

/**
 * GET /api/admin/auth-logs
 * Queries Cloud Firestore auth_logs with search, outcome/session filters, date range, and pagination.
 */
router.get("/auth-logs", async (req, res) => {
    try {
        const search = String(req.query.search || "").trim().toLowerCase();
        const outcome = String(req.query.outcome || "all").trim().toLowerCase();
        const sessionStatus = String(req.query.sessionStatus || "all").trim();
        const startDate = String(req.query.startDate || "").trim();
        const endDate = String(req.query.endDate || "").trim();
        const page = Math.max(1, parseInt(req.query.page, 10) || 1);
        const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 15));

        const startMs = startDate ? new Date(`${startDate}T00:00:00.000Z`).getTime() : null;
        const endMs = endDate ? new Date(`${endDate}T23:59:59.999Z`).getTime() : null;

        const snap = await getFirestore()
            .collection("auth_logs")
            .orderBy("loginTimestamp", "desc")
            .get();

        let logs = [];
        snap.forEach((doc) => {
            logs.push(formatAuthLog(doc));
        });

        if (search) {
            logs = logs.filter(
                (l) =>
                    (l.uid && l.uid.toLowerCase().includes(search)) ||
                    (l.email && l.email.toLowerCase().includes(search)) ||
                    (l.provider && l.provider.toLowerCase().includes(search))
            );
        }

        if (outcome === "success" || outcome === "failure") {
            logs = logs.filter((l) => l.outcome === outcome);
        }

        if (sessionStatus !== "all") {
            logs = logs.filter((l) => l.sessionStatus === sessionStatus);
        }

        if (startMs && !Number.isNaN(startMs)) {
            logs = logs.filter((l) => l.loginTimestamp && new Date(l.loginTimestamp).getTime() >= startMs);
        }

        if (endMs && !Number.isNaN(endMs)) {
            logs = logs.filter((l) => l.loginTimestamp && new Date(l.loginTimestamp).getTime() <= endMs);
        }

        const total = logs.length;
        const totalPages = Math.max(1, Math.ceil(total / limit));
        const safePage = Math.min(page, totalPages);
        const start = (safePage - 1) * limit;
        const paginated = logs.slice(start, start + limit);

        return res.json({
            logs: paginated,
            total,
            page: safePage,
            totalPages,
            limit
        });
    } catch (err) {
        console.error("[VITALDESK] /api/admin/auth-logs error:", err.message);
        return res.status(500).json({ error: "Failed to retrieve authentication logs." });
    }
});

/**
 * GET /api/admin/doctors
 * Lists active Doctor accounts (uid, fullName, email) for assigning clinical records.
 */
router.get("/doctors", async (req, res) => {
    try {
        const allUsers = await listAllUsersMerged();
        const doctors = allUsers
            .filter((u) => u.role === "doctor" && !u.disabled)
            .map((u) => ({
                uid: u.uid,
                fullName: u.fullName,
                email: u.email
            }));
        return res.json({ doctors });
    } catch (err) {
        console.error("[VITALDESK] /api/admin/doctors error:", err.message);
        return res.status(500).json({ error: "Failed to list doctors." });
    }
});

/**
 * POST /api/admin/doctors
 * Creates a verified Doctor Firebase Authentication account with role='doctor' custom claim.
 */
router.post("/doctors", async (req, res) => {
    try {
        const fullName = sanitizeAdminText(req.body && req.body.fullName, 100);
        const email = sanitizeAdminText(req.body && req.body.email, 254).toLowerCase();
        const password = typeof (req.body && req.body.password) === "string" ? req.body.password : "";
        const specialization = sanitizeAdminText(req.body && req.body.specialization, 100) || "General Medicine";

        if (fullName.length < 2) {
            return res.status(400).json({ error: "Doctor full name must be at least 2 characters." });
        }
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            return res.status(400).json({ error: "Valid doctor email address is required." });
        }
        if (password.length < 6 || password.length > 128) {
            return res.status(400).json({ error: "Temporary password must be 6–128 characters." });
        }

        const auth = getAuth();
        const userRecord = await auth.createUser({
            email,
            password,
            displayName: fullName,
            emailVerified: false
        });

        await auth.setCustomUserClaims(userRecord.uid, {
            role: "doctor",
            admin: false,
            superAdmin: false
        });

        await getFirestore().collection("users").doc(userRecord.uid).set({
            uid: userRecord.uid,
            fullName,
            email,
            role: "doctor",
            specialization,
            isSuperAdmin: false,
            accountStatus: "active",
            createdAt: (userRecord.metadata && userRecord.metadata.creationTime) || new Date().toUTCString(),
            lastSignInAt: null,
            updatedAt: FieldValue.serverTimestamp()
        }, { merge: true });

        return res.status(201).json({
            uid: userRecord.uid,
            fullName,
            email,
            role: "doctor",
            specialization
        });
    } catch (err) {
        if (err && err.code === "auth/email-already-exists") {
            return res.status(409).json({ error: "An account with this email already exists." });
        }
        console.error("[VITALDESK] POST /api/admin/doctors error:", err.message);
        return res.status(500).json({ error: "Failed to create doctor account." });
    }
});

/**
 * PATCH /api/admin/rtdb/:collection/:key/assign-doctor
 * Assigns a clinical RTDB record to a specific Doctor UID.
 */
router.patch("/rtdb/:collection/:key/assign-doctor", async (req, res) => {
    try {
        const collection = String(req.params.collection || "").trim();
        const key = String(req.params.key || "").trim();
        const doctorUid = String(req.body.doctorUid || "").trim();

        const allowed = new Set(["appointments", "lab_bookings", "uploaded_prescriptions"]);
        if (!allowed.has(collection) || !key || !/^[a-zA-Z0-9_-]+$/.test(key)) {
            return res.status(400).json({ error: "Invalid collection or record key." });
        }

        const rtdb = getDatabase();
        const recordRef = rtdb.ref(`${collection}/${key}`);
        const snap = await recordRef.once("value");
        if (!snap.exists()) {
            return res.status(404).json({ error: "Record not found." });
        }

        if (!doctorUid) {
            await recordRef.update({ doctorUid: null, assignedDoctorName: null });
            return res.json({ key, doctorUid: null });
        }

        const docUser = await getAuth().getUser(doctorUid);
        const docRole = normalizeRole(docUser.customClaims && docUser.customClaims.role);
        if (docRole !== "doctor" || docUser.disabled) {
            return res.status(400).json({ error: "Target user is not an active Doctor." });
        }

        const assignedDoctorName =
            docUser.displayName || (docUser.email ? docUser.email.split("@")[0] : "Doctor");

        await recordRef.update({
            doctorUid: docUser.uid,
            assignedDoctorName
        });

        await sendNotification({
            targetUid: docUser.uid,
            targetEmail: docUser.email,
            title: "New Patient Record Assigned",
            message: `Admin assigned a ${collection.replace(/_/g, " ")} record to you.`,
            category: collection,
            relatedId: key
        });

        const existingRecord = snap.val() || {};
        if (existingRecord.uid) {
            await sendNotification({
                targetUid: existingRecord.uid,
                title: "Doctor Assigned",
                message: `${assignedDoctorName} has been assigned to your ${collection.replace(/_/g, " ")}.`,
                category: collection,
                relatedId: key
            });
        }

        return res.json({ key, doctorUid: docUser.uid, assignedDoctorName });
    } catch (err) {
        if (err && err.code === "auth/user-not-found") {
            return res.status(404).json({ error: "Doctor user not found." });
        }
        console.error("[VITALDESK] /api/admin/rtdb/assign-doctor error:", err.message);
        return res.status(500).json({ error: "Failed to assign doctor." });
    }
});

const RTDB_COLLECTION_STATUSES = {
    appointments: new Set(["Paid", "Confirmed", "Completed", "Cancelled"]),
    orders: new Set(["Paid & Pending", "Packed", "Dispatched", "Delivered", "Cancelled"]),
    lab_bookings: new Set(["Paid", "Sample Collected", "Report Ready", "Cancelled"]),
    ambulance_requests: new Set(["Requested", "Dispatched", "Arrived", "Completed"]),
    uploaded_prescriptions: new Set(["Recorded on Cloud", "Reviewed", "Ready for Pickup"]),
    contact_messages: new Set(["New", "Replied", "Resolved"])
};

function sanitizeAdminText(value, maxLen) {
    if (typeof value !== "string") return "";
    return value
        .replace(/[\u0000-\u001F\u007F]/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, maxLen);
}

async function readRtdbCollection(collectionName) {
    const snap = await getDatabase().ref(collectionName).once("value");
    const items = [];
    snap.forEach((child) => {
        const val = child.val();
        if (val && typeof val === "object") {
            items.push({ key: child.key, value: val });
        }
    });
    return items.reverse();
}

/**
 * GET /api/admin/rtdb-summary
 * Reads all 6 hospital Realtime Database collections via Admin SDK for the Admin Panel.
 */
router.get("/rtdb-summary", async (req, res) => {
    try {
        const names = Object.keys(RTDB_COLLECTION_STATUSES);
        const results = await Promise.all(names.map((name) => readRtdbCollection(name)));
        const collections = {};
        const counts = {};
        names.forEach((name, idx) => {
            collections[name] = results[idx];
            counts[name] = results[idx].length;
        });
        return res.json({ collections, counts });
    } catch (err) {
        console.error("[VITALDESK] /api/admin/rtdb-summary error:", err.message);
        return res.status(500).json({ error: "Failed to load Realtime Database collections." });
    }
});

/**
 * GET /api/admin/rtdb/:collection
 * Reads a single Realtime Database collection via Admin SDK.
 */
router.get("/rtdb/:collection", async (req, res) => {
    try {
        const collection = String(req.params.collection || "").trim();
        if (!Object.prototype.hasOwnProperty.call(RTDB_COLLECTION_STATUSES, collection)) {
            return res.status(400).json({ error: "Invalid collection name." });
        }
        const items = await readRtdbCollection(collection);
        return res.json({ collection, items, total: items.length });
    } catch (err) {
        console.error("[VITALDESK] GET /api/admin/rtdb/:collection error:", err.message);
        return res.status(500).json({ error: "Failed to load collection records." });
    }
});

/**
 * POST /api/admin/rtdb/appointments
 * Creates a new appointment in Realtime Database via Admin SDK.
 */
router.post("/rtdb/appointments", async (req, res) => {
    try {
        const name = sanitizeAdminText(req.body && req.body.name, 100);
        const phone = sanitizeAdminText(req.body && req.body.phone, 24);
        const doctor = sanitizeAdminText(req.body && req.body.doctor, 100);
        const doctorUid = sanitizeAdminText(req.body && req.body.doctorUid, 128);
        const requestedStatus = sanitizeAdminText(req.body && req.body.status, 32) || "Confirmed";

        if (name.length < 2) {
            return res.status(400).json({ error: "Patient name must be at least 2 characters." });
        }
        if (!/^[0-9+\-\s()]{7,20}$/.test(phone)) {
            return res.status(400).json({ error: "Phone number must be 7–20 valid digits/characters." });
        }
        if (doctor.length < 2) {
            return res.status(400).json({ error: "Doctor name is required." });
        }
        if (!RTDB_COLLECTION_STATUSES.appointments.has(requestedStatus)) {
            return res.status(400).json({ error: "Invalid appointment status." });
        }

        let verifiedDoctorUid = null;
        if (doctorUid) {
            const docUser = await getAuth().getUser(doctorUid);
            const docRole = normalizeRole(docUser.customClaims && docUser.customClaims.role);
            if (docRole === "doctor" && !docUser.disabled) {
                verifiedDoctorUid = docUser.uid;
            }
        }

        const value = {
            name,
            phone,
            doctor,
            doctorUid: verifiedDoctorUid,
            createdAt: new Date().toLocaleString(),
            createdAtIso: new Date().toISOString(),
            status: requestedStatus,
            createdByAdminUid: req.user.uid
        };

        const ref = await getDatabase().ref("appointments").push(value);

        if (verifiedDoctorUid) {
            await sendNotification({
                targetUid: verifiedDoctorUid,
                title: "New Appointment Scheduled",
                message: `Admin scheduled an appointment for ${name} (${phone}).`,
                category: "appointments",
                relatedId: ref.key
            });
        }

        return res.status(201).json({ key: ref.key, value });
    } catch (err) {
        console.error("[VITALDESK] POST /api/admin/rtdb/appointments error:", err.message);
        return res.status(500).json({ error: "Failed to create appointment." });
    }
});

/**
 * PATCH /api/admin/rtdb/:collection/:key
 * Updates status on any hospital RTDB record via Admin SDK.
 */
router.patch("/rtdb/:collection/:key", async (req, res) => {
    try {
        const collection = String(req.params.collection || "").trim();
        const key = String(req.params.key || "").trim();
        const status = sanitizeAdminText(req.body && req.body.status, 40);

        const allowedStatuses = RTDB_COLLECTION_STATUSES[collection];
        if (!allowedStatuses || !key || !/^[a-zA-Z0-9_-]+$/.test(key)) {
            return res.status(400).json({ error: "Invalid collection or record key." });
        }
        if (!allowedStatuses.has(status)) {
            return res.status(400).json({ error: "Invalid status value for " + collection + "." });
        }

        const ref = getDatabase().ref(`${collection}/${key}`);
        const snap = await ref.once("value");
        if (!snap.exists()) {
            return res.status(404).json({ error: "Record not found." });
        }

        await ref.update({ status });

        const record = snap.val() || {};
        if (record.uid) {
            await sendNotification({
                targetUid: record.uid,
                title: `${collection.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase())} Update`,
                message: `Your record status was updated to "${status}".`,
                category: collection,
                relatedId: key
            });
        } else if (collection === "ambulance_requests") {
            await sendNotification({
                targetUid: req.user.uid,
                title: "Ambulance Status Updated",
                message: `Emergency request for ${record.name || "Patient"} updated to "${status}".`,
                category: collection,
                relatedId: key
            });
        }

        return res.json({ key, status });
    } catch (err) {
        console.error("[VITALDESK] PATCH /api/admin/rtdb/:collection/:key error:", err.message);
        return res.status(500).json({ error: "Failed to update record status." });
    }
});

/**
 * GET /api/admin/rtdb/uploaded_prescriptions/:key/file
 * Allows Super Admin to view/download stored prescription files from Firebase Storage.
 */
router.get("/rtdb/uploaded_prescriptions/:key/file", async (req, res) => {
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
        console.error("[VITALDESK] GET /api/admin/rtdb/uploaded_prescriptions/:key/file error:", err.message);
        return res.status(500).json({ error: "Failed to download prescription file." });
    }
});

async function buildMergedPaymentsList() {
    const rtdb = getDatabase();
    const [paySnap, intentsSnap, apptSnap, ordSnap, labSnap, usersList] = await Promise.all([
        rtdb.ref("payments").once("value"),
        rtdb.ref("payment_intents").once("value"),
        rtdb.ref("appointments").once("value"),
        rtdb.ref("orders").once("value"),
        rtdb.ref("lab_bookings").once("value"),
        listAllUsersMerged().catch(() => [])
    ]);

    const userMap = new Map(usersList.map((u) => [u.uid, u]));
    const byKey = new Map();
    const seenOrderIds = new Set();
    const seenPaymentIds = new Set();
    const linkedRecordSeen = new Set();

    // 1. Canonical records under /payments/{paymentId}
    paySnap.forEach((child) => {
        const v = child.val();
        if (!v || typeof v !== "object") return;
        const paymentId = v.razorpayPaymentId || v.paymentId || (String(child.key).startsWith("pay_") ? child.key : null);
        const orderId = v.orderId || v.razorpayOrderId || child.key;
        const recordKey = paymentId || orderId;
        const u = v.uid ? userMap.get(v.uid) : null;

        if (orderId) seenOrderIds.add(orderId);
        if (paymentId) seenPaymentIds.add(paymentId);
        if (v.linkedCollection && v.linkedRecordKey) {
            linkedRecordSeen.add(`${v.linkedCollection}:${v.linkedRecordKey}`);
        }

        byKey.set(recordKey, {
            id: recordKey,
            orderId,
            razorpayOrderId: v.razorpayOrderId || orderId,
            razorpayPaymentId: paymentId,
            uid: v.uid || null,
            patientName: v.patientName || (u && u.fullName) || "Patient",
            patientEmail: v.patientEmail || v.email || (u && u.email) || "N/A",
            email: v.email || v.patientEmail || (u && u.email) || "N/A",
            patientPhone: v.patientPhone || "",
            amountInr: Number(v.amountInr ?? v.amount ?? 0),
            currency: v.currency || "INR",
            flowType: v.flowType || v.linkedCollection || "",
            purpose: v.purpose || getPurposeLabel(v.flowType || v.linkedCollection),
            summary: v.summary || getPurposeLabel(v.flowType),
            method: v.method || null,
            status: v.status || "Pending",
            verified: Boolean(v.verified),
            webhookConfirmed: Boolean(v.webhookConfirmed),
            paymentMode: v.paymentMode || "test",
            refundAmountInr: Number(v.refundAmountInr || 0),
            refundId: v.refundId || null,
            failureReason: v.failureReason || null,
            linkedCollection: v.linkedCollection || null,
            linkedRecordKey: v.linkedRecordKey || null,
            serverTimestamp: v.serverTimestamp || null,
            createdAt: v.createdAt || null,
            createdAtIso: v.createdAtIso || v.paidAtIso || null,
            paidAtIso: v.paidAtIso || null,
            updatedAtIso: v.updatedAtIso || v.createdAtIso || null
        });
    });

    // 2. Include pending / unattempted / paymentId-less failed orders from /payment_intents/{orderId}
    intentsSnap.forEach((child) => {
        const v = child.val();
        if (!v || typeof v !== "object") return;
        if (seenOrderIds.has(child.key)) return;
        if (v.razorpayPaymentId && seenPaymentIds.has(v.razorpayPaymentId)) return;

        const u = v.uid ? userMap.get(v.uid) : null;
        const pendingRec = v.pendingRecord || {};
        const intentStatus = String(v.status || "created").toLowerCase();
        const mappedStatus =
            intentStatus === "paid" ? "Paid" :
            (intentStatus === "failed" || intentStatus === "signature_failed") ? "Failed" : "Pending";

        if (v.flowType && v.savedKey) {
            linkedRecordSeen.add(`${v.flowType}:${v.savedKey}`);
        }
        seenOrderIds.add(child.key);
        byKey.set(child.key, {
            id: child.key,
            orderId: child.key,
            razorpayOrderId: child.key,
            razorpayPaymentId: v.razorpayPaymentId || null,
            uid: v.uid || null,
            patientName: pendingRec.name || pendingRec.patient_name || (u && u.fullName) || "Patient",
            patientEmail: (u && u.email) || "N/A",
            email: (u && u.email) || "N/A",
            patientPhone: pendingRec.phone || pendingRec.patient_phone || "",
            amountInr: Number(v.amountInr || 0),
            currency: "INR",
            flowType: v.flowType || "",
            purpose: getPurposeLabel(v.flowType),
            summary: v.summary || getPurposeLabel(v.flowType),
            method: null,
            status: mappedStatus,
            verified: mappedStatus === "Paid",
            webhookConfirmed: false,
            paymentMode: v.paymentMode || "test",
            refundAmountInr: 0,
            refundId: null,
            failureReason: v.failureReason || null,
            linkedCollection: v.flowType || null,
            linkedRecordKey: v.savedKey || null,
            serverTimestamp: v.serverTimestamp || null,
            createdAt: v.createdAt || pendingRec.createdAt || pendingRec.date || pendingRec.booking_time || null,
            createdAtIso: v.createdAtIso || null,
            paidAtIso: v.verifiedAtIso || null,
            updatedAtIso: v.verifiedAtIso || v.lastAttemptIso || v.createdAtIso || null
        });
    });

    // 3. Include any historical verified operational records not yet mirrored under /payments
    [
        ["appointments", apptSnap],
        ["orders", ordSnap],
        ["lab_bookings", labSnap]
    ].forEach(([col, snap]) => {
        snap.forEach((child) => {
            const v = child.val();
            if (!v || typeof v !== "object") return;
            if (linkedRecordSeen.has(`${col}:${child.key}`)) return;
            if (!v.paymentVerified && !v.razorpayOrderId && !v.razorpayPaymentId) return;
            if (v.razorpayPaymentId && seenPaymentIds.has(v.razorpayPaymentId)) return;
            if (v.razorpayOrderId && seenOrderIds.has(v.razorpayOrderId)) return;

            const recordKey = v.razorpayPaymentId || v.razorpayOrderId || `rec_${col}_${child.key}`;
            const u = v.uid ? userMap.get(v.uid) : null;
            byKey.set(recordKey, {
                id: recordKey,
                orderId: v.razorpayOrderId || recordKey,
                razorpayOrderId: v.razorpayOrderId || "—",
                razorpayPaymentId: v.razorpayPaymentId || null,
                uid: v.uid || null,
                patientName: v.name || v.patient_name || (u && u.fullName) || "Patient",
                patientEmail: (u && u.email) || "N/A",
                email: (u && u.email) || "N/A",
                patientPhone: v.phone || v.patient_phone || "",
                amountInr: Number(v.total_bill || v.amount || 0),
                currency: "INR",
                flowType: col,
                purpose: getPurposeLabel(col),
                summary: v.doctor || v.medicine || v.test_type || getPurposeLabel(col),
                method: v.paymentMethod || null,
                status: v.paymentStatus || "Paid",
                verified: Boolean(v.paymentVerified),
                webhookConfirmed: false,
                paymentMode: v.paymentMode || "test",
                refundAmountInr: Number(v.refundAmountInr || 0),
                refundId: v.refundId || null,
                failureReason: null,
                linkedCollection: col,
                linkedRecordKey: child.key,
                serverTimestamp: null,
                createdAt: v.createdAt || v.date || v.booking_time || null,
                createdAtIso: v.createdAtIso || v.verifiedAtIso || null,
                paidAtIso: v.verifiedAtIso || null,
                updatedAtIso: v.verifiedAtIso || v.createdAtIso || null
            });
        });
    });

    return Array.from(byKey.values()).sort((a, b) => {
        const ta = a.createdAtIso ? new Date(a.createdAtIso).getTime() : Number(a.serverTimestamp || 0);
        const tb = b.createdAtIso ? new Date(b.createdAtIso).getTime() : Number(b.serverTimestamp || 0);
        return tb - ta;
    });
}

/**
 * GET /api/admin/payments
 * Returns Payment Management KPI metrics + searchable/filterable/paginated transaction history.
 */
router.get("/payments", async (req, res) => {
    try {
        const search = String(req.query.search || "").trim().toLowerCase();
        const statusFilter = String(req.query.status || "all").trim();
        const startDate = String(req.query.startDate || "").trim();
        const endDate = String(req.query.endDate || "").trim();
        const page = Math.max(1, parseInt(req.query.page, 10) || 1);
        const limit = Math.min(500, Math.max(1, parseInt(req.query.limit, 10) || 15));

        const startMs = startDate ? new Date(`${startDate}T00:00:00.000Z`).getTime() : null;
        const endMs = endDate ? new Date(`${endDate}T23:59:59.999Z`).getTime() : null;

        const allPayments = await buildMergedPaymentsList();

        let grossPaidInr = 0;
        let successfulTransactions = 0;
        let pendingPayments = 0;
        let failedPayments = 0;
        let totalRefundsInr = 0;
        let refundCount = 0;

        allPayments.forEach((p) => {
            if (p.status === "Paid" || p.status === "Partially Refunded" || p.status === "Refunded") {
                successfulTransactions += 1;
                grossPaidInr += Number(p.amountInr || 0);
            } else if (p.status === "Pending") {
                pendingPayments += 1;
            } else if (p.status === "Failed") {
                failedPayments += 1;
            }
            if (Number(p.refundAmountInr || 0) > 0 || p.status === "Refunded" || p.status === "Partially Refunded") {
                refundCount += 1;
                totalRefundsInr += Number(p.refundAmountInr || 0);
            }
        });

        let filtered = allPayments;
        if (search) {
            filtered = filtered.filter((p) =>
                (p.patientName && p.patientName.toLowerCase().includes(search)) ||
                (p.patientEmail && p.patientEmail.toLowerCase().includes(search)) ||
                (p.uid && p.uid.toLowerCase().includes(search)) ||
                (p.razorpayOrderId && p.razorpayOrderId.toLowerCase().includes(search)) ||
                (p.razorpayPaymentId && p.razorpayPaymentId.toLowerCase().includes(search)) ||
                (p.purpose && p.purpose.toLowerCase().includes(search)) ||
                (p.summary && p.summary.toLowerCase().includes(search))
            );
        }

        if (statusFilter !== "all") {
            filtered = filtered.filter((p) => p.status === statusFilter);
        }

        if (startMs && !Number.isNaN(startMs)) {
            filtered = filtered.filter((p) => p.createdAtIso && new Date(p.createdAtIso).getTime() >= startMs);
        }
        if (endMs && !Number.isNaN(endMs)) {
            filtered = filtered.filter((p) => p.createdAtIso && new Date(p.createdAtIso).getTime() <= endMs);
        }

        const total = filtered.length;
        const totalPages = Math.max(1, Math.ceil(total / limit));
        const safePage = Math.min(page, totalPages);
        const start = (safePage - 1) * limit;
        const paginated = filtered.slice(start, start + limit);

        const rzpCreds = getRazorpayCredentials();

        return res.json({
            payments: paginated,
            total,
            page: safePage,
            totalPages,
            limit,
            analytics: {
                totalCollectionsInr: Math.max(0, grossPaidInr - totalRefundsInr),
                grossPaidInr,
                successfulTransactions,
                pendingPayments,
                failedPayments,
                totalRefundsInr,
                refundCount,
                totalRecords: allPayments.length,
                razorpayConfigured: rzpCreds.configured,
                razorpayMode: rzpCreds.mode,
                webhookConfigured: Boolean(getRazorpayWebhookSecret())
            }
        });
    } catch (err) {
        console.error("[VITALDESK] GET /api/admin/payments error:", err.message);
        return res.status(500).json({ error: "Failed to load payments data." });
    }
});

/**
 * GET /api/admin/payments/:orderId
 * Returns detailed payment metadata plus linked RTDB record if present.
 */
router.get("/payments/:orderId", async (req, res) => {
    try {
        const orderId = String(req.params.orderId || "").trim();
        if (!orderId || !/^[a-zA-Z0-9_-]+$/.test(orderId)) {
            return res.status(400).json({ error: "Invalid order ID." });
        }

        const allPayments = await buildMergedPaymentsList();
        const payment = allPayments.find((p) =>
            p.id === orderId ||
            p.orderId === orderId ||
            p.razorpayOrderId === orderId ||
            p.razorpayPaymentId === orderId
        );
        if (!payment) {
            return res.status(404).json({ error: "Payment transaction not found." });
        }

        let linkedRecord = null;
        if (payment.linkedCollection && payment.linkedRecordKey) {
            const snap = await getDatabase().ref(`${payment.linkedCollection}/${payment.linkedRecordKey}`).once("value");
            if (snap.exists()) linkedRecord = snap.val();
        }

        const rzpCreds = getRazorpayCredentials();
        return res.json({
            payment,
            linkedRecord,
            capabilities: {
                syncEnabled: rzpCreds.configured && String(payment.razorpayOrderId || "").startsWith("order_"),
                refundEnabled: rzpCreds.configured && Boolean(payment.razorpayPaymentId) && (payment.status === "Paid" || payment.status === "Partially Refunded"),
                webhookConfigured: Boolean(getRazorpayWebhookSecret())
            }
        });
    } catch (err) {
        console.error("[VITALDESK] GET /api/admin/payments/:orderId error:", err.message);
        return res.status(500).json({ error: "Failed to load payment details." });
    }
});

/**
 * POST /api/admin/payments/:orderId/sync
 * Queries Razorpay Orders Payments API and synchronizes real status (Paid, Pending, Failed, Refunded).
 */
router.post("/payments/:orderId/sync", async (req, res) => {
    try {
        const orderId = String(req.params.orderId || "").trim();
        if (!orderId || !/^order_[a-zA-Z0-9_]+$/.test(orderId)) {
            return res.status(400).json({ error: "A valid Razorpay order_id (order_*) is required for sync." });
        }

        const creds = getRazorpayCredentials();
        if (!creds.configured) {
            return res.status(503).json({ error: "Razorpay credentials are not configured on the server." });
        }

        const rzpResp = await razorpayApiRequest(`/orders/${encodeURIComponent(orderId)}/payments`, creds);
        if (!rzpResp.ok) {
            return res.status(502).json({
                error: (rzpResp.data && rzpResp.data.error && rzpResp.data.error.description) || "Failed to fetch payment status from Razorpay."
            });
        }

        const items = Array.isArray(rzpResp.data && rzpResp.data.items) ? rzpResp.data.items : [];
        const rtdb = getDatabase();
        const nowIso = new Date().toISOString();

        const capturedOrRefunded = items.find((p) => p.status === "captured" || p.status === "refunded") || null;
        if (capturedOrRefunded) {
            const finalized = await finalizeVerifiedPayment({
                orderId,
                paymentId: capturedOrRefunded.id,
                mode: creds.mode,
                source: "admin_sync",
                method: capturedOrRefunded.method,
                payerEmail: capturedOrRefunded.email,
                payerContact: capturedOrRefunded.contact
            });

            const refundedInr = Math.round(Number(capturedOrRefunded.amount_refunded || 0)) / 100;
            const totalInr = Math.round(Number(capturedOrRefunded.amount || 0)) / 100;
            let syncedStatus = "Paid";
            if (refundedInr > 0) {
                syncedStatus = refundedInr >= totalInr ? "Refunded" : "Partially Refunded";
            }

            await rtdb.ref(`payments/${capturedOrRefunded.id}`).update({
                status: syncedStatus,
                refundAmountInr: refundedInr,
                method: capturedOrRefunded.method || null,
                razorpayPaymentId: capturedOrRefunded.id,
                updatedAtIso: nowIso,
                serverTimestamp: ServerValue.TIMESTAMP || Date.now()
            });

            if (refundedInr > 0 && finalized.payment && finalized.payment.linkedCollection && finalized.payment.linkedRecordKey) {
                await rtdb.ref(`${finalized.payment.linkedCollection}/${finalized.payment.linkedRecordKey}`).update({
                    paymentStatus: syncedStatus,
                    refundAmountInr: refundedInr
                });
            }

            return res.json({ orderId, status: syncedStatus, paymentId: capturedOrRefunded.id, method: capturedOrRefunded.method || null, refundAmountInr: refundedInr });
        }

        const latestFailed = items.find((p) => p.status === "failed");
        if (latestFailed) {
            const reason = sanitizeAdminText(latestFailed.error_description || latestFailed.error_reason || "Payment failed", 240);
            await recordFailedPayment({
                orderId,
                paymentId: latestFailed.id,
                reason,
                method: latestFailed.method || null,
                source: "admin_sync"
            });
            return res.json({ orderId, status: "Failed", paymentId: latestFailed.id, method: latestFailed.method || null, failureReason: reason });
        }

        return res.json({ orderId, status: "Pending", attempts: items.length });
    } catch (err) {
        console.error("[VITALDESK] POST /api/admin/payments/:orderId/sync error:", err.message);
        return res.status(500).json({ error: "Failed to synchronize payment with Razorpay." });
    }
});

/**
 * POST /api/admin/payments/:orderId/refund
 * Issues a real refund through Razorpay Refunds API and records verified refund metadata in RTDB.
 */
router.post("/payments/:orderId/refund", async (req, res) => {
    try {
        const orderId = String(req.params.orderId || "").trim();
        if (!orderId || !/^[a-zA-Z0-9_-]+$/.test(orderId)) {
            return res.status(400).json({ error: "Invalid order ID." });
        }

        const creds = getRazorpayCredentials();
        if (!creds.configured) {
            return res.status(503).json({ error: "Razorpay credentials are not configured on the server." });
        }

        const rtdb = getDatabase();
        let targetKey = orderId;
        let paySnap = await rtdb.ref(`payments/${targetKey}`).once("value");

        if (!paySnap.exists()) {
            const allPaySnap = await rtdb.ref("payments").once("value");
            allPaySnap.forEach((child) => {
                const v = child.val();
                if (v && (v.razorpayOrderId === orderId || v.orderId === orderId || v.razorpayPaymentId === orderId)) {
                    targetKey = child.key;
                    paySnap = child;
                }
            });
        }

        if (!paySnap.exists()) {
            return res.status(404).json({ error: "Verified payment record not found under /payments." });
        }

        const payment = paySnap.val() || {};
        if (!payment.razorpayPaymentId || !payment.verified) {
            return res.status(400).json({ error: "Cannot refund an unverified or unpaid transaction." });
        }
        if (payment.status === "Refunded") {
            return res.status(409).json({ error: "This payment has already been fully refunded." });
        }

        const totalInr = Number(payment.amountInr ?? payment.amount ?? 0);
        const alreadyRefundedInr = Number(payment.refundAmountInr || 0);
        const remainingInr = Math.max(0, totalInr - alreadyRefundedInr);
        if (remainingInr <= 0) {
            return res.status(400).json({ error: "No refundable balance remains on this transaction." });
        }

        const requestedInrRaw = req.body && req.body.amountInr !== undefined && req.body.amountInr !== "" ? Number(req.body.amountInr) : remainingInr;
        if (!Number.isFinite(requestedInrRaw) || requestedInrRaw <= 0 || requestedInrRaw > remainingInr) {
            return res.status(400).json({ error: `Refund amount must be between ₹1 and ₹${remainingInr}.` });
        }

        const refundPaise = Math.round(requestedInrRaw * 100);
        const reason = sanitizeAdminText(req.body && req.body.reason, 200) || "Admin initiated refund";

        const refundResp = await razorpayApiRequest(`/payments/${encodeURIComponent(payment.razorpayPaymentId)}/refund`, creds, {
            method: "POST",
            body: {
                amount: refundPaise,
                notes: {
                    orderId: payment.razorpayOrderId || orderId,
                    reason,
                    refundedByAdminUid: req.user.uid
                }
            }
        });

        if (!refundResp.ok || !refundResp.data || !refundResp.data.id) {
            console.error("[VITALDESK][Admin][Payments] Razorpay refund API rejected request:", {
                paymentId: payment.razorpayPaymentId,
                status: refundResp.status,
                error: (refundResp.data && refundResp.data.error && refundResp.data.error.description) || "Unknown refund error"
            });
            return res.status(502).json({
                error: (refundResp.data && refundResp.data.error && refundResp.data.error.description) || "Razorpay rejected the refund request."
            });
        }

        const refundedNowInr = Math.round(Number(refundResp.data.amount || refundPaise)) / 100;
        const newTotalRefunded = alreadyRefundedInr + refundedNowInr;
        const nextStatus = newTotalRefunded >= totalInr ? "Refunded" : "Partially Refunded";
        const nowIso = new Date().toISOString();

        await rtdb.ref(`payments/${targetKey}`).update({
            status: nextStatus,
            refundAmountInr: newTotalRefunded,
            refundId: refundResp.data.id,
            refundReason: reason,
            refundedAtIso: nowIso,
            updatedAtIso: nowIso,
            serverTimestamp: ServerValue.TIMESTAMP || Date.now()
        });

        if (payment.linkedCollection && payment.linkedRecordKey) {
            await rtdb.ref(`${payment.linkedCollection}/${payment.linkedRecordKey}`).update({
                paymentStatus: nextStatus,
                refundAmountInr: newTotalRefunded,
                refundId: refundResp.data.id
            });
        }

        if (payment.uid) {
            await sendNotification({
                targetUid: payment.uid,
                targetEmail: payment.patientEmail || payment.email,
                title: `Payment ${nextStatus}`,
                message: `Refund of ₹${refundedNowInr} (${refundResp.data.id}) was processed for ${payment.summary || targetKey}.`,
                category: "payments",
                relatedId: targetKey
            });
        }

        return res.json({
            orderId: payment.razorpayOrderId || orderId,
            paymentId: payment.razorpayPaymentId,
            refundId: refundResp.data.id,
            refundedInr: refundedNowInr,
            totalRefundedInr: newTotalRefunded,
            status: nextStatus
        });
    } catch (err) {
        console.error("[VITALDESK] POST /api/admin/payments/:orderId/refund error:", err.message);
        return res.status(500).json({ error: "Failed to process refund." });
    }
});

/**
 * DELETE /api/admin/rtdb/:collection/:key
 * Deletes a record from Realtime Database via Admin SDK.
 */
router.delete("/rtdb/:collection/:key", async (req, res) => {
    try {
        const collection = String(req.params.collection || "").trim();
        const key = String(req.params.key || "").trim();

        if (!Object.prototype.hasOwnProperty.call(RTDB_COLLECTION_STATUSES, collection) || !key || !/^[a-zA-Z0-9_-]+$/.test(key)) {
            return res.status(400).json({ error: "Invalid collection or record key." });
        }

        const ref = getDatabase().ref(`${collection}/${key}`);
        const snap = await ref.once("value");
        if (!snap.exists()) {
            return res.status(404).json({ error: "Record not found." });
        }

        await ref.remove();
        return res.json({ deleted: true, key });
    } catch (err) {
        console.error("[VITALDESK] DELETE /api/admin/rtdb/:collection/:key error:", err.message);
        return res.status(500).json({ error: "Failed to delete record." });
    }
});

module.exports = router;
