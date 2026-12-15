let app;
try {
  app = require("../server.js");
} catch (e) {
  app = (req, res) => res.status(500).send("BOOT ERROR: " + e.stack);
}
module.exports = app;