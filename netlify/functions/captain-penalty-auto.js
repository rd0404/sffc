// Hourly. Adds each new weekly captain-minimum penalty by itself, as soon as that gameweek's
// deadline has passed, using the options the admin last applied with (e.g. extend=Coventry City:17).
//   - Phase 1 does nothing until the admin has run the apply link once (that saves the options).
//   - A week that is already saved is never touched.
// Emails ADMIN_EMAIL (if set) whenever it saves a new week.
const { core } = require("./captain-penalty");
const { loadPenaltyConfig } = require("../../lib/penalties");
const { sendEmail } = require("../../lib/emailClient");

exports.handler = async () => {
  const results = [];
  let cfgAll;
  try {
    cfgAll = await loadPenaltyConfig();
  } catch (e) {
    console.error("captain-penalty-auto: can't read saved options", e.message);
    return { statusCode: 200, body: JSON.stringify({ error: e.message }) };
  }
  for (const phase of [1, 2]) {
    const cfg = cfgAll[phase];
    if (phase === 1 && !cfg) {
      results.push({ phase, skipped: "no saved options yet - run the apply link once" });
      continue;
    }
    const q = { adminPasskey: process.env.ADMIN_PASSKEY || "sffcadmins", phase: String(phase), apply: "1", auto: "1" };
    for (const [k, v] of Object.entries(cfg || {})) if (v !== "" && v != null) q[k] = String(v);
    try {
      const r = await core({ queryStringParameters: q });
      const body = JSON.parse(r.body);
      results.push({ phase, status: r.statusCode, mode: body.mode, savedWeeks: body.savedWeeks || [] });
      if (r.statusCode === 200 && body.savedWeeks && body.savedWeeks.length && process.env.ADMIN_EMAIL) {
        const rows = (body.weeks || [])
          .map((w) => `<p><b>GW${w.gw}</b>: ${w.list.length ? w.list.join("; ") : "no club penalised"}</p>`)
          .join("");
        await sendEmail({
          to: process.env.ADMIN_EMAIL,
          subject: `SFFC: captain penalties applied for GW${body.savedWeeks.join(", GW")}`,
          html: `<p>The weekly captain-minimum penalty was applied automatically (Phase ${phase}).</p>${rows}<p>To undo one week: /api/captain-penalty?adminPasskey=...&amp;remove=1&amp;week=N</p>`,
        });
      }
    } catch (e) {
      console.error(`captain-penalty-auto: phase ${phase} failed`, e.message);
      results.push({ phase, error: e.message });
    }
  }
  console.log("captain-penalty-auto", JSON.stringify(results));
  return { statusCode: 200, body: JSON.stringify(results) };
};

exports.handler = require("../../lib/blobStore").wrapHandler(exports.handler);
