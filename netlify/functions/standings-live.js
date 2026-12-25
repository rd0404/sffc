// Netlify Function — GET /.netlify/functions/standings-live?phase=1|2
//
// Same as /api/standings but scoped to one phase, plus the current
// gameweek's TRUE live scores (see lib/managerData.js) folded in as
// provisional — only if the current gameweek falls within the phase.

const teamsConfig = require("../../lib/teamsConfig");
const fplClient = require("../../lib/fplClient");
const { computeMatchResults } = require("../../lib/matchResults");
const { getClubScoreWithCaptain, buildLiveContext } = require("../../lib/managerData");
const { resultsStore } = require("../../lib/blobStore");
const { buildTable } = require("../../lib/standingsCalc");
const { getPhaseRange, getPhaseForEvent } = require("../../lib/phase");
const { loadPenalties, penaltyMap } = require("../../lib/penalties");

exports.handler = async (evt) => {
  try {
    const params = evt.queryStringParameters || {};
    const phase = params.phase ? parseInt(params.phase, 10) : 1;
    const [start, end] = getPhaseRange(phase);

    const store = resultsStore();
    const { blobs } = await store.list({ prefix: "gw-" });

    const pairs = [];
    const snapshottedEvents = new Set();
    for (const blobMeta of blobs) {
      let data = null;
      try {
        data = await store.get(blobMeta.key, { type: "json" });
      } catch (_) {
        continue;
      }
      if (data && data.results && data.event >= start && data.event <= end) {
        pairs.push({ event: data.event, results: data.results });
      }
      if (data) snapshottedEvents.add(data.event);
    }

    const bootstrap = await fplClient.getBootstrap();
    const currentEvent = fplClient.getCurrentEvent(bootstrap);

    let provisionalEvent = null;
    let settlingStatusByClub = {};

    if (getPhaseForEvent(currentEvent) === phase && !snapshottedEvents.has(currentEvent)) {
      const liveContext = await buildLiveContext(bootstrap, currentEvent);
      const { opponentOf, fixtureStatusOf } = liveContext;

      const standingsCache = {};
      async function getStandings(team) {
        if (!standingsCache[team.club]) {
          standingsCache[team.club] = await fplClient.getLeagueStandings(team.leagueId);
        }
        return standingsCache[team.club];
      }

      const clubScore = {};
      await Promise.all(
        teamsConfig.map(async (team) => {
          const result = await getClubScoreWithCaptain(team, currentEvent, currentEvent, getStandings, liveContext);
          clubScore[team.fplClubId] = result.total;
        })
      );

      teamsConfig.forEach((team) => {
        const status = fixtureStatusOf[team.fplClubId] || "not_started";
        if (status === "live" || status === "provisional") {
          settlingStatusByClub[team.club] = status;
        }
      });

      const liveResults = computeMatchResults(teamsConfig, clubScore, opponentOf);
      pairs.push({ event: currentEvent, results: liveResults });
      provisionalEvent = currentEvent;
    }

    const penalties = (await loadPenalties()).filter((p) => p.phase === phase);
    const latestEvent = pairs.length ? Math.max(...pairs.map((p) => p.event)) : null;
    const prevPairs = pairs.filter((p) => p.event < latestEvent);
    const prevLatest = prevPairs.length ? Math.max(...prevPairs.map((p) => p.event)) : null;

    const fullTable = buildTable(teamsConfig, pairs.map((p) => p.results), penaltyMap(penalties, phase, latestEvent));
    const prevTable = buildTable(teamsConfig, prevPairs.map((p) => p.results), penaltyMap(penalties, phase, prevLatest));
    const prevPositionByClub = {};
    prevTable.forEach((row, i) => {
      prevPositionByClub[row.club] = i + 1;
    });

    // Form guide: each club's last 5 results (W/D/L), oldest -> newest,
    // built from the exact same per-gameweek match results the table
    // itself is built from (so it always agrees with the table).
    const formByClub = {};
    teamsConfig.forEach((t) => {
      formByClub[t.club] = [];
    });
    [...pairs]
      .sort((a, b) => a.event - b.event)
      .forEach((p) => {
        p.results.forEach((r) => {
          const homeRes = r.homePts === 3 ? "W" : r.homePts === 1 ? "D" : "L";
          const awayRes = r.awayPts === 3 ? "W" : r.awayPts === 1 ? "D" : "L";
          if (formByClub[r.home]) formByClub[r.home].push(homeRes);
          if (formByClub[r.away]) formByClub[r.away].push(awayRes);
        });
      });

    const standings = fullTable.map((row, i) => ({
      ...row,
      previousPosition: prevPairs.length ? prevPositionByClub[row.club] || null : null,
      settling: settlingStatusByClub[row.club] || null,
      form: (formByClub[row.club] || []).slice(-5),
    }));

    return {
      statusCode: 200,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ standings, provisionalEvent, phase, penalties: penalties.filter((x) => latestEvent != null && x.fromEvent <= latestEvent) }),
    };
  } catch (err) {
    const storageResp = require("../../lib/blobStore").storageErrorResponse(err);
    if (storageResp) return storageResp;
    return {
      statusCode: 500,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ error: err.message }),
    };
  }
};

// Lets this function use Netlify's automatic storage credentials.
exports.handler = require("../../lib/blobStore").wrapHandler(exports.handler);
