const { getDatabase, getAuth } = require("../firebaseAdmin");

function cleanText(value, maxLen) {
    if (typeof value !== "string") return "";
    return value
        .replace(/[\u0000-\u001F\u007F]/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, maxLen);
}

/**
 * Records an in-app notification in Firebase RTDB under notifications/{uid},
 * and optionally dispatches an email/webhook notification if external credentials are configured.
 */
async function sendNotification({
    targetUid,
    targetEmail,
    title,
    message,
    category = "general",
    relatedId = null
}) {
    const cleanTitle = cleanText(title, 120) || "VITALDESK Update";
    const cleanMsg = cleanText(message, 500);
    if (!cleanMsg) return { stored: false, externalSent: false };

    const createdAtIso = new Date().toISOString();
    let stored = false;

    if (targetUid) {
        try {
            await getDatabase().ref(`notifications/${targetUid}`).push({
                title: cleanTitle,
                message: cleanMsg,
                category: cleanText(category, 40) || "general",
                relatedId: relatedId ? cleanText(String(relatedId), 80) : null,
                read: false,
                createdAt: new Date().toLocaleString(),
                createdAtIso
            });
            stored = true;
        } catch (err) {
            console.error("[VITALDESK] In-app notification store error:", err.message);
        }
    }

    // Optional external delivery via Resend HTTP API or generic webhook when configured
    let externalSent = false;
    let resolvedEmail = cleanText(targetEmail, 254);

    if (!resolvedEmail && targetUid) {
        try {
            const u = await getAuth().getUser(targetUid);
            resolvedEmail = u.email || "";
        } catch (_) {
            resolvedEmail = "";
        }
    }

    const resendKey = (process.env.RESEND_API_KEY || "").trim();
    const fromEmail = (process.env.NOTIFICATION_FROM_EMAIL || "").trim();
    if (resendKey && fromEmail && resolvedEmail) {
        try {
            const resp = await fetch("https://api.resend.com/emails", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "Authorization": "Bearer " + resendKey
                },
                body: JSON.stringify({
                    from: fromEmail,
                    to: [resolvedEmail],
                    subject: cleanTitle,
                    text: cleanMsg
                })
            });
            externalSent = resp.ok;
        } catch (err) {
            console.error("[VITALDESK] Resend email error:", err.message);
        }
    }

    const webhookUrl = (process.env.NOTIFICATION_WEBHOOK_URL || "").trim();
    if (webhookUrl) {
        try {
            const resp = await fetch(webhookUrl, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    targetUid: targetUid || null,
                    targetEmail: resolvedEmail || null,
                    title: cleanTitle,
                    message: cleanMsg,
                    category,
                    relatedId,
                    createdAtIso
                })
            });
            externalSent = externalSent || resp.ok;
        } catch (err) {
            console.error("[VITALDESK] Notification webhook error:", err.message);
        }
    }

    return { stored, externalSent };
}

module.exports = { sendNotification };
