// GET /api/recap            -> WhatsApp-ready recap of the latest finished gameweek
// GET /api/recap?event=12   -> recap for that gameweek
// Returns { event, final, text }. Uses the locked copy when the week is locked,
// otherwise calculates it; if the week isn't fully finished it is marked provisional.
const teamsConfig = require("../../lib/teamsConfig");
const fplClient = require("../../lib/fplClient");
const { computeGameweek } = require("../../lib/gameweekView");
const { readLocked, buildSnapshotResults } = require("../../lib/lockStore");
const { resultsStore } = require("../../lib/blobStore");
const { buildTable } = require("../../lib/standingsCalc");
const { getPhaseForEvent, getPhaseRange } = require("../../lib/phase");

const json = (statusCode, obj) => ({
  statusCode,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(obj),
});

async function pickEvent(param) {
  if (param && /^\d+$/.test(param)) return parseInt(param, 10);
  const bootstrap = await fplClient.getBootstrap();
  const current = fplClient.getCurrentEvent(bootstrap);
  const fixtures = await fplClient.getFixtures(current);
  const done = fixtures.length && fixtures.every((f) => f.finished);
  return done ? current : Math.max(1, current - 1);
}

async function tableMovement(event, body) {
  const phase = getPhaseForEvent(event);
  const [start] = getPhaseRange(phase);
  const store = resultsStore();
  const earlier = [];
  for (let k = start; k < event; k++) {
    const snap = await store.get(`gw-${k}`, { type: "json" });
    if (!snap || !snap.results) return null; // earlier week missing: skip movement
    earlier.push(snap.results);
  }
  const nowTable = buildTable(teamsConfig, [...earlier, buildSnapshotResults(body)]);
  const prevTable = earlier.length ? buildTable(teamsConfig, earlier) : null;
  const prevPos = {};
  if (prevTable) prevTable.forEach((r, i) => (prevPos[r.club] = i + 1));
  const moves = nowTable.map((r, i) => ({ club: r.club, delta: prevTable ? prevPos[r.club] - (i + 1) : 0 }));
  return { nowTable, moves, hasPrev: !!prevTable };
}

exports.handler = async (evt) => {
  try {
    const params = (evt && evt.queryStringParameters) || {};
    const event = await pickEvent(params.event);
    if (!(event >= 1 && event <= 38)) return json(400, { error: "Invalid gameweek" });

    let body = await readLocked(event);
    if (!body) {
      const res = await computeGameweek({ queryStringParameters: { event: String(event) } });
      if (res.statusCode !== 200) return json(503, { error: "Couldn't calculate this gameweek right now. Try again in a minute." });
      body = JSON.parse(res.body);
    }
    if (!body.matches || !body.matches.length) return json(404, { error: `No matches found for GW${event}` });
    const final = body.matches.every((m) => m.status === "finished");

    const sides = body.matches.flatMap((m) => [m.home, m.away]);
    const lines = [];
    lines.push(`🏆 *SFFC FPL – GW${event} Recap*`);
    if (!final) lines.push("⏳ _Provisional – some matches are still in progress_");
    lines.push("");

    // Top club
    const top = sides.reduce((a, b) => (b.score > a.score ? b : a), sides[0]);
    lines.push(`🔥 *Top club:* ${top.club} – ${top.score} pts`);

    // Biggest win
    const decisive = body.matches
      .filter((m) => m.home.score !== m.away.score)
      .map((m) => {
        const w = m.home.score > m.away.score ? m.home : m.away;
        const l = m.home.score > m.away.score ? m.away : m.home;
        return { w, l, margin: w.score - l.score };
      })
      .sort((a, b) => b.margin - a.margin);
    if (decisive.length) {
      const d = decisive[0];
      lines.push(`💥 *Biggest win:* ${d.w.club} ${d.w.score} – ${d.l.score} ${d.l.club} (+${d.margin})`);
    }

    // Captain hero
    const withCap = sides.filter((s) => typeof s.captainPoints === "number" && s.captainEntry != null);
    if (withCap.length) {
      const hero = withCap.reduce((a, b) => (b.captainPoints > a.captainPoints ? b : a), withCap[0]);
      let who = "";
      try {
        const team = teamsConfig.find((t) => t.club === hero.club);
        const st = await fplClient.getLeagueStandings(team.leagueId);
        const m = st.standings.results.find((r) => r.entry === hero.captainEntry);
        if (m) who = `${m.player_name} (${m.entry_name})`;
      } catch (_) {}
      const chip = hero.usedMaxChip ? " 🔋 Max Captain chip" : "";
      lines.push(`🎯 *Captain hero:* ${who ? who + " – " : ""}${hero.captainPoints} pts for ${hero.club}${chip}`);
    }

    // Table movement (only once the week is final)
    if (final) {
      let mv = null;
      try {
        mv = await tableMovement(event, body);
      } catch (_) {}
      if (mv) {
        lines.push("");
        const medals = ["🥇", "🥈", "🥉"];
        lines.push(
          "📊 *Table:* " + mv.nowTable.slice(0, 3).map((r, i) => `${medals[i]} ${r.club} (${r.points})`).join("  ")
        );
        if (mv.hasPrev) {
          const up = mv.moves.filter((m) => m.delta > 0).sort((a, b) => b.delta - a.delta).slice(0, 2);
          const down = mv.moves.filter((m) => m.delta < 0).sort((a, b) => a.delta - b.delta).slice(0, 2);
          if (up.length) lines.push("📈 *Climbers:* " + up.map((m) => `${m.club} ▲${m.delta}`).join(", "));
          if (down.length) lines.push("📉 *Fallers:* " + down.map((m) => `${m.club} ▼${-m.delta}`).join(", "));
        }
      }
    }

    lines.push("");
    lines.push("👉 sffc-fl.netlify.app");
    return json(200, { event, final, text: lines.join("\n") });
  } catch (err) {
    const storageResp = require("../../lib/blobStore").storageErrorResponse(err);
    if (storageResp) return storageResp;
    return json(500, { error: err.message });
  }
};

exports.handler = require("../../lib/blobStore").wrapHandler(exports.handler);
