const fs = require("fs");
const path = require("path");
if (!process.env.VERCEL && fs.existsSync(path.join(__dirname, ".env"))) {
    require("dotenv").config();
}

const { exec } = require("child_process");
const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const { rateLimit } = require("express-rate-limit");

const authRoutes = require("./backend/routes/authRoutes");
const adminRoutes = require("./backend/routes/adminRoutes");
const doctorRoutes = require("./backend/routes/doctorRoutes");
const patientRoutes = require("./backend/routes/patientRoutes");
const publicRoutes = require("./backend/routes/publicRoutes");
const aiRoutes = require("./backend/routes/aiRoutes");
const webhookRoutes = require("./backend/routes/webhookRoutes");

const PORT = Number(process.env.PORT) || 3000;
const ROOT_DIR = __dirname;

const app = express();
app.set("trust proxy", 1);

// Security headers configured to preserve CDN scripts, inline handlers, Razorpay checkout popups, and Jitsi embeds
app.use(
    helmet({
        contentSecurityPolicy: false,
        crossOriginEmbedderPolicy: false,
        crossOriginOpenerPolicy: false
    })
);

app.use(
    cors({
        origin: process.env.CORS_ORIGIN || true,
        methods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
        allowedHeaders: ["Content-Type", "Authorization"]
    })
);

// Mount Razorpay webhook BEFORE express.json() so raw request Buffer is preserved for HMAC-SHA256 verification
app.use(
    "/api/webhooks",
    express.raw({ type: "application/json", limit: "256kb" }),
    webhookRoutes
);

// Allow larger payloads strictly for base64 prescription uploads and CMS image management; keep 64kb elsewhere
app.use("/api/patient/prescriptions", express.json({ limit: "8mb" }));
app.use("/api/admin/cms", express.json({ limit: "6mb" }));
app.use(express.json({ limit: "64kb" }));

const apiLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 120,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Too many API requests, please slow down." }
});

app.use("/api", apiLimiter);
app.use("/api/auth", authRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/doctor", doctorRoutes);
app.use("/api/patient", patientRoutes);
app.use("/api/public", publicRoutes);
app.use("/api/ai", aiRoutes);

app.use("/api", (req, res) => {
    res.status(404).json({ error: "API endpoint not found." });
});

// Prevent exposing server source, credentials, rules, backups, or config files over HTTP
const BLOCKED_PREFIXES = ["/backend", "/scripts", "/node_modules", "/backups"];
const BLOCKED_EXACT = new Set([
    "/server.js",
    "/package.json",
    "/package-lock.json",
    "/start.bat",
    "/firestore.rules",
    "/database.rules.json",
    "/storage.rules",
    "/firebase.json",
    "/.firebaserc",
    "/.gitignore",
    "/.env",
    "/.env.example",
    "/serviceaccountkey.json",
    "/hospital_digital_portal_veltadex_presentation.pptx"
]);

app.use((req, res, next) => {
    let decodedPath = "/";
    try {
        decodedPath = decodeURIComponent(req.path || "/").toLowerCase();
    } catch (_) {
        return res.status(400).send("400 Bad Request");
    }

    if (
        BLOCKED_EXACT.has(decodedPath) ||
        decodedPath.startsWith("/.env") ||
        decodedPath.endsWith(".pptx") ||
        decodedPath.endsWith(".log") ||
        decodedPath.includes("firebase-adminsdk") ||
        BLOCKED_PREFIXES.some((prefix) => decodedPath === prefix || decodedPath.startsWith(prefix + "/"))
    ) {
        return res.status(403).send("403 Forbidden");
    }
    return next();
});

app.get("/", (req, res) => {
    res.sendFile(path.join(ROOT_DIR, "index.html"));
});

app.get("/favicon.ico", (req, res) => {
    res.status(204).end();
});

app.use(
    express.static(ROOT_DIR, {
        index: "index.html",
        dotfiles: "deny"
    })
);

app.use((req, res) => {
    res.status(404).send("404 Not Found: " + path.basename(req.path || ""));
});

function openBrowser(url) {
    if (process.env.NO_OPEN === "1" || process.env.VERCEL) return;
    if (process.platform === "win32") {
        exec(`start "" "${url}"`);
    } else if (process.platform === "darwin") {
        exec(`open "${url}"`);
    } else {
        exec(`xdg-open "${url}"`);
    }
}

if (!process.env.VERCEL && require.main === module) {
    app.listen(PORT, () => {
        const url = `http://localhost:${PORT}/`;
        console.log(`VITALDESK server running at ${url}`);
        console.log("Press Ctrl+C to stop.");
        openBrowser(url);
    });
}

module.exports = app;
