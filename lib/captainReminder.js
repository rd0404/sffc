// Captain reminder emails.
//
// Looks at the NEXT gameweek deadline. Clubs that still have no captain pick
// get an email:
//   - "first" reminder once the deadline is within 24 hours
//   - "final" reminder once it is within 3 hours
// Each club gets each reminder at most once per gameweek. A club that already
// submitted a pick (or used the Max Captain chip) is never emailed.
const teamsConfig = require("./teamsConfig");
const teamEmails = require("./teamEmails");
const fplClient = require("./fplClient");
const { getCaptainRecord } = require("./captainStore");
const { openStore } = require("./blobStore");
const { sendEmail } = require("./emailClient");

const HOUR = 3600 * 1000;
const SITE = "https://sffc-fl.netlify.app";

function slug(club) {
  return String(club).toLowerCase().replace(/[^a-z0-9]/g, "");
}

function istString(ms) {
  return (
    new Date(ms).toLocaleString("en-IN", {
      timeZone: "Asia/Kolkata",
      weekday: "short",
      day: "numeric",
      month: "short",
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    }) + " IST"
  );
}

function stageFor(msLeft) {
  if (msLeft <= 0) return null;
  if (msLeft <= 3 * HOUR) return "final";
  if (msLeft <= 24 * HOUR) return "first";
  return null;
}

function buildEmail(club, event, deadlineMs, stage) {
  const hoursLeft = Math.max(1, Math.round((deadlineMs - Date.now()) / HOUR));
  const urgent = stage === "final";
  const subject = urgent
    ? `⏰ Last call: pick your GW${event} captain (${club})`
    : `Reminder: pick your GW${event} captain (${club})`;
  const html =
    `<div style="font-family:Arial,sans-serif;max-width:520px">` +
    `<h2 style="margin:0 0 8px">${urgent ? "⏰ Last call" : "Captain reminder"} – ${club}</h2>` +
    `<p>Your club hasn't submitted a <b>GW${event}</b> captain yet.</p>` +
    `<p>The deadline is <b>${istString(deadlineMs)}</b> (about ${hoursLeft} hour${hoursLeft === 1 ? "" : "s"} from now).</p>` +
    `<p>If no captain is submitted, your <b>lowest-scoring manager becomes captain by default</b>.</p>` +
    `<p><a href="${SITE}" style="background:#F2C14E;color:#14161C;padding:10px 16px;border-radius:8px;text-decoration:none;font-weight:bold">Open the site → Submit Captain</a></p>` +
    `<p style="color:#666;font-size:13px">Use your club passkey to submit. You'll get a confirmation email once it's saved.</p>` +
    `</div>`;
  return { subject, html };
}

async function nextDeadline() {
  const bootstrap = await fplClient.getBootstrap();
  const now = Date.now();
  const upcoming = bootstrap.events
    .filter((e) => new Date(e.deadline_time).getTime() > now)
    .sort((a, b) => new Date(a.deadline_time) - new Date(b.deadline_time));
  if (!upcoming.length) return null;
  return { event: upcoming[0].id, deadlineMs: new Date(upcoming[0].deadline_time).getTime() };
}

// opts: { dryRun, stage (force "first"/"final"), only (one club), track }
async function runReminders(opts = {}) {
  const next = await nextDeadline();
  if (!next) return { skipped: "no upcoming deadline" };
  const { event, deadlineMs } = next;
  const stage = opts.stage || stageFor(deadlineMs - Date.now());
  const base = { event, deadline: istString(deadlineMs), stage };
  if (!stage) return { ...base, skipped: "deadline is more than 24 hours away", wouldEmail: [] };

  const store = openStore("sffc-captains");
  const track = opts.track !== false;
  const targets = teamsConfig.filter((t) => !opts.only || t.club === opts.only);

  const missing = [];
  for (const team of targets) {
    // A storage failure throws here, which stops the run (nobody gets emailed
    // by mistake just because data couldn't be read).
    const record = await getCaptainRecord(team.club, event);
    if (!record) missing.push(team.club);
  }

  const sent = [];
  const alreadySent = [];
  const noEmail = [];
  const failed = [];
  for (const club of missing) {
    const key = `reminder-gw${event}-${stage}-${slug(club)}`;
    if (track && (await store.get(key, { type: "json" }))) {
      alreadySent.push(club);
      continue;
    }
    const to = teamEmails[club];
    if (!to) {
      noEmail.push(club);
      continue;
    }
    if (opts.dryRun) {
      sent.push(club);
      continue;
    }
    try {
      const { subject, html } = buildEmail(club, event, deadlineMs, stage);
      const res = await sendEmail({ to, subject, html });
      if (res && res.skipped) {
        failed.push(`${club}: email not configured`);
        continue;
      }
      if (track) await store.setJSON(key, { sentAt: new Date().toISOString() });
      sent.push(club);
    } catch (err) {
      failed.push(`${club}: ${err.message}`);
    }
  }

  if (!opts.dryRun && sent.length && process.env.ADMIN_EMAIL && !opts.only) {
    try {
      await sendEmail({
        to: process.env.ADMIN_EMAIL,
        subject: `SFFC GW${event} captain reminders sent (${sent.length})`,
        html: `<p>${stage === "final" ? "Final" : "First"} reminder sent to: <b>${sent.join(", ")}</b></p>`,
      });
    } catch (_) {}
  }

  return { ...base, wouldEmail: opts.dryRun ? sent : undefined, sent: opts.dryRun ? undefined : sent, alreadySent, noEmail, failed };
}

module.exports = { runReminders };
