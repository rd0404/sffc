// How many times each manager has been captained in a phase, counting
// gameweeks start..endEvent. Max Captain chip weeks and weeks nobody submitted
// don't count for anyone (same as the rule book).
const teamsConfig = require("./teamsConfig");
const fplClient = require("./fplClient");
const { getCaptainRecord } = require("./captainStore");

async function computeCaptainCounts(start, endEvent) {
  return Promise.all(
    teamsConfig.map(async (team) => {
      const standings = await fplClient.getLeagueStandings(team.leagueId);
      const managers = standings.standings.results.map((m) => ({
        entry: m.entry,
        teamName: m.entry_name,
        managerName: m.player_name,
        count: 0,
      }));
      const gws = [];
      for (let gw = start; gw <= endEvent; gw++) gws.push(gw);
      const records = await Promise.all(gws.map((gw) => getCaptainRecord(team.club, gw)));
      for (const record of records) {
        if (record && record.managerEntry) {
          const m = managers.find((mm) => mm.entry === record.managerEntry);
          if (m) m.count += 1;
        }
      }
      return { club: team.club, managers };
    })
  );
}

// Same data, but keeps WHICH gameweeks each manager captained, so counts "through GW n"
// can be derived for any n without reading the records again.
async function computeCaptainPicks(start, endEvent) {
  return Promise.all(
    teamsConfig.map(async (team) => {
      const standings = await fplClient.getLeagueStandings(team.leagueId);
      const managers = standings.standings.results.map((m) => ({
        entry: m.entry,
        teamName: m.entry_name,
        managerName: m.player_name,
        gws: [],
      }));
      const gws = [];
      for (let gw = start; gw <= endEvent; gw++) gws.push(gw);
      const records = await Promise.all(gws.map((gw) => getCaptainRecord(team.club, gw)));
      records.forEach((record, i) => {
        if (record && record.managerEntry) {
          const m = managers.find((mm) => mm.entry === record.managerEntry);
          if (m) m.gws.push(gws[i]);
        }
      });
      return { club: team.club, managers };
    })
  );
}

module.exports = { computeCaptainCounts, computeCaptainPicks };
