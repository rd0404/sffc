// Admin tool for the captain-minimum rule (weekly penalty).
//
// Rule: every manager must have captained at least `required` times (default 2) by the first
// checked gameweek (GW16 in phase 1). From then on, after EACH gameweek deadline, a club that still has
// any manager short is penalised, however many counts are missing, and the penalty grows with each week:
// 1st offence -1, 2nd -2, 3rd and every later week -3 (cap). GW16 -1, GW17 -2, GW18 -3, GW19 -3.
// The week a club completes all its counts the penalty stops; earlier deductions stay. Phase 1 ends at GW19.
//
//   /api/captain-penalty?adminPasskey=...            -> PREVIEW (changes nothing)
//   &apply=1                                         -> saves the weeks that have passed and aren't saved yet
//                                                       (an hourly job then adds each new week with the same options)
//   &apply=1&redo=1                                  -> re-works already-saved weeks too
//   &remove=1  (optionally &week=17)                 -> removes saved penalties (all weeks, or one week)
// Options: phase=1 · first=16 (first checked gameweek) · required=2 · step=1 (points per offence number) · cap=3 (max points in a week) ·
//   extend=Club A:17,Club B:17   a club whose first checked week is later (admin-error exceptions)
//   waive=Club A,Club B          no penalty for these clubs in any week
//   waive=Club A:17              no penalty for that club in that one week (it does not count as an offence)
//   (a week's penalty shows in the table from that gameweek onwards; an old &from= in a link is ignored)
const teamsConfig = require("../../lib/teamsConfig");
const fplClient = require("../../lib/fplClient");
const { getPhaseRange } = require("../../lib/phase");
const { computeCaptainPicks } = require("../../lib/captainCounts");
const { loadPenalties, savePenalties, loadAppliedWeeks, saveAppliedWeeks, savePenaltyConfig } = require("../../lib/penalties");

const json = (statusCode, obj) => ({
  statusCode,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(obj, null, 2),
});

// "Club" or "Club:17" -> { club, gw|null }
function splitClubGw(part) {
  const i = part.lastIndexOf(":");
  if (i > 0 && /^\d+$/.test(part.slice(i + 1).trim())) {
    return { club: part.slice(0, i).trim(), gw: parseInt(part.slice(i + 1), 10) };
  }
  return { club: part.trim(), gw: null };
}

exports.handler = async (evt) => {
  const p = (evt && evt.queryStringParameters) || {};
  if (p.adminPasskey !== (process.env.ADMIN_PASSKEY || "sffcadmins")) {
    return json(401, { error: "Incorrect admin passkey" });
  }
  try {
    const phase = p.phase === "2" ? 2 : 1;
    const [start, phaseEnd] = getPhaseRange(phase);
    const first = p.first ? parseInt(p.first, 10) : phase === 1 ? 16 : 35;
    const required = p.required ? parseInt(p.required, 10) : 2;
    const step = p.step ? parseInt(p.step, 10) : 1;
    const cap = p.cap ? parseInt(p.cap, 10) : 3;
    if (!(first >= start && first <= phaseEnd)) return json(400, { error: `first must be between ${start} and ${phaseEnd}` });
    if (!(required >= 1 && step >= 1 && cap >= 1)) return json(400, { error: "required, step and cap must be 1 or more" });

    const idBase = `captain-min-p${phase}`;
    const weekId = (gw) => `${idBase}-gw${gw}`;
    const known = (club) => teamsConfig.some((t) => t.club === club);

    // extend=Club:GW -> that club's first checked week
    const clubFirst = new Map();
    for (const part of (p.extend || "").split(",").map((x) => x.trim()).filter(Boolean)) {
      const { club, gw } = splitClubGw(part);
      if (!known(club)) return json(400, { error: `Unknown club in extend: ${part}` });
      if (!(gw >= first && gw <= phaseEnd)) return json(400, { error: `extend GW for ${club} must be between ${first} and ${phaseEnd}` });
      clubFirst.set(club, gw);
    }
    // waive=Club (all weeks) or Club:GW (one week)
    const waivedAll = new Set();
    const waivedWeek = new Set(); // "Club|gw"
    for (const part of (p.waive || "").split(",").map((x) => x.trim()).filter(Boolean)) {
      const { club, gw } = splitClubGw(part);
      if (!known(club)) return json(400, { error: `Unknown club in waive: ${part}` });
      if (gw == null) waivedAll.add(club);
      else waivedWeek.add(`${club}|${gw}`);
    }

    if (p.remove === "1") {
      const all = await loadPenalties();
      const wk = p.week ? parseInt(p.week, 10) : null;
      const isMine = (x) => x.phase === phase && typeof x.id === "string" && x.id.startsWith(idBase);
      const kept = all.filter((x) => !(isMine(x) && (wk == null || x.id === idBase || x.week === wk)));
      await savePenalties(kept);
      const applied = await loadAppliedWeeks();
      applied[phase] = wk == null ? [] : (applied[phase] || []).filter((g) => g !== wk);
      await saveAppliedWeeks(applied);
      return json(200, { removed: all.length - kept.length, week: wk });
    }

    const bootstrap = await fplClient.getBootstrap();
    const deadlineOf = (gw) => {
      const ev = bootstrap.events.find((e) => e.id === gw);
      return ev ? ev.deadline_time : null;
    };
    const passed = (gw) => {
      const d = deadlineOf(gw);
      return d ? Date.now() >= new Date(d).getTime() : false;
    };
    const weeks = [];
    for (let gw = first; gw <= phaseEnd; gw++) if (passed(gw)) weeks.push(gw);
    const lastPassed = weeks.length ? weeks[weeks.length - 1] : null;
    const nextGw = lastPassed == null ? first : lastPassed + 1 <= phaseEnd ? lastPassed + 1 : null;

    const appliedMap = await loadAppliedWeeks();
    const alreadySaved = new Set(appliedMap[phase] || []);

    // hourly auto job: nothing to do unless a passed week hasn't been saved yet (skips the heavy read)
    if (p.auto === "1" && weeks.every((gw) => alreadySaved.has(gw))) {
      return json(200, { mode: "NOTHING NEW", weeksPassed: weeks, saved: [...alreadySaved] });
    }

    const picks = lastPassed == null ? [] : await computeCaptainPicks(start, lastPassed);
    const countThrough = (m, gw) => m.gws.filter((g) => g <= gw).length;

    // per club, per week
    const clubs = picks.map((t) => {
      const byWeek = {};
      let total = 0;
      let offences = 0;
      for (const gw of weeks) {
        const short = t.managers.filter((m) => countThrough(m, gw) < required);
        const missed = short.reduce((s, m) => s + (required - countThrough(m, gw)), 0);
        const active = gw >= (clubFirst.get(t.club) || first);
        const waived = waivedAll.has(t.club) || waivedWeek.has(`${t.club}|${gw}`);
        let penalty = 0;
        let offence = null;
        if (active && !waived && missed > 0) {
          offences += 1;
          offence = offences;
          penalty = Math.min(offences, cap) * step;
        }
        byWeek[gw] = { missedCounts: missed, offence, penalty, notYetChecked: !active, waived };
        total += penalty;
      }
      const nowShort = t.managers
        .map((m) => ({ manager: m.managerName, team: m.teamName, count: countThrough(m, lastPassed), missed: Math.max(0, required - countThrough(m, lastPassed)) }))
        .filter((m) => m.missed > 0);
      return { club: t.club, firstCheckedWeek: clubFirst.get(t.club) || first, totalPenalty: total, stillShort: nowShort, byWeek };
    });

    const weekRows = weeks.map((gw) => {
      const list = clubs.filter((c) => c.byWeek[gw].penalty > 0).map((c) => `${c.club}: -${c.byWeek[gw].penalty} (offence ${c.byWeek[gw].offence}, ${c.byWeek[gw].missedCounts} missing)`);
      return { gw, deadline: deadlineOf(gw), saved: alreadySaved.has(gw), clubsPenalised: list.length, points: clubs.reduce((sum, c) => sum + c.byWeek[gw].penalty, 0), list };
    });

    const summary = {
      rule: `each manager captained at least ${required}x by GW${first}; after each deadline from GW${first}, a club with any manager still short is penalised until it completes: 1st week -${step}, 2nd -${2 * step}, 3rd and later -${Math.min(3, cap) * step} (cap ${cap * step}); phase ends GW${phaseEnd}`,
      phase,
      firstCheckedWeek: first,
      weeksPassed: weeks,
      nextCheck: nextGw ? { gw: nextGw, deadline: deadlineOf(nextGw) } : null,
      delayedClubs: [...clubFirst].map(([club, gw]) => ({ club, firstCheckedWeek: gw })),
      waived: [...waivedAll, ...[...waivedWeek].map((x) => x.replace("|", " GW"))],
      totals: clubs.filter((c) => c.totalPenalty > 0).map((c) => `${c.club}: -${c.totalPenalty}`),
      stillShortNow: clubs.filter((c) => c.stillShort.length).map((c) => c.club),
    };

    if (p.apply !== "1") {
      return json(200, { mode: "PREVIEW - nothing saved. Add &apply=1 to save.", summary, weeks: weekRows, clubs });
    }
    if (!weeks.length) return json(409, { error: `GW${first}'s deadline hasn't passed yet, so nothing can be applied.`, summary });

    if (p.auto !== "1") {
      // remember these options so the hourly auto-apply job repeats them for later weeks
      await savePenaltyConfig(phase, { first, required, step, cap, extend: p.extend || "", waive: p.waive || "" });
    }
    const toWrite = weeks.filter((gw) => p.redo === "1" || !alreadySaved.has(gw));
    const now = new Date().toISOString();
    const keep = (await loadPenalties()).filter(
      (x) => !(x.phase === phase && typeof x.id === "string" && x.id.startsWith(idBase) && (x.id === idBase || toWrite.includes(x.week)))
    );
    const entries = [];
    for (const gw of toWrite) {
      for (const c of clubs) {
        const w = c.byWeek[gw];
        if (w.penalty > 0) {
          entries.push({
            id: weekId(gw),
            phase,
            week: gw,
            club: c.club,
            points: w.penalty,
            reason: `Captain minimum, GW${gw}: offence ${w.offence}, ${w.missedCounts} count${w.missedCounts === 1 ? "" : "s"} still missing`,
            fromEvent: gw,
            appliedAt: now,
          });
        }
      }
    }
    await savePenalties([...keep, ...entries]);
    appliedMap[phase] = [...new Set([...(appliedMap[phase] || []), ...toWrite])].sort((a, b) => a - b);
    await saveAppliedWeeks(appliedMap);
    return json(200, { mode: "APPLIED", savedWeeks: toWrite, entriesSaved: entries.length, summary, weeks: weekRows.filter((w) => toWrite.includes(w.gw)) });
  } catch (err) {
    const storageResp = require("../../lib/blobStore").storageErrorResponse(err);
    if (storageResp) return storageResp;
    return json(500, { error: err.message });
  }
};

exports.core = exports.handler; // un-wrapped, for the hourly auto job (captain-penalty-auto.js)
exports.handler = require("../../lib/blobStore").wrapHandler(exports.handler);
