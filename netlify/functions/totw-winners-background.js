// Netlify Scheduled Background Function (hourly) - also started by /api/winners when weeks are missing.
// Works out the Team of the Week winner for every finished gameweek that isn't saved yet.
const { ensureTotw } = require("../../lib/totwWinners");

exports.handler = async () => {
  try {
    const r = await ensureTotw();
    console.log("totw-winners-background", JSON.stringify(r));
    return { statusCode: 200, body: JSON.stringify(r) };
  } catch (err) {
    console.error("totw-winners-background failed:", err.message);
    return { statusCode: 200, body: JSON.stringify({ error: err.message }) };
  }
};

exports.handler = require("../../lib/blobStore").wrapHandler(exports.handler);
