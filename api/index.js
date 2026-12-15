let app;
let startupError = null;

try {
    app = require("../server");
} catch (err) {
    startupError = err;
    console.error("[VITALDESK][Vercel] Fatal Express startup error:", err && err.stack ? err.stack : err);
}

module.exports = (req, res) => {
    if (startupError || !app) {
        res.statusCode = 500;
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({
            error: "Serverless application failed to initialize.",
            message: startupError && startupError.message ? startupError.message : "Unknown initialization error"
        }));
        return;
    }
    return app(req, res);
};
