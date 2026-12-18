// Scheduled hourly (see netlify.toml). Emails clubs that still have no captain
// pick when the next deadline is within 24h (first reminder) or 3h (final).
const { runReminders } = require("../../lib/captainReminder");

exports.handler = async () => {
  try {
    const result = await runReminders();
    console.log("captain-reminder:", JSON.stringify(result));
    return { statusCode: 200, body: JSON.stringify(result) };
  } catch (err) {
    console.error("captain-reminder failed:", err.message);
    return { statusCode: 500, body: err.message };
  }
};

exports.handler = require("../../lib/blobStore").wrapHandler(exports.handler);
