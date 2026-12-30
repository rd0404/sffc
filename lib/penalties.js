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

// Which weekly captain-minimum checks have been saved, per phase: { "1": [16, 17] }.
// Kept separately so a week with no penalised club still counts as done.
async function loadAppliedWeeks() {
  const m = await openStore("sffc-captains").get("penalty-weeks", { type: "json" });
  return m && typeof m === "object" && !Array.isArray(m) ? m : {};
}

async function saveAppliedWeeks(map) {
  await openStore("sffc-captains").setJSON("penalty-weeks", map);
}

// The options the admin last applied with (extend/waive/first/...), per phase, so the hourly
// auto-apply job repeats exactly what the admin chose: { "1": { first, required, step, cap, extend, waive } }
async function loadPenaltyConfig() {
  const m = await openStore("sffc-captains").get("penalty-config", { type: "json" });
  return m && typeof m === "object" && !Array.isArray(m) ? m : {};
}

async function savePenaltyConfig(phase, cfg) {
  const all = await loadPenaltyConfig();
  all[phase] = cfg;
  await openStore("sffc-captains").setJSON("penalty-config", all);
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

module.exports = { loadPenalties, savePenalties, penaltyMap, loadAppliedWeeks, saveAppliedWeeks, loadPenaltyConfig, savePenaltyConfig };
