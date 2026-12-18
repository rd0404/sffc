// Admin preview / manual run:  /api/captain-reminder?adminPasskey=...
//   (nothing else)        -> PREVIEW: who would be emailed right now. Sends nothing.
//   &send=1               -> actually sends (same as the hourly job).
//   &stage=first|final    -> pretend we're in that window (for testing).
//   &only=Ipswich%20Town  -> only that one club. Test sends don't count as "already sent".
const teamsConfig = require("../../lib/teamsConfig");
const { runReminders } = require("../../lib/captainReminder");

exports.handler = async (evt) => {
  const p = (evt && evt.queryStringParameters) || {};
  const json = (statusCode, obj) => ({
    statusCode,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(obj, null, 2),
  });
  if (p.adminPasskey !== (process.env.ADMIN_PASSKEY || "sffcadmins")) {
    return json(401, { error: "Incorrect admin passkey" });
  }
  if (p.stage && !["first", "final"].includes(p.stage)) return json(400, { error: "stage must be first or final" });
  if (p.only && !teamsConfig.some((t) => t.club === p.only)) return json(400, { error: "Unknown club" });
  try {
    const result = await runReminders({
      dryRun: p.send !== "1",
      stage: p.stage || undefined,
      only: p.only || undefined,
      track: !p.only && !p.stage,
    });
    return json(200, result);
  } catch (err) {
    return json(500, { error: err.message });
  }
};

exports.handler = require("../../lib/blobStore").wrapHandler(exports.handler);
