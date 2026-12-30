// Background function (NOT scheduled, so it can be started on demand): works out the Team of the Week winner
// of every finished gameweek that isn't saved yet. Started by /api/winners when weeks are missing.
// (A scheduled function can only be started by Netlify's scheduler, hence this separate copy.)
const { ensureTotw } = require("../../lib/totwWinners");

exports.handler = async () => {
  try {
    const r = await ensureTotw();
    console.log("totw-winners-now-background", JSON.stringify(r));
    return { statusCode: 200, body: JSON.stringify(r) };
  } catch (err) {
    console.error("totw-winners-now-background failed:", err.message);
    return { statusCode: 200, body: JSON.stringify({ error: err.message }) };
  }
};

exports.handler = require("../../lib/blobStore").wrapHandler(exports.handler);
