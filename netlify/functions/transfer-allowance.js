// Admin report for the phase-change transfer allowance (rule book K.2):
// each club may make up to 12 extra transfers (-48 points of hits) at the changeover, shared among its
// 6 managers, and only transfers made before the GW20 deadline count (GW20's own hits).
//   /api/transfer-allowance?adminPasskey=...            -> per club: hits used, forgiven, beyond the limit
// Works once the GW20 deadline has passed (FPL doesn't show GW20 transfers before that).
const teamsConfig = require("../../lib/teamsConfig");
const fplClient = require("../../lib/fplClient");
const { getManagerBreakdown, CHANGEOVER_EVENT, CHANGEOVER_ALLOWANCE } = require("../../lib/managerData");

const json = (statusCode, obj) => ({
  statusCode,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(obj, null, 2),
});

exports.handler = async (evt) => {
  const p = (evt && evt.queryStringParameters) || {};
  if (p.adminPasskey !== (process.env.ADMIN_PASSKEY || "sffcadmins")) return json(401, { error: "Incorrect admin passkey" });
  try {
    const bootstrap = await fplClient.getBootstrap();
    const ev = bootstrap.events.find((e) => e.id === CHANGEOVER_EVENT);
    if (!ev || Date.now() < new Date(ev.deadline_time).getTime()) {
      return json(200, {
        status: `GW${CHANGEOVER_EVENT} deadline hasn't passed yet, so managers can still change their transfers.`,
        deadline: ev ? ev.deadline_time : null,
      });
    }
    const currentEvent = (bootstrap.events.find((e) => e.is_current) || { id: CHANGEOVER_EVENT }).id;
    const clubs = [];
    for (let i = 0; i < teamsConfig.length; i += 5) {
      const batch = teamsConfig.slice(i, i + 5);
      const rows = await Promise.all(
        batch.map(async (team) => {
          const standings = await fplClient.getLeagueStandings(team.leagueId);
          const managers = await getManagerBreakdown(team, CHANGEOVER_EVENT, currentEvent, standings, null);
          const hits = managers.reduce((s, m) => s + (m.cost || 0), 0);
          const forgiven = managers.reduce((s, m) => s + (m.hitForgiven || 0), 0);
          return {
            club: team.club,
            hitPoints: hits,
            extraTransfers: hits / 4,
            forgiven,
            beyondLimit: hits - forgiven,
            overLimit: hits > CHANGEOVER_ALLOWANCE,
            managers: managers.filter((m) => m.cost).map((m) => ({ manager: m.managerName, team: m.teamName, hit: m.cost, forgiven: m.hitForgiven || 0 })),
          };
        })
      );
      clubs.push(...rows);
    }
    return json(200, {
      rule: `up to ${CHANGEOVER_ALLOWANCE / 4} extra transfers (-${CHANGEOVER_ALLOWANCE}) per club, only GW${CHANGEOVER_EVENT} transfers count`,
      overLimit: clubs.filter((c) => c.overLimit).map((c) => `${c.club}: ${c.hitPoints} hit points (${c.beyondLimit} beyond the allowance)`),
      clubs,
    });
  } catch (err) {
    const storageResp = require("../../lib/blobStore").storageErrorResponse(err);
    if (storageResp) return storageResp;
    return json(500, { error: err.message });
  }
};

exports.handler = require("../../lib/blobStore").wrapHandler(exports.handler);
