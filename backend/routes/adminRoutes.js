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
    CMS_CONTENT_SECTIONS,
    DEFAULT_DOCTOR_IMAGE,
    DEFAULT_MEDICINE_IMAGE,
    DEFAULT_SERVICE_IMAGE,
    sanitizeImageUrl,
    normalizeSlugKey,
    ensureCmsInitialized,
    readCmsSnapshot,
    writeAdminAuditLog,
    readAdminAuditLogs
} = require("../utils/cmsStore");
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
        const [users, logsSnap, cms, appointments, auditData] = await Promise.all([
            listAllUsersMerged(),
            getFirestore().collection("auth_logs").orderBy("loginTimestamp", "desc").get(),
            readCmsSnapshot({ includeInactive: true }).catch(() => ({ doctors: [], medicines: [], services: [], siteContent: {}, contentItems: {} })),
            readRtdbCollection("appointments").catch(() => []),
            readAdminAuditLogs({ limit: 8, page: 1 }).catch(() => ({ logs: [] }))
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

        let pendingAppointments = 0;
        let approvedAppointments = 0;
        appointments.forEach((item) => {
            const st = String((item.value && item.value.status) || "").trim();
            if (st === "Pending" || st === "Paid") pendingAppointments += 1;
            if (st === "Approved" || st === "Confirmed") approvedAppointments += 1;
        });

        const recentRegistrations = [...users]
            .sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime())
            .slice(0, 5)
            .map((u) => ({
                uid: u.uid,
                fullName: u.fullName,
                email: u.email,
                role: u.role,
                createdAt: u.createdAt
            }));

        const recentAppointments = appointments.slice(0, 5).map((a) => ({
            key: a.key,
            name: (a.value && a.value.name) || "Patient",
            doctor: (a.value && a.value.doctor) || "Doctor",
            status: (a.value && a.value.status) || "Paid",
            createdAt: (a.value && (a.value.appointmentDate || a.value.createdAt)) || ""
        }));

        return res.json({
            totalUsers: users.length,
            totalPatients: roleBreakdown.patient,
            totalDoctors: cms.doctors.length,
            activeDoctors: cms.doctors.filter((d) => d.active !== false).length,
            totalMedicines: cms.medicines.length,
            activeMedicines: cms.medicines.filter((m) => m.active !== false).length,
            totalServices: cms.services.length,
            activeServices: cms.services.filter((s) => s.active !== false).length,
            totalAppointments: appointments.length,
            pendingAppointments,
            approvedAppointments,
            activeSessions,
            successfulLogins,
            failedLogins,
            roleBreakdown,
            recentActivities,
            recentRegistrations,
            recentAppointments,
            recentAuditLogs: auditData.logs || []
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

        await writeAdminAuditLog({
            adminUid: req.user.uid,
            adminEmail: req.user.email,
            action: "USER_ROLE_UPDATE",
            collection: "users",
            recordId: uid,
            summary: `Updated role for ${userRecord.email || uid} to ${nextRole}`
        });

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

        await writeAdminAuditLog({
            adminUid: req.user.uid,
            adminEmail: req.user.email,
            action: "DOCTOR_ACCOUNT_CREATE",
            collection: "doctors",
            recordId: userRecord.uid,
            summary: `Created verified Doctor account: ${fullName} (${email})`
        });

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
    appointments: new Set(["Pending", "Paid", "Approved", "Confirmed", "Rejected", "Completed", "Cancelled"]),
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

        await writeAdminAuditLog({
            adminUid: req.user.uid,
            adminEmail: req.user.email,
            action: "RECORD_STATUS_UPDATE",
            collection,
            recordId: key,
            summary: `Updated ${collection} (${key}) status to "${status}"`
        });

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
        await writeAdminAuditLog({
            adminUid: req.user.uid,
            adminEmail: req.user.email,
            action: "RECORD_DELETE",
            collection,
            recordId: key,
            summary: `Deleted record ${key} from ${collection}`
        });
        return res.json({ deleted: true, key });
    } catch (err) {
        console.error("[VITALDESK] DELETE /api/admin/rtdb/:collection/:key error:", err.message);
        return res.status(500).json({ error: "Failed to delete record." });
    }
});

// ============================================================================
// ADMIN ACTIVITY / AUDIT LOGS & DYNAMIC CMS ROUTES
// ============================================================================

/**
 * GET /api/admin/audit-logs
 * Reads immutable Admin Activity Logs from Cloud Firestore.
 */
router.get("/audit-logs", async (req, res) => {
    try {
        const search = String(req.query.search || "").trim();
        const action = String(req.query.action || "all").trim();
        const page = Math.max(1, parseInt(req.query.page, 10) || 1);
        const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 25));

        const data = await readAdminAuditLogs({ search, action, limit, page });
        return res.json(data);
    } catch (err) {
        console.error("[VITALDESK][Audit] GET /api/admin/audit-logs error:", err.message);
        return res.status(500).json({ error: "Failed to load admin activity logs." });
    }
});

async function checkStorageAvailability() {
    try {
        const bucket = getStorage().bucket();
        const [exists] = await bucket.exists();
        return Boolean(exists);
    } catch (_) {
        return false;
    }
}

/**
 * GET /api/admin/cms/all
 * Returns full CMS state (including inactive/unpublished items) plus Firebase Storage status.
 */
router.get("/cms/all", async (req, res) => {
    try {
        const [cms, storageAvailable] = await Promise.all([
            readCmsSnapshot({ includeInactive: true }),
            checkStorageAvailability()
        ]);
        return res.json({ ...cms, storageAvailable });
    } catch (err) {
        console.error("[VITALDESK][CMS] GET /api/admin/cms/all error:", err.message);
        return res.status(500).json({ error: "Failed to load CMS content." });
    }
});

/**
 * POST /api/admin/cms/upload-image
 * Uploads a validated CMS image to Firebase Storage if bucket is enabled; returns setup guidance otherwise.
 */
router.post("/cms/upload-image", async (req, res) => {
    try {
        const folder = sanitizeAdminText(req.body && req.body.folder, 32).toLowerCase() || "general";
        if (!/^(doctors|medicines|services|gallery|general)$/.test(folder)) {
            return res.status(400).json({ error: "Invalid image upload folder." });
        }

        const dataUrl = String((req.body && req.body.fileBase64) || "").trim();
        const match = dataUrl.match(/^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=]+)$/i);
        if (!match) {
            return res.status(400).json({ error: "Valid JPG, PNG, or WEBP base64 image is required." });
        }

        const ext = match[1].toLowerCase() === "jpg" ? "jpeg" : match[1].toLowerCase();
        const buffer = Buffer.from(match[2], "base64");
        if (buffer.length <= 0 || buffer.length > 3 * 1024 * 1024) {
            return res.status(400).json({ error: "Image must be between 1 byte and 3 MB." });
        }

        const bucket = getStorage().bucket();
        const [exists] = await bucket.exists().catch(() => [false]);
        if (!exists) {
            return res.status(503).json({
                code: "STORAGE_NOT_ENABLED",
                error: "Firebase Storage bucket is not enabled on this project yet. Enable Storage in Firebase Console or paste a direct Image URL instead."
            });
        }

        const filename = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}.${ext}`;
        const storagePath = `cms/${folder}/${filename}`;
        await bucket.file(storagePath).save(buffer, {
            resumable: false,
            metadata: { contentType: `image/${ext}` }
        });

        const url = `/api/public/cms/media/${folder}/${filename}`;
        await writeAdminAuditLog({
            adminUid: req.user.uid,
            adminEmail: req.user.email,
            action: "CMS_IMAGE_UPLOAD",
            collection: `cms/${folder}`,
            recordId: filename,
            summary: `Uploaded CMS image to Firebase Storage: ${storagePath}`
        });

        return res.status(201).json({ url, storagePath });
    } catch (err) {
        console.error("[VITALDESK][CMS] POST /api/admin/cms/upload-image error:", err.message);
        return res.status(500).json({ error: "Failed to upload CMS image." });
    }
});

function parseSlotsInput(slotsInput) {
    if (Array.isArray(slotsInput)) {
        return slotsInput.map((s) => sanitizeAdminText(String(s), 40)).filter(Boolean).slice(0, 20);
    }
    return String(slotsInput || "")
        .split(",")
        .map((s) => sanitizeAdminText(s, 40))
        .filter(Boolean)
        .slice(0, 20);
}

function validateDoctorPayload(body, existing = {}) {
    const name = sanitizeAdminText(body.name, 120);
    const specialization = sanitizeAdminText(body.specialization, 100);
    const qualification = sanitizeAdminText(body.qualification, 140) || "MBBS, MD";
    const experience = sanitizeAdminText(body.experience, 60) || "5 Years";
    const consultationFee = Number(body.consultationFee);
    const availability = sanitizeAdminText(body.availability, 40) || "Available";
    const availableDays = sanitizeAdminText(body.availableDays, 80) || "Mon–Fri";
    const timing = sanitizeAdminText(body.timing, 80) || "10:00 AM – 4:00 PM";
    const slots = parseSlotsInput(body.slots !== undefined ? body.slots : existing.slots);
    const description = sanitizeAdminText(body.description, 600);
    const contactInfo = sanitizeAdminText(body.contactInfo, 200);
    const profileImage = sanitizeImageUrl(body.profileImage, existing.profileImage || DEFAULT_DOCTOR_IMAGE);
    const doctorUid = sanitizeAdminText(body.doctorUid, 128) || existing.doctorUid || null;
    const active = body.active !== undefined ? Boolean(body.active) : (existing.active !== undefined ? Boolean(existing.active) : true);

    if (name.length < 2) return { error: "Doctor name must be at least 2 characters." };
    if (specialization.length < 2) return { error: "Specialization is required." };
    if (!Number.isFinite(consultationFee) || consultationFee < 50 || consultationFee > 50000) {
        return { error: "Consultation fee must be between ₹50 and ₹50,000." };
    }

    return {
        data: {
            name,
            specialization,
            qualification,
            experience,
            consultationFee: Math.round(consultationFee),
            availability,
            availableDays,
            timing,
            slots: slots.length ? slots : ["10:00 AM", "11:30 AM", "02:00 PM", "04:00 PM"],
            description,
            contactInfo,
            profileImage,
            doctorUid,
            active
        }
    };
}

router.post("/cms/doctors", async (req, res) => {
    try {
        await ensureCmsInitialized();
        const parsed = validateDoctorPayload(req.body || {});
        if (parsed.error) return res.status(400).json({ error: parsed.error });

        const id = normalizeSlugKey(parsed.data.name, "doc");
        const nowIso = new Date().toISOString();
        const record = {
            id,
            ...parsed.data,
            createdAtIso: nowIso,
            updatedAtIso: nowIso,
            updatedByUid: req.user.uid
        };

        const rtdb = getDatabase();
        await Promise.all([
            rtdb.ref(`cms/doctors/${id}`).set(record),
            rtdb.ref("cms/_seeded/doctors").set(true)
        ]);

        await writeAdminAuditLog({
            adminUid: req.user.uid,
            adminEmail: req.user.email,
            action: "CMS_DOCTOR_CREATE",
            collection: "cms/doctors",
            recordId: id,
            summary: `Added doctor "${record.name}" (${record.specialization}, ₹${record.consultationFee})`
        });

        return res.status(201).json({ doctor: record });
    } catch (err) {
        console.error("[VITALDESK][CMS] POST /cms/doctors error:", err.message);
        return res.status(500).json({ error: "Failed to save doctor." });
    }
});

router.put("/cms/doctors/:id", async (req, res) => {
    try {
        await ensureCmsInitialized();
        const id = String(req.params.id || "").trim();
        if (!id || !/^[a-zA-Z0-9_-]+$/.test(id)) return res.status(400).json({ error: "Invalid doctor ID." });

        const ref = getDatabase().ref(`cms/doctors/${id}`);
        const snap = await ref.once("value");
        if (!snap.exists()) return res.status(404).json({ error: "Doctor not found." });

        const existing = snap.val() || {};
        const parsed = validateDoctorPayload(req.body || {}, existing);
        if (parsed.error) return res.status(400).json({ error: parsed.error });

        const updated = {
            ...existing,
            id,
            ...parsed.data,
            updatedAtIso: new Date().toISOString(),
            updatedByUid: req.user.uid
        };
        await ref.set(updated);

        await writeAdminAuditLog({
            adminUid: req.user.uid,
            adminEmail: req.user.email,
            action: "CMS_DOCTOR_UPDATE",
            collection: "cms/doctors",
            recordId: id,
            summary: `Updated doctor "${updated.name}" (${updated.availableDays}, ${updated.timing}, ₹${updated.consultationFee})`
        });

        return res.json({ doctor: updated });
    } catch (err) {
        console.error("[VITALDESK][CMS] PUT /cms/doctors/:id error:", err.message);
        return res.status(500).json({ error: "Failed to update doctor." });
    }
});

router.patch("/cms/doctors/:id/toggle", async (req, res) => {
    try {
        await ensureCmsInitialized();
        const id = String(req.params.id || "").trim();
        if (!id || !/^[a-zA-Z0-9_-]+$/.test(id)) return res.status(400).json({ error: "Invalid doctor ID." });
        const ref = getDatabase().ref(`cms/doctors/${id}`);
        const snap = await ref.once("value");
        if (!snap.exists()) return res.status(404).json({ error: "Doctor not found." });

        const existing = snap.val() || {};
        const nextActive = typeof req.body.active === "boolean" ? req.body.active : existing.active === false;
        await ref.update({ active: nextActive, updatedAtIso: new Date().toISOString(), updatedByUid: req.user.uid });

        await writeAdminAuditLog({
            adminUid: req.user.uid,
            adminEmail: req.user.email,
            action: "CMS_DOCTOR_TOGGLE",
            collection: "cms/doctors",
            recordId: id,
            summary: `${nextActive ? "Activated" : "Deactivated"} doctor "${existing.name || id}"`
        });

        return res.json({ id, active: nextActive });
    } catch (err) {
        console.error("[VITALDESK][CMS] PATCH /cms/doctors/:id/toggle error:", err.message);
        return res.status(500).json({ error: "Failed to toggle doctor status." });
    }
});

router.delete("/cms/doctors/:id", async (req, res) => {
    try {
        await ensureCmsInitialized();
        const id = String(req.params.id || "").trim();
        if (!id || !/^[a-zA-Z0-9_-]+$/.test(id)) return res.status(400).json({ error: "Invalid doctor ID." });
        const ref = getDatabase().ref(`cms/doctors/${id}`);
        const snap = await ref.once("value");
        if (!snap.exists()) return res.status(404).json({ error: "Doctor not found." });

        const existing = snap.val() || {};
        await ref.remove();

        await writeAdminAuditLog({
            adminUid: req.user.uid,
            adminEmail: req.user.email,
            action: "CMS_DOCTOR_DELETE",
            collection: "cms/doctors",
            recordId: id,
            summary: `Removed doctor "${existing.name || id}"`
        });

        return res.json({ deleted: true, id });
    } catch (err) {
        console.error("[VITALDESK][CMS] DELETE /cms/doctors/:id error:", err.message);
        return res.status(500).json({ error: "Failed to delete doctor." });
    }
});

function validateMedicinePayload(body, existing = {}) {
    const name = sanitizeAdminText(body.name, 120);
    const category = sanitizeAdminText(body.category, 80) || "General Medicine";
    const price = Number(body.price);
    const description = sanitizeAdminText(body.description, 400);
    const imageUrl = sanitizeImageUrl(body.imageUrl, existing.imageUrl || DEFAULT_MEDICINE_IMAGE);
    const availability = sanitizeAdminText(body.availability, 40) || "In Stock";
    const requiresPrescription = body.requiresPrescription !== undefined
        ? Boolean(body.requiresPrescription)
        : Boolean(existing.requiresPrescription);
    const active = body.active !== undefined ? Boolean(body.active) : (existing.active !== undefined ? Boolean(existing.active) : true);

    if (name.length < 2) return { error: "Medicine name must be at least 2 characters." };
    if (!Number.isFinite(price) || price < 1 || price > 100000) {
        return { error: "Medicine price must be between ₹1 and ₹1,00,000." };
    }

    return {
        data: {
            name,
            category,
            price: Math.round(price),
            description,
            imageUrl,
            requiresPrescription,
            availability,
            active
        }
    };
}

router.post("/cms/medicines", async (req, res) => {
    try {
        await ensureCmsInitialized();
        const parsed = validateMedicinePayload(req.body || {});
        if (parsed.error) return res.status(400).json({ error: parsed.error });

        const id = normalizeSlugKey(parsed.data.name, "med");
        const nowIso = new Date().toISOString();
        const record = { id, ...parsed.data, createdAtIso: nowIso, updatedAtIso: nowIso, updatedByUid: req.user.uid };

        const rtdb = getDatabase();
        await Promise.all([
            rtdb.ref(`cms/medicines/${id}`).set(record),
            rtdb.ref("cms/_seeded/medicines").set(true)
        ]);

        await writeAdminAuditLog({
            adminUid: req.user.uid,
            adminEmail: req.user.email,
            action: "CMS_MEDICINE_CREATE",
            collection: "cms/medicines",
            recordId: id,
            summary: `Added medicine "${record.name}" (₹${record.price}, Rx: ${record.requiresPrescription})`
        });

        return res.status(201).json({ medicine: record });
    } catch (err) {
        console.error("[VITALDESK][CMS] POST /cms/medicines error:", err.message);
        return res.status(500).json({ error: "Failed to create medicine." });
    }
});

router.put("/cms/medicines/:id", async (req, res) => {
    try {
        await ensureCmsInitialized();
        const id = String(req.params.id || "").trim();
        if (!id || !/^[a-zA-Z0-9_-]+$/.test(id)) return res.status(400).json({ error: "Invalid medicine ID." });
        const ref = getDatabase().ref(`cms/medicines/${id}`);
        const snap = await ref.once("value");
        if (!snap.exists()) return res.status(404).json({ error: "Medicine not found." });

        const existing = snap.val() || {};
        const parsed = validateMedicinePayload(req.body || {}, existing);
        if (parsed.error) return res.status(400).json({ error: parsed.error });

        const updated = { ...existing, id, ...parsed.data, updatedAtIso: new Date().toISOString(), updatedByUid: req.user.uid };
        await ref.set(updated);

        await writeAdminAuditLog({
            adminUid: req.user.uid,
            adminEmail: req.user.email,
            action: "CMS_MEDICINE_UPDATE",
            collection: "cms/medicines",
            recordId: id,
            summary: `Updated medicine "${updated.name}" (₹${updated.price}, ${updated.availability})`
        });

        return res.json({ medicine: updated });
    } catch (err) {
        console.error("[VITALDESK][CMS] PUT /cms/medicines/:id error:", err.message);
        return res.status(500).json({ error: "Failed to update medicine." });
    }
});

router.patch("/cms/medicines/:id/toggle", async (req, res) => {
    try {
        await ensureCmsInitialized();
        const id = String(req.params.id || "").trim();
        if (!id || !/^[a-zA-Z0-9_-]+$/.test(id)) return res.status(400).json({ error: "Invalid medicine ID." });
        const ref = getDatabase().ref(`cms/medicines/${id}`);
        const snap = await ref.once("value");
        if (!snap.exists()) return res.status(404).json({ error: "Medicine not found." });

        const existing = snap.val() || {};
        const nextActive = typeof req.body.active === "boolean" ? req.body.active : existing.active === false;
        await ref.update({ active: nextActive, updatedAtIso: new Date().toISOString(), updatedByUid: req.user.uid });

        await writeAdminAuditLog({
            adminUid: req.user.uid,
            adminEmail: req.user.email,
            action: "CMS_MEDICINE_TOGGLE",
            collection: "cms/medicines",
            recordId: id,
            summary: `${nextActive ? "Activated" : "Deactivated"} medicine "${existing.name || id}"`
        });

        return res.json({ id, active: nextActive });
    } catch (err) {
        console.error("[VITALDESK][CMS] PATCH /cms/medicines/:id/toggle error:", err.message);
        return res.status(500).json({ error: "Failed to toggle medicine status." });
    }
});

router.delete("/cms/medicines/:id", async (req, res) => {
    try {
        await ensureCmsInitialized();
        const id = String(req.params.id || "").trim();
        if (!id || !/^[a-zA-Z0-9_-]+$/.test(id)) return res.status(400).json({ error: "Invalid medicine ID." });
        const ref = getDatabase().ref(`cms/medicines/${id}`);
        const snap = await ref.once("value");
        if (!snap.exists()) return res.status(404).json({ error: "Medicine not found." });

        const existing = snap.val() || {};
        await ref.remove();

        await writeAdminAuditLog({
            adminUid: req.user.uid,
            adminEmail: req.user.email,
            action: "CMS_MEDICINE_DELETE",
            collection: "cms/medicines",
            recordId: id,
            summary: `Deleted medicine "${existing.name || id}"`
        });

        return res.json({ deleted: true, id });
    } catch (err) {
        console.error("[VITALDESK][CMS] DELETE /cms/medicines/:id error:", err.message);
        return res.status(500).json({ error: "Failed to delete medicine." });
    }
});

function validateServicePayload(body, existing = {}) {
    const name = sanitizeAdminText(body.name, 100);
    const category = sanitizeAdminText(body.category, 60) || "Hospital Service";
    const description = sanitizeAdminText(body.description, 500);
    const imageUrl = sanitizeImageUrl(body.imageUrl, existing.imageUrl || DEFAULT_SERVICE_IMAGE);
    const rawLink = sanitizeAdminText(body.actionLink, 120) || "book1.html";
    const actionLink = /^[a-zA-Z0-9._\-\/%?=& ]+$/.test(rawLink) ? rawLink : "book1.html";
    const actionLabel = sanitizeAdminText(body.actionLabel, 40) || "Explore";
    const feeLabel = sanitizeAdminText(body.feeLabel, 40) || "";
    const active = body.active !== undefined ? Boolean(body.active) : (existing.active !== undefined ? Boolean(existing.active) : true);

    if (name.length < 2) return { error: "Service name must be at least 2 characters." };
    if (description.length < 4) return { error: "Service description must be at least 4 characters." };

    return {
        data: { name, category, description, imageUrl, actionLink, actionLabel, feeLabel, active }
    };
}

router.post("/cms/services", async (req, res) => {
    try {
        await ensureCmsInitialized();
        const parsed = validateServicePayload(req.body || {});
        if (parsed.error) return res.status(400).json({ error: parsed.error });

        const id = normalizeSlugKey(parsed.data.name, "srv");
        const nowIso = new Date().toISOString();
        const record = { id, ...parsed.data, createdAtIso: nowIso, updatedAtIso: nowIso, updatedByUid: req.user.uid };

        const rtdb = getDatabase();
        await Promise.all([
            rtdb.ref(`cms/services/${id}`).set(record),
            rtdb.ref("cms/_seeded/services").set(true)
        ]);

        await writeAdminAuditLog({
            adminUid: req.user.uid,
            adminEmail: req.user.email,
            action: "CMS_SERVICE_CREATE",
            collection: "cms/services",
            recordId: id,
            summary: `Added hospital service "${record.name}"`
        });

        return res.status(201).json({ service: record });
    } catch (err) {
        console.error("[VITALDESK][CMS] POST /cms/services error:", err.message);
        return res.status(500).json({ error: "Failed to create service." });
    }
});

router.put("/cms/services/:id", async (req, res) => {
    try {
        await ensureCmsInitialized();
        const id = String(req.params.id || "").trim();
        if (!id || !/^[a-zA-Z0-9_-]+$/.test(id)) return res.status(400).json({ error: "Invalid service ID." });
        const ref = getDatabase().ref(`cms/services/${id}`);
        const snap = await ref.once("value");
        if (!snap.exists()) return res.status(404).json({ error: "Service not found." });

        const existing = snap.val() || {};
        const parsed = validateServicePayload(req.body || {}, existing);
        if (parsed.error) return res.status(400).json({ error: parsed.error });

        const updated = { ...existing, id, ...parsed.data, updatedAtIso: new Date().toISOString(), updatedByUid: req.user.uid };
        await ref.set(updated);

        await writeAdminAuditLog({
            adminUid: req.user.uid,
            adminEmail: req.user.email,
            action: "CMS_SERVICE_UPDATE",
            collection: "cms/services",
            recordId: id,
            summary: `Updated service "${updated.name}"`
        });

        return res.json({ service: updated });
    } catch (err) {
        console.error("[VITALDESK][CMS] PUT /cms/services/:id error:", err.message);
        return res.status(500).json({ error: "Failed to update service." });
    }
});

router.patch("/cms/services/:id/toggle", async (req, res) => {
    try {
        await ensureCmsInitialized();
        const id = String(req.params.id || "").trim();
        if (!id || !/^[a-zA-Z0-9_-]+$/.test(id)) return res.status(400).json({ error: "Invalid service ID." });
        const ref = getDatabase().ref(`cms/services/${id}`);
        const snap = await ref.once("value");
        if (!snap.exists()) return res.status(404).json({ error: "Service not found." });

        const existing = snap.val() || {};
        const nextActive = typeof req.body.active === "boolean" ? req.body.active : existing.active === false;
        await ref.update({ active: nextActive, updatedAtIso: new Date().toISOString(), updatedByUid: req.user.uid });

        await writeAdminAuditLog({
            adminUid: req.user.uid,
            adminEmail: req.user.email,
            action: "CMS_SERVICE_TOGGLE",
            collection: "cms/services",
            recordId: id,
            summary: `${nextActive ? "Activated" : "Deactivated"} service "${existing.name || id}"`
        });

        return res.json({ id, active: nextActive });
    } catch (err) {
        console.error("[VITALDESK][CMS] PATCH /cms/services/:id/toggle error:", err.message);
        return res.status(500).json({ error: "Failed to toggle service status." });
    }
});

router.delete("/cms/services/:id", async (req, res) => {
    try {
        await ensureCmsInitialized();
        const id = String(req.params.id || "").trim();
        if (!id || !/^[a-zA-Z0-9_-]+$/.test(id)) return res.status(400).json({ error: "Invalid service ID." });
        const ref = getDatabase().ref(`cms/services/${id}`);
        const snap = await ref.once("value");
        if (!snap.exists()) return res.status(404).json({ error: "Service not found." });

        const existing = snap.val() || {};
        await ref.remove();

        await writeAdminAuditLog({
            adminUid: req.user.uid,
            adminEmail: req.user.email,
            action: "CMS_SERVICE_DELETE",
            collection: "cms/services",
            recordId: id,
            summary: `Deleted service "${existing.name || id}"`
        });

        return res.json({ deleted: true, id });
    } catch (err) {
        console.error("[VITALDESK][CMS] DELETE /cms/services/:id error:", err.message);
        return res.status(500).json({ error: "Failed to delete service." });
    }
});

router.put("/cms/site-content", async (req, res) => {
    try {
        await ensureCmsInitialized();
        const body = req.body || {};
        const current = (await readCmsSnapshot({ includeInactive: true })).siteContent;

        const hero = body.heroBanner || {};
        const about = body.about || {};
        const contact = body.contact || {};

        const updated = {
            heroBanner: {
                title: sanitizeAdminText(hero.title, 80) || current.heroBanner.title,
                subtitle: sanitizeAdminText(hero.subtitle, 240) || current.heroBanner.subtitle,
                announcementBanner: sanitizeAdminText(hero.announcementBanner, 320),
                announcementActive: hero.announcementActive !== undefined ? Boolean(hero.announcementActive) : current.heroBanner.announcementActive,
                ctaPrimaryText: sanitizeAdminText(hero.ctaPrimaryText, 40) || current.heroBanner.ctaPrimaryText,
                ctaSecondaryText: sanitizeAdminText(hero.ctaSecondaryText, 40) || current.heroBanner.ctaSecondaryText
            },
            about: {
                heading: sanitizeAdminText(about.heading, 120) || current.about.heading,
                description: sanitizeAdminText(about.description, 1000) || current.about.description,
                mission: sanitizeAdminText(about.mission, 400),
                active: about.active !== undefined ? Boolean(about.active) : current.about.active
            },
            contact: {
                hospitalName: sanitizeAdminText(contact.hospitalName, 100) || current.contact.hospitalName,
                address: sanitizeAdminText(contact.address, 240) || current.contact.address,
                phone: sanitizeAdminText(contact.phone, 40) || current.contact.phone,
                email: sanitizeAdminText(contact.email, 120) || current.contact.email,
                workingHours: sanitizeAdminText(contact.workingHours, 200) || current.contact.workingHours,
                emergencyPhone: sanitizeAdminText(contact.emergencyPhone, 30) || current.contact.emergencyPhone,
                active: contact.active !== undefined ? Boolean(contact.active) : current.contact.active
            },
            updatedAtIso: new Date().toISOString(),
            updatedByUid: req.user.uid
        };

        const rtdb = getDatabase();
        await Promise.all([
            rtdb.ref("cms/site_content").set(updated),
            rtdb.ref("cms/_seeded/site_content").set(true)
        ]);

        await writeAdminAuditLog({
            adminUid: req.user.uid,
            adminEmail: req.user.email,
            action: "CMS_SITE_CONTENT_UPDATE",
            collection: "cms/site_content",
            recordId: "site_content",
            summary: "Updated homepage banner, about section, contact info, and working hours"
        });

        return res.json({ siteContent: updated });
    } catch (err) {
        console.error("[VITALDESK][CMS] PUT /cms/site-content error:", err.message);
        return res.status(500).json({ error: "Failed to save website content." });
    }
});

router.post("/cms/items/:section", async (req, res) => {
    try {
        await ensureCmsInitialized();
        const section = String(req.params.section || "").trim();
        if (!CMS_CONTENT_SECTIONS.has(section)) {
            return res.status(400).json({ error: "Invalid CMS content section." });
        }

        const title = sanitizeAdminText(req.body && req.body.title, 140);
        const subtitle = sanitizeAdminText(req.body && req.body.subtitle, 100);
        const bodyText = sanitizeAdminText(req.body && req.body.body, 800);
        const imageUrl = sanitizeImageUrl(req.body && req.body.imageUrl, "");
        const published = req.body && req.body.published !== undefined ? Boolean(req.body.published) : true;
        const sortOrder = Number(req.body && req.body.sortOrder) || 10;

        if (title.length < 2) return res.status(400).json({ error: "Title must be at least 2 characters." });

        const id = normalizeSlugKey(title, section.slice(0, 3));
        const nowIso = new Date().toISOString();
        const record = { id, section, title, subtitle, body: bodyText, imageUrl, published, sortOrder, createdAtIso: nowIso, updatedAtIso: nowIso, updatedByUid: req.user.uid };

        const rtdb = getDatabase();
        await Promise.all([
            rtdb.ref(`cms/content_items/${section}/${id}`).set(record),
            rtdb.ref("cms/_seeded/content_items").set(true)
        ]);

        await writeAdminAuditLog({
            adminUid: req.user.uid,
            adminEmail: req.user.email,
            action: "CMS_ITEM_CREATE",
            collection: `cms/${section}`,
            recordId: id,
            summary: `Added ${section} item "${title}"`
        });

        return res.status(201).json({ item: record });
    } catch (err) {
        console.error("[VITALDESK][CMS] POST /cms/items/:section error:", err.message);
        return res.status(500).json({ error: "Failed to create content item." });
    }
});

router.put("/cms/items/:section/:id", async (req, res) => {
    try {
        await ensureCmsInitialized();
        const section = String(req.params.section || "").trim();
        const id = String(req.params.id || "").trim();
        if (!CMS_CONTENT_SECTIONS.has(section) || !id || !/^[a-zA-Z0-9_-]+$/.test(id)) {
            return res.status(400).json({ error: "Invalid section or item ID." });
        }

        const ref = getDatabase().ref(`cms/content_items/${section}/${id}`);
        const snap = await ref.once("value");
        if (!snap.exists()) return res.status(404).json({ error: "Content item not found." });

        const existing = snap.val() || {};
        const title = sanitizeAdminText(req.body && req.body.title, 140);
        if (title.length < 2) return res.status(400).json({ error: "Title must be at least 2 characters." });

        const updated = {
            ...existing,
            id,
            section,
            title,
            subtitle: sanitizeAdminText(req.body && req.body.subtitle, 100),
            body: sanitizeAdminText(req.body && req.body.body, 800),
            imageUrl: sanitizeImageUrl(req.body && req.body.imageUrl, existing.imageUrl || ""),
            published: req.body && req.body.published !== undefined ? Boolean(req.body.published) : existing.published !== false,
            sortOrder: Number(req.body && req.body.sortOrder) || existing.sortOrder || 10,
            updatedAtIso: new Date().toISOString(),
            updatedByUid: req.user.uid
        };

        await ref.set(updated);
        await writeAdminAuditLog({
            adminUid: req.user.uid,
            adminEmail: req.user.email,
            action: "CMS_ITEM_UPDATE",
            collection: `cms/${section}`,
            recordId: id,
            summary: `Updated ${section} item "${title}"`
        });

        return res.json({ item: updated });
    } catch (err) {
        console.error("[VITALDESK][CMS] PUT /cms/items/:section/:id error:", err.message);
        return res.status(500).json({ error: "Failed to update content item." });
    }
});

router.patch("/cms/items/:section/:id/toggle", async (req, res) => {
    try {
        await ensureCmsInitialized();
        const section = String(req.params.section || "").trim();
        const id = String(req.params.id || "").trim();
        if (!CMS_CONTENT_SECTIONS.has(section) || !id || !/^[a-zA-Z0-9_-]+$/.test(id)) {
            return res.status(400).json({ error: "Invalid section or item ID." });
        }

        const ref = getDatabase().ref(`cms/content_items/${section}/${id}`);
        const snap = await ref.once("value");
        if (!snap.exists()) return res.status(404).json({ error: "Content item not found." });

        const existing = snap.val() || {};
        const nextPublished = typeof req.body.published === "boolean" ? req.body.published : existing.published === false;
        await ref.update({ published: nextPublished, updatedAtIso: new Date().toISOString(), updatedByUid: req.user.uid });

        await writeAdminAuditLog({
            adminUid: req.user.uid,
            adminEmail: req.user.email,
            action: "CMS_ITEM_TOGGLE",
            collection: `cms/${section}`,
            recordId: id,
            summary: `${nextPublished ? "Published" : "Unpublished"} ${section} item "${existing.title || id}"`
        });

        return res.json({ id, published: nextPublished });
    } catch (err) {
        console.error("[VITALDESK][CMS] PATCH /cms/items/:section/:id/toggle error:", err.message);
        return res.status(500).json({ error: "Failed to toggle publish state." });
    }
});

router.delete("/cms/items/:section/:id", async (req, res) => {
    try {
        await ensureCmsInitialized();
        const section = String(req.params.section || "").trim();
        const id = String(req.params.id || "").trim();
        if (!CMS_CONTENT_SECTIONS.has(section) || !id || !/^[a-zA-Z0-9_-]+$/.test(id)) {
            return res.status(400).json({ error: "Invalid section or item ID." });
        }

        const ref = getDatabase().ref(`cms/content_items/${section}/${id}`);
        const snap = await ref.once("value");
        if (!snap.exists()) return res.status(404).json({ error: "Content item not found." });

        const existing = snap.val() || {};
        await ref.remove();

        await writeAdminAuditLog({
            adminUid: req.user.uid,
            adminEmail: req.user.email,
            action: "CMS_ITEM_DELETE",
            collection: `cms/${section}`,
            recordId: id,
            summary: `Deleted ${section} item "${existing.title || id}"`
        });

        return res.json({ deleted: true, id });
    } catch (err) {
        console.error("[VITALDESK][CMS] DELETE /cms/items/:section/:id error:", err.message);
        return res.status(500).json({ error: "Failed to delete content item." });
    }
});

module.exports = router;
