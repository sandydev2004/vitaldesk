const express = require("express");
const { rateLimit } = require("express-rate-limit");
const { GoogleGenAI } = require("@google/genai");
const { verifyFirebaseToken } = require("../middleware/auth");

const router = express.Router();

const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";
const DEFAULT_OPENAI_MODEL = "gpt-4o-mini";
const SYSTEM_INSTRUCTION =
    "You are a helpful hospital AI assistant for VITALDESK. Keep replies concise, helpful, and empathetic, and do not provide definitive medical diagnoses or replace a licensed doctor.";

const aiChatLimiter = rateLimit({
    windowMs: 5 * 60 * 1000,
    max: 15,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => (req.user && req.user.uid ? `uid:${req.user.uid}` : "anon"),
    message: { error: "AI chat rate limit exceeded. Please wait a few minutes." }
});

function resolveConfiguredApiKey() {
    const raw = (process.env.AI_API_KEY || process.env.GEMINI_API_KEY || "").trim();
    if (!raw) return "";
    // Strip accidental surrounding quotes from .env edits
    return raw.replace(/^['"]|['"]$/g, "").trim();
}

function normalizeGeminiModel(rawModel) {
    const cleaned = String(rawModel || "").trim().replace(/^models\//i, "");
    if (!cleaned) return DEFAULT_GEMINI_MODEL;
    if (/^\d+(\.\d+)?-(flash|pro)/i.test(cleaned)) {
        return "gemini-" + cleaned;
    }
    return cleaned;
}

function isModelNotFoundError(err) {
    const status = Number(err && err.status);
    const msg = String((err && err.message) || "").toLowerCase();
    return status === 404 || msg.includes("is not found") || msg.includes("no longer available");
}

function extractGeminiReplyText(response) {
    if (response && typeof response.text === "string" && response.text.trim()) {
        return response.text.trim();
    }
    const candidates = response && response.candidates;
    if (Array.isArray(candidates) && candidates[0] && candidates[0].content && Array.isArray(candidates[0].content.parts)) {
        const joined = candidates[0].content.parts
            .map((part) => (part && typeof part.text === "string" ? part.text : ""))
            .join("")
            .trim();
        if (joined) return joined;
    }
    return "";
}

async function generateWithGemini(apiKey, requestedModel, message, signal) {
    const ai = new GoogleGenAI({ apiKey });
    const primaryModel = normalizeGeminiModel(requestedModel);

    const callModel = async (modelName) => {
        const response = await ai.models.generateContent({
            model: modelName,
            contents: message,
            config: {
                systemInstruction: SYSTEM_INSTRUCTION,
                abortSignal: signal,
                temperature: 0.4,
                maxOutputTokens: 512
            }
        });
        return { modelUsed: modelName, reply: extractGeminiReplyText(response) };
    };

    try {
        return await callModel(primaryModel);
    } catch (err) {
        if (primaryModel !== DEFAULT_GEMINI_MODEL && isModelNotFoundError(err)) {
            console.warn(`[VITALDESK][AI] Configured model "${primaryModel}" unavailable; falling back to "${DEFAULT_GEMINI_MODEL}".`);
            return await callModel(DEFAULT_GEMINI_MODEL);
        }
        throw err;
    }
}

/**
 * POST /api/ai/chat
 * Authenticated, rate-limited, server-side AI proxy (keeps API keys strictly out of frontend).
 */
router.post("/chat", verifyFirebaseToken, aiChatLimiter, async (req, res) => {
    const rawMessage = req.body && req.body.message;
    if (typeof rawMessage !== "string") {
        return res.status(400).json({ error: "Message must be a text string." });
    }

    const message = rawMessage.replace(/[\u0000-\u001F\u007F]/g, " ").trim();
    if (!message || message.length > 1000) {
        return res.status(400).json({ error: "Message must be between 1 and 1000 characters." });
    }

    const apiKey = resolveConfiguredApiKey();
    if (!apiKey) {
        return res.status(503).json({
            error: "AI Assistant is not configured on the server. Set AI_API_KEY in .env."
        });
    }

    const explicitProvider = (process.env.AI_PROVIDER || "").trim().toLowerCase();
    const provider = explicitProvider || (apiKey.startsWith("sk-") ? "openai" : "gemini");

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20000);

    try {
        if (provider === "gemini") {
            const { reply, modelUsed } = await generateWithGemini(
                apiKey,
                process.env.AI_MODEL,
                message,
                controller.signal
            );
            return res.json({
                reply: reply || "No response generated.",
                model: modelUsed
            });
        }

        const model = (process.env.AI_MODEL || DEFAULT_OPENAI_MODEL).trim();
        const response = await fetch("https://api.openai.com/v1/chat/completions", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "Authorization": "Bearer " + apiKey
            },
            signal: controller.signal,
            body: JSON.stringify({
                model,
                messages: [
                    { role: "system", content: SYSTEM_INSTRUCTION },
                    { role: "user", content: message }
                ]
            })
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
            return res.status(502).json({ error: "Upstream AI service returned an error." });
        }
        const reply =
            (data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) ||
            "No response generated.";
        return res.json({ reply, model });
    } catch (err) {
        if (err && err.name === "AbortError") {
            return res.status(504).json({ error: "AI request timed out. Please try again." });
        }
        const status = Number(err && err.status);
        const safeErrMsg = String((err && err.message) || "Failed to contact AI service.").slice(0, 160);
        console.error("[VITALDESK][AI] /api/ai/chat error:", { status: status || 502, message: safeErrMsg });

        if (status === 429) {
            return res.status(429).json({ error: "AI quota or rate limit reached. Please try again in a moment." });
        }
        if (status === 400 || status === 401 || status === 403) {
            return res.status(502).json({ error: "Gemini API authentication failed. Please verify AI_API_KEY in .env." });
        }
        return res.status(502).json({ error: "Upstream AI service returned an error: " + safeErrMsg });
    } finally {
        clearTimeout(timeout);
    }
});

module.exports = router;
