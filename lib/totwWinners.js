// Team of the Week winners. Rule book F.3: the highest-scoring team each GW wins; captain doubling is NOT
// counted (plain sum of the 6 managers' net points, GW20 transfer allowance included).
// A finished gameweek is worked out ONCE from FPL's final history and saved as "totw-<gw>" in the results
// store; it is never recalculated.
const teamsConfig = require("./teamsConfig");
const fplClient = require("./fplClient");
const { resultsStore } = require("./blobStore");
const { applyChangeoverAllowance } = require("./managerData");

const TOTW_PRIZE = 420;
const keyOf = (event) => `totw-${event}`;

async function readAll() {
  const store = resultsStore();
  const { blobs } = await store.list({ prefix: "totw-" });
  const out = {};
  await Promise.all(
    blobs.map(async (b) => {
      try {
        const d = await store.get(b.key, { type: "json" });
        if (d && d.event) out[d.event] = d;
      } catch (_) {}
    })
  );
  return out;
}

function finishedEvents(bootstrap) {
  return bootstrap.events.filter((e) => e.finished && e.data_checked !== false).map((e) => e.id);
}

async function missingEvents(bootstrap, stored) {
  return finishedEvents(bootstrap).filter((id) => !stored[id]);
}

// Works out and saves every finished gameweek that isn't saved yet.
async function ensureTotw() {
  const bootstrap = await fplClient.getBootstrap();
  const stored = await readAll();
  const missing = await missingEvents(bootstrap, stored);
  if (!missing.length) return { computed: [] };

  // every manager of every club
  const members = {};
  for (let i = 0; i < teamsConfig.length; i += 5) {
    await Promise.all(
      teamsConfig.slice(i, i + 5).map(async (t) => {
        const s = await fplClient.getLeagueStandings(t.leagueId);
        members[t.club] = s.standings.results.map((m) => m.entry);
      })
    );
  }
  // one history call per manager covers all gameweeks
  const history = {};
  const entries = [...new Set(Object.values(members).flat())];
  for (let i = 0; i < entries.length; i += 20) {
    await Promise.all(
      entries.slice(i, i + 20).map(async (e) => {
        history[e] = (await fplClient.getEntryHistory(e)).current || [];
      })
    );
  }

  const store = resultsStore();
  const computed = [];
  for (const event of missing.sort((a, b) => a - b)) {
    const scores = teamsConfig.map((t) => {
      const managers = members[t.club].map((entry) => {
        const row = history[entry].find((h) => h.event === event);
        const cost = row ? row.event_transfers_cost || 0 : 0;
        return { cost, gwPoints: row ? row.points - cost : 0 };
      });
      applyChangeoverAllowance(event, managers);
      return { club: t.club, score: managers.reduce((s, m) => s + m.gwPoints, 0) };
    });
    scores.sort((a, b) => b.score - a.score);
    const best = scores[0].score;
    const winners = scores.filter((s) => s.score === best);
    const record = {
      event,
      winners,
      top3: scores.slice(0, 3),
      prizeEach: Math.round(TOTW_PRIZE / winners.length),
      computedAt: new Date().toISOString(),
    };
    const existing = await store.get(keyOf(event), { type: "json" });
    if (!existing) await store.setJSON(keyOf(event), record);
    computed.push(event);
  }
  return { computed };
}

module.exports = { ensureTotw, readAll, missingEvents, TOTW_PRIZE };
