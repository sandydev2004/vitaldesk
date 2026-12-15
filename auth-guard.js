/**
 * Shared client-side Firebase Authentication & Custom Claims guard for VITALDESK.
 * Works with Firebase v8 and v9-compat scripts alongside firebase-config.js.
 */
(function (global) {
    function getCompatAuth() {
        if (!global.firebase) {
            throw new Error("Firebase SDK must be loaded before auth-guard.js");
        }
        if (!global.firebase.apps.length) {
            global.firebase.initializeApp(global.VITALDESK_FIREBASE_CONFIG);
        }
        return global.firebase.auth();
    }

    function escapeHtml(value) {
        return String(value ?? "")
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&#39;");
    }

    /**
     * Enforces Firebase sign-in and custom-claim role verification via getIdTokenResult(true).
     */
    function guardPage(options = {}) {
        const auth = getCompatAuth();
        const loginUrl = options.loginUrl || "login.html";

        auth.onAuthStateChanged(async (user) => {
            if (!user) {
                global.location.href = loginUrl;
                return;
            }

            try {
                const tokenResult = await user.getIdTokenResult(true);
                const claims = tokenResult.claims || {};

                if (options.requireSuperAdmin && claims.superAdmin !== true) {
                    if (typeof options.onDenied === "function") {
                        options.onDenied(user, tokenResult);
                    } else {
                        global.location.href = claims.role === "doctor" ? "doctor.html" : "h home page.html";
                    }
                    return;
                }

                if (options.requireRole && claims.role !== options.requireRole) {
                    if (typeof options.onDenied === "function") {
                        options.onDenied(user, tokenResult);
                    } else {
                        global.location.href = claims.superAdmin === true ? "admin.html" : "h home page.html";
                    }
                    return;
                }

                if (typeof options.onAuthenticated === "function") {
                    options.onAuthenticated(user, tokenResult, auth);
                }
            } catch (err) {
                global.location.href = loginUrl;
            }
        });

        return auth;
    }

    async function logoutWithAudit(authInstance, redirectUrl) {
        const auth = authInstance || getCompatAuth();
        try {
            const user = auth.currentUser;
            if (user) {
                const idToken = await user.getIdToken();
                const logId =
                    global.sessionStorage.getItem("vitaldesk_auth_log_id") ||
                    global.localStorage.getItem("vitaldesk_auth_log_id") ||
                    "";
                await fetch("/api/auth/logout-event", {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json",
                        "Authorization": "Bearer " + idToken
                    },
                    body: JSON.stringify({ logId })
                }).catch(() => {});
            }
        } finally {
            global.sessionStorage.removeItem("vitaldesk_auth_log_id");
            global.localStorage.removeItem("vitaldesk_auth_log_id");
            await auth.signOut();
            global.location.href = redirectUrl || "login.html";
        }
    }

    global.VITALDESK_AUTH = Object.freeze({
        getCompatAuth,
        guardPage,
        logoutWithAudit,
        escapeHtml
    });
})(window);
