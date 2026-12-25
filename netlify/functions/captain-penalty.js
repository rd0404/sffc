// Admin tool for the captain-minimum rule.
//   /api/captain-penalty?adminPasskey=...                 -> PREVIEW (changes nothing)
//   &apply=1                                              -> saves the penalties
//   &remove=1                                             -> removes the saved penalties
// Options: phase=1 (default) · through=16 (count gameweeks start..through) ·
//          required=2 (captain count each manager needs) · perMiss=1 (points per missed count) ·
//          from=17 (first gameweek whose table shows the deduction; default = through) ·
//          waive=Club A,Club B (skip these clubs) · force=1 (apply before the deadline has passed)
//          extend=Club A:17,Club B:17 (count that club's captains up to a later GW instead of `through`;
//          its penalty is saved only after that GW's deadline has passed - run apply again then, same link)
const teamsConfig = require("../../lib/teamsConfig");
const fplClient = require("../../lib/fplClient");
const { getPhaseRange } = require("../../lib/phase");
const { computeCaptainCounts } = require("../../lib/captainCounts");
const { loadPenalties, savePenalties } = require("../../lib/penalties");

const json = (statusCode, obj) => ({
  statusCode,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(obj, null, 2),
});

exports.handler = async (evt) => {
  const p = (evt && evt.queryStringParameters) || {};
  if (p.adminPasskey !== (process.env.ADMIN_PASSKEY || "sffcadmins")) {
    return json(401, { error: "Incorrect admin passkey" });
  }
  try {
    const phase = p.phase === "2" ? 2 : 1;
    const [start, phaseEnd] = getPhaseRange(phase);
    const through = p.through ? parseInt(p.through, 10) : phase === 1 ? 16 : 35;
    const required = p.required ? parseInt(p.required, 10) : 2;
    const perMiss = p.perMiss ? parseInt(p.perMiss, 10) : 1;
    if (!(through >= start && through <= phaseEnd)) return json(400, { error: `through must be between ${start} and ${phaseEnd}` });
    const from = p.from ? parseInt(p.from, 10) : through;
    if (!(from >= through && from <= phaseEnd)) return json(400, { error: `from must be between ${through} and ${phaseEnd}` });
    if (!(required >= 1 && perMiss >= 1)) return json(400, { error: "required and perMiss must be 1 or more" });

    const id = `captain-min-p${phase}`;
    const waived = new Set((p.waive || "").split(",").map((s) => s.trim()).filter(Boolean));
    for (const w of waived) if (!teamsConfig.some((t) => t.club === w)) return json(400, { error: `Unknown club in waive: ${w}` });

    // extend=Club:GW,... -> per-club later cut-off (admin-error exceptions)
    const extend = new Map();
    for (const part of (p.extend || "").split(",").map((x) => x.trim()).filter(Boolean)) {
      const i = part.lastIndexOf(":");
      const club = i > 0 ? part.slice(0, i).trim() : "";
      const gw = i > 0 ? parseInt(part.slice(i + 1), 10) : NaN;
      if (!teamsConfig.some((t) => t.club === club)) return json(400, { error: `Unknown club in extend: ${part}` });
      if (!(gw >= through && gw <= phaseEnd)) return json(400, { error: `extend GW for ${club} must be between ${through} and ${phaseEnd}` });
      extend.set(club, gw);
    }

    if (p.remove === "1") {
      const all = await loadPenalties();
      const kept = all.filter((x) => x.id !== id);
      await savePenalties(kept);
      return json(200, { removed: all.length - kept.length });
    }

    const bootstrap = await fplClient.getBootstrap();
    const passed = (gw) => {
      const ev = bootstrap.events.find((e) => e.id === gw);
      return ev ? Date.now() >= new Date(ev.deadline_time).getTime() : false;
    };
    const deadlinePassed = passed(through);

    const cache = new Map();
    const countsThrough = async (gw) => {
      if (!cache.has(gw)) cache.set(gw, await computeCaptainCounts(start, gw));
      return cache.get(gw);
    };
    const base = await countsThrough(through);
    const rows = [];
    for (const t0 of base) {
      const clubThrough = extend.get(t0.club) || through;
      const t = clubThrough === through ? t0 : (await countsThrough(clubThrough)).find((x) => x.club === t0.club);
      const managers = t.managers.map((m) => ({
        manager: m.managerName,
        team: m.teamName,
        count: m.count,
        missed: Math.max(0, required - m.count),
      }));
      const missed = managers.reduce((s, m) => s + m.missed, 0);
      const waivedClub = waived.has(t.club);
      const extended = clubThrough !== through;
      const pending = extended && !passed(clubThrough);
      rows.push({
        club: t.club,
        countedThrough: clubThrough,
        missedCounts: missed,
        penalty: waivedClub ? 0 : missed * perMiss,
        waived: waivedClub,
        extended,
        pending, // extended club whose cut-off deadline has not passed yet: not saved until it has
        managers,
      });
    }
    const penalised = rows.filter((r) => r.penalty > 0 && !r.pending);
    const pendingClubs = rows.filter((r) => r.pending);
    const summary = {
      rule: `each manager captained at least ${required}x in GW${start}-${through}; ${perMiss} point per missed count`,
      through,
      shownInTableFrom: `GW${from}`,
      deadlinePassed,
      extensions: [...extend].map(([club, gw]) => ({
        club,
        countedThrough: gw,
        deadlinePassed: passed(gw),
        deadline: (bootstrap.events.find((e) => e.id === gw) || {}).deadline_time || null,
        currentMissed: (rows.find((r) => r.club === club) || {}).missedCounts,
      })),
      pendingClubs: pendingClubs.map((r) => `${r.club} (decided after GW${r.countedThrough} deadline; ${r.missedCounts} missed so far)`),
      clubsPenalised: penalised.length,
      totalPoints: penalised.reduce((s, r) => s + r.penalty, 0),
      list: penalised.map((r) => `${r.club}: -${r.penalty} (${r.missedCounts} missed${r.extended ? `, counted through GW${r.countedThrough}` : ""})`),
    };

    if (p.apply !== "1") {
      return json(200, { mode: "PREVIEW - nothing saved. Add &apply=1 to save.", summary, clubs: rows });
    }
    if (!deadlinePassed && p.force !== "1") {
      return json(409, { error: `GW${through}'s deadline hasn't passed yet, so counts could still change. Add &force=1 to apply anyway.`, summary });
    }

    const existing = (await loadPenalties()).filter((x) => x.id !== id);
    const now = new Date().toISOString();
    const entries = penalised.map((r) => ({
      id,
      phase,
      club: r.club,
      points: r.penalty,
      reason: `Captain minimum (GW${r.countedThrough}): ${r.missedCounts} missed count${r.missedCounts === 1 ? "" : "s"}`,
      fromEvent: Math.max(from, r.countedThrough),
      appliedAt: now,
    }));
    await savePenalties([...existing, ...entries]);
    return json(200, {
      mode: pendingClubs.length ? "APPLIED (some extended clubs still pending - run this same link again after their deadline)" : "APPLIED",
      summary,
    });
  } catch (err) {
    const storageResp = require("../../lib/blobStore").storageErrorResponse(err);
    if (storageResp) return storageResp;
    return json(500, { error: err.message });
  }
};

exports.handler = require("../../lib/blobStore").wrapHandler(exports.handler);
