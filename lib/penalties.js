// League penalties (e.g. the captain-minimum rule), kept in Blobs under
// "penalties" in the sffc-captains store. Each entry:
//   { id, phase, club, points, reason, fromEvent, appliedAt }
// A penalty comes off the points table from gameweek `fromEvent` onwards.
const { openStore } = require("./blobStore");

const KEY = "penalties";

async function loadPenalties() {
  const list = await openStore("sffc-captains").get(KEY, { type: "json" });
  return Array.isArray(list) ? list : [];
}

async function savePenalties(list) {
  await openStore("sffc-captains").setJSON(KEY, list);
}

// { club: pointsToDeduct } for a phase, for a table that includes gameweeks up to maxEvent.
function penaltyMap(penalties, phase, maxEvent) {
  const map = {};
  for (const p of penalties) {
    if (p.phase !== phase) continue;
    if (maxEvent == null || maxEvent < p.fromEvent) continue;
    map[p.club] = (map[p.club] || 0) + p.points;
  }
  return map;
}

module.exports = { loadPenalties, savePenalties, penaltyMap };
