/**
 * Secure one-time CLI utility to assign Super Admin privileges to an existing Firebase Auth user by UID or Email.
 * Usage:
 *   node scripts/set-admin.js <FIREBASE_USER_UID>
 *   node scripts/set-admin.js <USER_EMAIL>
 */
require("dotenv").config();

const {
    FieldValue,
    isFirebaseAdminReady,
    getInitError,
    getAuth,
    getFirestore,
    syncUserDocument
} = require("../backend/firebaseAdmin");

async function main() {
    const identifier = (process.argv[2] || "").trim();
    if (!identifier) {
        console.error("Usage: node scripts/set-admin.js <FIREBASE_USER_UID | USER_EMAIL>");
        process.exit(1);
    }

    if (!isFirebaseAdminReady()) {
        console.error("Error:", getInitError());
        process.exit(1);
    }

    const auth = getAuth();
    const userRecord = identifier.includes("@")
        ? await auth.getUserByEmail(identifier.toLowerCase())
        : await auth.getUser(identifier);

    await syncUserDocument(userRecord, "admin", true);

    await getFirestore()
        .collection("system_config")
        .doc("bootstrap")
        .set(
            {
                completed: true,
                superAdminUid: userRecord.uid,
                completedAt: FieldValue.serverTimestamp()
            },
            { merge: true }
        );

    console.log(
        `Success: ${userRecord.email || "(no email)"} (UID: ${userRecord.uid}) is now the Super Admin.`
    );
    console.log("One-time bootstrap has been locked in Firestore (system_config/bootstrap).");
    process.exit(0);
}

main().catch((err) => {
    console.error("Failed to assign Super Admin role:", err.message);
    process.exit(1);
});
