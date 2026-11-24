// GET /api/manager-chips?phase=1
// Which FPL chips each manager played during the phase, e.g.
//   { phase: 1, byEntry: { "12345": [ { chip: "bboost", event: 7 } ] } }
// Chip names: wildcard, freehit, bboost, 3xc. One FPL history call per manager
// (120 in total), so the answer is cached for 20 minutes.
const teamsConfig = require("../../lib/teamsConfig");
const fplClient = require("../../lib/fplClient");
const { getPhaseRange } = require("../../lib/phase");
const { openStore } = require("../../lib/blobStore");

const FRESH_MS = 20 * 60 * 1000;
const CHIPS = new Set(["wildcard", "freehit", "bboost", "3xc"]);

const json = (statusCode, obj) => ({
  statusCode,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(obj),
});

async function compute(phase) {
  const [start, end] = getPhaseRange(phase);
  const leagues = await Promise.all(teamsConfig.map((t) => fplClient.getLeagueStandings(t.leagueId)));
  const entries = leagues.flatMap((l) => l.standings.results.map((m) => m.entry));

  const byEntry = {};
  let failed = 0;
  const BATCH = 20; // gentle on FPL's API
  for (let i = 0; i < entries.length; i += BATCH) {
    await Promise.all(
      entries.slice(i, i + BATCH).map(async (entry) => {
        try {
          const hist = await fplClient.getEntryHistory(entry);
          const used = (hist.chips || [])
            .filter((c) => CHIPS.has(c.name) && c.event >= start && c.event <= end)
            .map((c) => ({ chip: c.name, event: c.event }))
            .sort((a, b) => a.event - b.event);
          if (used.length) byEntry[entry] = used;
        } catch (_) {
          failed += 1;
        }
      })
    );
  }
  return { phase, byEntry, partial: failed > 0, computedAt: Date.now() };
}

exports.handler = async (evt) => {
  const p = (evt && evt.queryStringParameters) || {};
  const phase = p.phase === "2" ? 2 : 1;
  const key = `managerchips-phase-${phase}`;
  let store = null;
  let cached = null;
  try {
    store = openStore("sffc-cache");
    cached = await store.get(key, { type: "json" });
  } catch (_) {}

  if (cached && Date.now() - cached.computedAt < FRESH_MS) return json(200, cached);

  try {
    const fresh = await compute(phase);
    if (store && !fresh.partial) {
      try {
        await store.setJSON(key, fresh);
      } catch (_) {}
    }
    return json(200, fresh);
  } catch (err) {
    if (cached) return json(200, { ...cached, stale: true });
    return json(503, { error: "Chip data isn't available right now." });
  }
};

exports.handler = require("../../lib/blobStore").wrapHandler(exports.handler);
