// GET /api/winners - everything the Winners tab shows:
//   Team of the Week winner for each finished gameweek (+ wins and Rs per club; a tie splits the Rs 420),
//   Phase winners (top 3 per phase, penalties included; "final" once the phase's last GW is in),
//   Champions League qualifiers (top 8 of Phase 1).
const teamsConfig = require("../../lib/teamsConfig");
const fplClient = require("../../lib/fplClient");
const { resultsStore, openStore } = require("../../lib/blobStore");
const { buildTable } = require("../../lib/standingsCalc");
const { getPhaseRange } = require("../../lib/phase");
const { loadPenalties, penaltyMap } = require("../../lib/penalties");
const { readAll, missingEvents, TOTW_PRIZE } = require("../../lib/totwWinners");

const PHASE_PRIZES = [5400, 4200, 3000];
const json = (statusCode, obj) => ({
  statusCode,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(obj),
});

async function loadSnapshots() {
  const store = resultsStore();
  const { blobs } = await store.list({ prefix: "gw-" });
  const pairs = [];
  await Promise.all(
    blobs.map(async (b) => {
      try {
        const d = await store.get(b.key, { type: "json" });
        if (d && d.results && d.event) pairs.push({ event: d.event, results: d.results });
      } catch (_) {}
    })
  );
  return pairs;
}

function phaseTable(pairs, penalties, phase) {
  const [start, end] = getPhaseRange(phase);
  const inPhase = pairs.filter((p) => p.event >= start && p.event <= end);
  if (!inPhase.length) return null;
  const latest = Math.max(...inPhase.map((p) => p.event));
  const table = buildTable(teamsConfig, inPhase.map((p) => p.results), penaltyMap(penalties, phase, latest));
  return { phase, final: latest === end, throughEvent: latest, table };
}

// start the background calculation (at most once every 10 minutes)
async function kickBackground() {
  try {
    const cache = openStore("sffc-cache");
    const last = await cache.get("totw-kick", { type: "json" });
    if (last && Date.now() - last.t < 10 * 60 * 1000) return;
    await cache.setJSON("totw-kick", { t: Date.now() });
    const base = process.env.URL || process.env.DEPLOY_PRIME_URL;
    if (!base) return;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 3000);
    await fetch(`${base}/.netlify/functions/totw-winners-now-background`, { method: "POST", signal: ctl.signal }).catch(() => {});
    clearTimeout(timer);
  } catch (_) {}
}

exports.handler = async () => {
  try {
    const [pairs, penalties, stored, bootstrap] = await Promise.all([
      loadSnapshots(),
      loadPenalties(),
      readAll(),
      fplClient.getBootstrap(),
    ]);

    const missing = await missingEvents(bootstrap, stored);
    if (missing.length) await kickBackground();

    const weeks = Object.values(stored)
      .sort((a, b) => b.event - a.event)
      .map((w) => ({ event: w.event, winners: w.winners, prizeEach: w.prizeEach, shared: w.winners.length > 1 }));
    const tallyMap = {};
    for (const w of weeks) {
      for (const win of w.winners) {
        const t = tallyMap[win.club] || (tallyMap[win.club] = { club: win.club, wins: 0, amount: 0 });
        t.wins += 1;
        t.amount += w.prizeEach;
      }
    }
    const tally = Object.values(tallyMap).sort((a, b) => b.amount - a.amount || b.wins - a.wins || a.club.localeCompare(b.club));

    const phases = [1, 2]
      .map((n) => phaseTable(pairs, penalties, n))
      .filter(Boolean)
      .map((p) => ({
        phase: p.phase,
        final: p.final,
        throughEvent: p.throughEvent,
        top3: p.table.slice(0, 3).map((r, i) => ({ club: r.club, points: r.points, penalty: r.penalty || 0, prize: PHASE_PRIZES[i] })),
      }));

    const p1 = phaseTable(pairs, penalties, 1);
    const championsLeague = {
      qualifiersFinal: !!(p1 && p1.final),
      qualifiers: p1 ? p1.table.slice(0, 8).map((r, i) => ({ position: i + 1, club: r.club, points: r.points })) : [],
      prizes: { winner: 1800, runnerUp: 1200 },
    };

    return json(200, {
      totw: { prize: TOTW_PRIZE, weeks, tally },
      phases,
      championsLeague,
      calculating: missing.length > 0,
      missingWeeks: missing.length,
    });
  } catch (err) {
    const storageResp = require("../../lib/blobStore").storageErrorResponse(err);
    if (storageResp) return storageResp;
    return json(500, { error: err.message });
  }
};

exports.handler = require("../../lib/blobStore").wrapHandler(exports.handler);
