// ESPN data loading shared by the local server (server.js) and the Vercel Functions in api/.
// Settings come from environment variables, read when this module loads.

const env = (name) => process.env[name]?.trim() || undefined;

const SEASON = Number(env('SEASON')) || defaultSeason();
const DEFAULT_LEAGUE_ID = env('ESPN_LEAGUE_ID');
const ESPN_S2 = env('ESPN_S2');
const ESPN_SWID = env('ESPN_SWID');
const PLAYOFF_WEEKS = parseWeeks(env('PLAYOFF_WEEKS'), [14, 15]);
const CHAMPIONSHIP_WEEKS = parseWeeks(env('CHAMPIONSHIP_WEEKS'), [16, 17]);

const ESPN_BASE = `https://lm-api-reads.fantasy.espn.com/apis/v3/games/ffl/seasons/${SEASON}`;
const SCOREBOARD_URL = 'https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard';
const CACHE_MS = 15 * 60 * 1000;
const ROSTER_CACHE_MS = 5 * 60 * 1000;
const LIVE_CACHE_MS = 60 * 1000; // this week's scores and game clocks

const ACTUAL = 0; // statSourceId
const PROJECTED = 1;
const SEASON_TOTAL = 0; // statSplitTypeId
const WEEKLY = 1;
const RECEPTIONS_STAT = '53';
const GAMES_PLAYED_STAT = '210';
const PPR_PRESET = 3; // ESPN's stock full-PPR scoring preset, used when no league is selected

// ESPN lineup slots for each position filter, and how many players to pull for it.
const POSITIONS = {
  ALL: { slotIds: [0, 2, 4, 6, 16, 17], limit: 100 },
  QB: { slotIds: [0], limit: 50 },
  RB: { slotIds: [2], limit: 75 },
  WR: { slotIds: [4], limit: 75 },
  TE: { slotIds: [6], limit: 50 },
  FLEX: { slotIds: [2, 4, 6], limit: 100 },
  DST: { slotIds: [16], limit: 40 },
  K: { slotIds: [17], limit: 40 },
};

// ESPN's defaultPositionId -> label, shown next to names in the ALL and FLEX views.
const POSITION_LABELS = { 1: 'QB', 2: 'RB', 3: 'WR', 4: 'TE', 5: 'K', 16: 'D/ST' };

const BENCH_SLOTS = new Set([20, 21]); // bench, IR
// Lineup slots that take more than one position (RB/WR, WR/TE, OP, FLEX). They're filled after the
// single-position slots, so each player lands in their own position first.
const SLOT_BREADTH = { 3: 2, 5: 2, 7: 4, 23: 3 };

// Stats for the later weeks' requests: just that week's projection.
const PROJECTIONS_ONLY = {
  filterStatsForSourceIds: { value: [PROJECTED] },
  filterStatsForSplitTypeIds: { value: [WEEKLY] },
};

// Stats for the main request, listed as ESPN codes (source, split, season, then week if weekly): the
// season total, every week's actual points so far, and projections from this week on. A league view
// ignores the codes for later weeks' projections, so those are fetched week by week.
function mainStats(currentWeek, lastWeek) {
  const code = (source, split, week = '') => `${source}${split}${SEASON}${week}`;
  const codes = [code(ACTUAL, SEASON_TOTAL)];
  for (let w = 1; w <= currentWeek; w++) codes.push(code(ACTUAL, WEEKLY, w));
  for (let w = currentWeek; w <= lastWeek; w++) codes.push(code(PROJECTED, WEEKLY, w));
  return { filterStatsForTopScoringPeriodIds: { value: codes.length, additionalValue: codes } };
}
const BY_OWNERSHIP = { sortPercOwned: { sortPriority: 1, sortAsc: false } }; // ESPN rejects a limit without a sort
const SEARCH_LIMIT = 50; // players per search request, on top of the position's most-owned players

function defaultSeason() {
  const now = new Date();
  // An NFL season runs September to early February, so Jan–Mar still belong to last year's season.
  return now.getMonth() < 3 ? now.getFullYear() - 1 : now.getFullYear();
}

function parseWeeks(raw, fallback) {
  if (!raw) return fallback;
  const weeks = raw.split(',').map((w) => Number(w.trim()));
  if (weeks.length === 0 || weeks.some((w) => !Number.isInteger(w) || w < 1)) {
    throw new Error(`Invalid week list "${raw}". Use comma-separated week numbers, e.g. 14,15`);
  }
  return weeks;
}

class EspnError extends Error {
  constructor(status, url) {
    super(`ESPN returned HTTP ${status} for ${url}`);
    this.status = status;
  }
}

class BadRequest extends Error {}

// Which league a request is for: the site's default (from env), one a visitor typed in, or none.
function resolveLeague(param) {
  const value = param?.trim() ?? '';
  if (!value) return DEFAULT_LEAGUE_ID ? { id: DEFAULT_LEAGUE_ID, isDefault: true } : null;
  if (value === 'none') return null;
  if (!/^\d{1,12}$/.test(value)) {
    throw new BadRequest("That isn't a league ID. It's the number after leagueId= in an ESPN league URL.");
  }
  return { id: value, isDefault: value === DEFAULT_LEAGUE_ID };
}

// Login cookies only ever go with the default league, never with a league a visitor typed in.
const usesCookies = (league) => Boolean(league?.isDefault && ESPN_S2 && ESPN_SWID);
const leaguePath = (league) => `/segments/0/leagues/${encodeURIComponent(league.id)}`;

// In-memory cache. Locally it lasts as long as the server; on Vercel, as long as a warm instance.
// Searches make the set of requests open-ended, so past a limit the oldest entries are dropped.
const cache = new Map();
const CACHE_MAX_ENTRIES = 300;

async function getJson(url, { headers = {}, ttl = CACHE_MS, fresh = false } = {}) {
  const key = `${url}|${headers['X-Fantasy-Filter'] ?? ''}`;
  const hit = cache.get(key);
  if (!fresh && hit && Date.now() - hit.at < ttl) return hit;

  const res = await fetch(url, {
    headers: { Accept: 'application/json', ...headers },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new EspnError(res.status, url);
  const entry = { at: Date.now(), data: await res.json() };
  cache.delete(key); // re-insert, so the Map's order stays oldest first
  cache.set(key, entry);
  if (cache.size > CACHE_MAX_ENTRIES) cache.delete(cache.keys().next().value);
  return entry;
}

function espnGet(pathAndQuery, { filter, league, ...options } = {}) {
  const headers = {};
  if (filter) headers['X-Fantasy-Filter'] = JSON.stringify(filter);
  if (usesCookies(league)) headers.Cookie = `espn_s2=${ESPN_S2}; SWID=${ESPN_SWID}`;
  return getJson(ESPN_BASE + pathAndQuery, { headers, ...options });
}

async function loadCurrentWeek(fresh) {
  const { data } = await espnGet('', { fresh });
  return data.currentScoringPeriod?.id ?? 1;
}

const range = (from, to) => Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i);

// Weeks to show: past weeks (actual scores), then the current week through the championship.
function weeksFor(currentWeek) {
  const lastWeek = Math.max(...PLAYOFF_WEEKS, ...CHAMPIONSHIP_WEEKS);
  return { pastWeeks: range(1, Math.min(currentWeek - 1, lastWeek)), weeks: range(currentWeek, lastWeek), lastWeek };
}

// Map of NFL team id -> { abbrev, games: { [week]: { opp, home } } }. A week with no game is a bye.
async function loadSchedule(fresh) {
  const { data } = await espnGet('?view=proTeamSchedules_wl', { fresh });
  const proTeams = data.settings?.proTeams ?? [];
  const abbrevById = new Map(proTeams.map((t) => [t.id, t.abbrev]));
  const teams = new Map();
  for (const t of proTeams) {
    if (t.id === 0) continue; // ESPN's "FA" pseudo-team for unsigned players
    const games = {};
    for (const [week, list] of Object.entries(t.proGamesByScoringPeriod ?? {})) {
      const game = list[0];
      if (!game) continue;
      const home = game.homeProTeamId === t.id;
      games[week] = { opp: abbrevById.get(home ? game.awayProTeamId : game.homeProTeamId), home };
    }
    teams.set(t.id, { abbrev: t.abbrev, games });
  }
  return teams;
}

// Map of NFL team id -> { state: 'pre' | 'in' | 'post', detail }. Only used to mark this week's
// finished and live games, so if ESPN's scoreboard is unavailable the table just shows projections.
async function loadGameStates(week, fresh) {
  try {
    const { data } = await getJson(`${SCOREBOARD_URL}?seasontype=2&week=${week}&dates=${SEASON}`, {
      ttl: LIVE_CACHE_MS,
      fresh,
    });
    const states = new Map();
    for (const event of data.events ?? []) {
      const type = event.status?.type ?? {};
      const [clock, period] = (type.shortDetail ?? '').split(' - ');
      const detail = period ? `${period} ${clock}` : clock; // "0:03 - 4th" -> "4th 0:03"
      for (const c of event.competitions?.[0]?.competitors ?? []) {
        states.set(Number(c.team?.id), { state: type.state, detail });
      }
    }
    return states;
  } catch (err) {
    console.warn(`Couldn't load live game status: ${err.message}`);
    return new Map();
  }
}

async function loadLeague(ref, fresh) {
  if (!ref) return null;
  const { data } = await espnGet(`${leaguePath(ref)}?view=mTeam&view=mRoster&view=mSettings`, {
    league: ref,
    fresh,
    ttl: ROSTER_CACHE_MS,
  });
  const settings = data.settings ?? {};
  const teams = (data.teams ?? []).map((t) => {
    const record = t.record?.overall ?? {};
    return {
      id: t.id,
      name: (t.name || [t.location, t.nickname].filter(Boolean).join(' ') || t.abbrev || `Team ${t.id}`).trim(),
      abbrev: t.abbrev,
      wins: record.wins ?? 0,
      losses: record.losses ?? 0,
      ties: record.ties ?? 0,
      pointsFor: record.pointsFor ?? 0,
      seed: t.playoffSeed ?? null,
      playerIds: (t.roster?.entries ?? []).map((r) => r.playerId),
    };
  });
  return {
    ...ref,
    name: settings.name || `League ${ref.id}`,
    teams,
    slotCounts: settings.rosterSettings?.lineupSlotCounts ?? {},
    matchupPeriods: settings.scheduleSettings?.matchupPeriods ?? {},
  };
}

// The league as the page sees it. The default league's ID isn't needed by the page, so it isn't sent.
function leagueSummary(league) {
  const hasDefault = Boolean(DEFAULT_LEAGUE_ID);
  if (!league) return { connected: false, hasDefault };
  return {
    connected: true,
    hasDefault,
    isDefault: league.isDefault,
    id: league.isDefault ? undefined : league.id,
    name: league.name,
    teams: league.teams.map(({ id, name, abbrev }) => ({ id, name, abbrev })),
  };
}

async function loadPlayers({ position, freeAgentsOnly, teamPlayerIds, query, queryTeamIds, currentWeek, weeks, lastWeek, league, fresh }) {
  const { slotIds, limit } = POSITIONS[position];
  const slot = { filterSlotIds: { value: slotIds } };
  const stats = mainStats(currentWeek, lastWeek);
  const segment = league ? leaguePath(league) : `/segments/0/leaguedefaults/${PPR_PRESET}`;
  const fetchWeek = (week, players, ttl) =>
    espnGet(`${segment}?view=kona_player_info&scoringPeriodId=${week}`, { league, fresh, ttl, filter: { players } });

  const main = { ...stats, ...slot, ...BY_OWNERSHIP, limit };
  if (league && freeAgentsOnly) main.filterStatus = { value: ['FREEAGENT', 'WAIVERS'] };
  const requests = [fetchWeek(currentWeek, main, LIVE_CACHE_MS)];
  // A search also reaches past the most-owned players: ESPN's name search (which matches the start of
  // a word), and every player at the position on a team whose abbreviation starts with the search.
  if (query) {
    requests.push(fetchWeek(currentWeek, { ...main, filterName: { value: query }, limit: SEARCH_LIMIT }, LIVE_CACHE_MS));
  }
  if (queryTeamIds.length) {
    requests.push(fetchWeek(currentWeek, { ...main, filterProTeamIds: { value: queryTeamIds }, limit: SEARCH_LIMIT }, LIVE_CACHE_MS));
  }
  // In free-agent mode, also pull the highlighted team's players so they can be compared side by side.
  if (league && freeAgentsOnly && teamPlayerIds.length) {
    const ids = { filterIds: { value: teamPlayerIds } };
    requests.push(fetchWeek(currentWeek, { ...stats, ...slot, ...ids, ...BY_OWNERSHIP, limit: teamPlayerIds.length }, LIVE_CACHE_MS));
  }
  const responses = await Promise.all(requests);
  const seen = new Set();
  const entries = responses
    .flatMap(({ data }) => data.players ?? [])
    .filter((e) => !seen.has(e.id) && seen.add(e.id));
  const at = responses[0].at;

  // The stock-scoring view returns every week at once. A league view only includes projections for
  // the week requested, so fetch the same players for each later week and merge their stats.
  if (!league || entries.length === 0) return { entries, at };

  const ids = entries.map((e) => e.id);
  const later = await Promise.all(
    weeks
      .filter((w) => w !== currentWeek)
      .map((w) =>
        fetchWeek(w, { ...PROJECTIONS_ONLY, filterIds: { value: ids }, ...BY_OWNERSHIP, limit: ids.length }, CACHE_MS),
      ),
  );
  const extraStats = new Map();
  for (const { data } of later) {
    for (const e of data.players ?? []) {
      extraStats.set(e.id, [...(extraStats.get(e.id) ?? []), ...(e.player?.stats ?? [])]);
    }
  }
  // Build new objects rather than appending to the cached responses.
  const merged = entries.map((e) => ({
    ...e,
    player: { ...e.player, stats: [...(e.player.stats ?? []), ...(extraStats.get(e.id) ?? [])] },
  }));
  return { entries: merged, at };
}

// League views already apply the league's own scoring. Without a league we read ESPN's full-PPR
// preset, so take off half a point per catch to get half-PPR.
function points(stat, league) {
  if (league) return stat.appliedTotal;
  return stat.appliedTotal - 0.5 * (stat.stats?.[RECEPTIONS_STAT] ?? 0);
}

function toPlayerRow(entry, { pastWeeks, weeks, currentWeek, schedule, gameStates, league }) {
  const p = entry.player;
  const team = schedule.get(p.proTeamId);

  const projections = new Map();
  const actuals = new Map();
  let season = null;
  for (const s of p.stats ?? []) {
    if (s.seasonId !== SEASON) continue;
    if (s.statSplitTypeId === WEEKLY) {
      (s.statSourceId === PROJECTED ? projections : actuals).set(s.scoringPeriodId, s);
    } else if (s.statSplitTypeId === SEASON_TOTAL && s.statSourceId === ACTUAL && s.scoringPeriodId === 0) {
      season = s;
    }
  }

  const byWeek = {};
  for (const week of pastWeeks) {
    const stat = actuals.get(week);
    // The team they played for that week, in case they've changed teams since.
    const game = (schedule.get(stat?.proTeamId) ?? team).games[week];
    // No stat line means they didn't play (injured, inactive, or not yet signed).
    byWeek[week] = game ? { actual: stat ? points(stat, league) : null, opp: game.opp, home: game.home } : { bye: true };
  }
  for (const week of weeks) {
    const game = team.games[week];
    if (!game) {
      byWeek[week] = { bye: true };
      continue;
    }
    const stat = projections.get(week);
    // Unrounded: the page rounds once for display, matching ESPN (rounding twice turns 8.645 into 8.7).
    const cell = { proj: stat ? points(stat, league) : null, opp: game.opp, home: game.home };
    const live = week === currentWeek ? gameStates.get(p.proTeamId) : null;
    if (live && live.state !== 'pre') {
      const actual = actuals.get(week);
      cell.status = live.state === 'post' ? 'final' : 'live';
      cell.actual = actual ? points(actual, league) : 0;
      if (cell.status === 'live') cell.detail = live.detail;
    }
    byWeek[week] = cell;
  }

  const gamesPlayed = season?.stats?.[GAMES_PLAYED_STAT] ?? 0;
  const onTeamId = league && entry.onTeamId ? entry.onTeamId : null;
  return {
    id: p.id,
    name: p.fullName,
    pos: POSITION_LABELS[p.defaultPositionId] ?? null,
    team: team.abbrev,
    injury: p.injuryStatus && p.injuryStatus !== 'ACTIVE' ? p.injuryStatus : null,
    percOwned: Math.round((p.ownership?.percentOwned ?? 0) * 10) / 10,
    avg: gamesPlayed ? points(season, league) / gamesPlayed : null,
    gamesPlayed,
    status: league ? entry.status : null, // FREEAGENT | WAIVERS | ONTEAM
    onTeamId,
    rosteredBy: onTeamId ? league.teams.find((t) => t.id === onTeamId)?.name ?? `Team ${onTeamId}` : null,
    weeks: byWeek,
  };
}

const rounds = () => [
  { label: 'Playoffs', weeks: PLAYOFF_WEEKS },
  { label: 'Championship', weeks: CHAMPIONSHIP_WEEKS },
];

async function getPlayers({ position, freeAgentsOnly, teamId, query, league: ref, fresh }) {
  const [currentWeek, schedule, league] = await Promise.all([
    loadCurrentWeek(fresh),
    loadSchedule(fresh),
    loadLeague(ref, fresh),
  ]);
  const { pastWeeks, weeks, lastWeek } = weeksFor(currentWeek);
  const teamPlayerIds = league?.teams.find((t) => t.id === teamId)?.playerIds ?? [];
  const queryTeamIds = query
    ? [...schedule].filter(([, t]) => t.abbrev.toLowerCase().startsWith(query)).map(([id]) => id)
    : [];
  const [{ entries, at }, gameStates] = await Promise.all([
    loadPlayers({ position, freeAgentsOnly, teamPlayerIds, query, queryTeamIds, currentWeek, weeks, lastWeek, league, fresh }),
    loadGameStates(currentWeek, fresh),
  ]);
  const rows = entries
    .filter((e) => schedule.has(e.player?.proTeamId))
    .map((e) => toPlayerRow(e, { pastWeeks, weeks, currentWeek, schedule, gameStates, league }));

  return {
    season: SEASON,
    position,
    currentWeek,
    pastWeeks,
    weeks,
    rounds: rounds(),
    league: leagueSummary(league),
    freeAgentsOnly: Boolean(league && freeAgentsOnly),
    fetchedAt: new Date(at).toISOString(),
    rows,
  };
}

// The most points a roster can be projected to score, filling each lineup slot with the
// highest-projected eligible player not already used.
function bestLineupPoints(players, slotCounts) {
  const slots = Object.entries(slotCounts)
    .flatMap(([slot, count]) => (BENCH_SLOTS.has(Number(slot)) ? [] : Array(count).fill(Number(slot))))
    .sort((a, b) => (SLOT_BREADTH[a] ?? 1) - (SLOT_BREADTH[b] ?? 1));
  const used = new Set();
  let total = 0;
  for (const slot of slots) {
    let best = null;
    for (const p of players) {
      if (!used.has(p.id) && p.slots.includes(slot) && (!best || p.points > best.points)) best = p;
    }
    if (best) {
      used.add(best.id);
      total += best.points;
    }
  }
  return total;
}

// Map of fantasy team id -> best-lineup projected points for one week, from current rosters.
async function loadBestLineups(league, week, fresh) {
  const { data } = await espnGet(`${leaguePath(league)}?view=mRoster&scoringPeriodId=${week}`, { league, fresh });
  const totals = new Map();
  for (const team of data.teams ?? []) {
    const players = (team.roster?.entries ?? []).map((entry) => {
      const p = entry.playerPoolEntry?.player ?? {};
      const stat = (p.stats ?? []).find(
        (s) => s.seasonId === SEASON && s.statSourceId === PROJECTED && s.statSplitTypeId === WEEKLY && s.scoringPeriodId === week,
      );
      return { id: entry.playerId, slots: p.eligibleSlots ?? [], points: stat?.appliedTotal ?? 0 };
    });
    totals.set(team.id, bestLineupPoints(players, league.slotCounts));
  }
  return totals;
}

async function loadMatchups(league, week, fresh) {
  const { data, at } = await espnGet(`${leaguePath(league)}?view=mMatchupScore&view=mScoreboard&scoringPeriodId=${week}`, {
    league,
    fresh,
    ttl: LIVE_CACHE_MS,
  });
  return { schedule: data.schedule ?? [], at };
}

async function getTeams({ league: ref, fresh }) {
  const [currentWeek, league] = await Promise.all([loadCurrentWeek(fresh), loadLeague(ref, fresh)]);
  const { pastWeeks, weeks } = weeksFor(currentWeek);
  const base = { season: SEASON, currentWeek, pastWeeks, weeks, rounds: rounds(), league: leagueSummary(league) };
  if (!league) return { ...base, fetchedAt: new Date().toISOString(), rows: [] };

  const [{ schedule, at }, gameStates, lineups] = await Promise.all([
    loadMatchups(league, currentWeek, fresh),
    loadGameStates(currentWeek, fresh),
    Promise.all(weeks.map((w) => loadBestLineups(league, w, fresh))),
  ]);

  const periodOfWeek = new Map();
  for (const [period, scoringPeriods] of Object.entries(league.matchupPeriods)) {
    for (const w of scoringPeriods) periodOfWeek.set(w, Number(period));
  }
  const states = [...gameStates.values()].map((s) => s.state);
  const weekStarted = states.some((s) => s !== 'pre');
  const weekOver = states.length > 0 && states.every((s) => s === 'post');
  const abbrevOf = new Map(league.teams.map((t) => [t.id, t.abbrev]));

  // A team's side of its matchup in a given week, its opponent's side, and the period's scoring weeks.
  function matchupFor(teamId, week) {
    const period = periodOfWeek.get(week);
    const matchup = schedule.find((m) => m.matchupPeriodId === period && (m.home?.teamId === teamId || m.away?.teamId === teamId));
    const isHome = matchup?.home?.teamId === teamId;
    return {
      matchup,
      side: matchup && (isHome ? matchup.home : matchup.away),
      other: matchup && (isHome ? matchup.away : matchup.home),
      result: { HOME: isHome ? 'W' : 'L', AWAY: isHome ? 'L' : 'W', TIE: 'T' }[matchup?.winner] ?? null,
      periodWeeks: league.matchupPeriods[period] ?? [week],
    };
  }

  const rows = league.teams.map((team) => {
    const byWeek = {};
    for (const week of pastWeeks) {
      const { side, other, result, periodWeeks } = matchupFor(team.id, week);
      byWeek[week] = {
        actual: side?.pointsByScoringPeriod?.[week] ?? (periodWeeks.length === 1 ? side?.totalPoints : null) ?? null,
        opp: other ? abbrevOf.get(other.teamId) ?? null : null,
        home: true,
        // A two-week matchup is decided in its last week.
        result: week === Math.max(...periodWeeks) ? result : null,
      };
    }
    weeks.forEach((week, i) => {
      const { side, other, periodWeeks } = matchupFor(team.id, week);
      const cell = { proj: lineups[i].get(team.id) ?? null, opp: other ? abbrevOf.get(other.teamId) ?? null : null, home: true };

      // For this week's matchup, use ESPN's own numbers: projected final, then points so far once games
      // start. Two-week playoff matchups report both weeks combined, so those keep the lineup projection.
      if (week === currentWeek && side && periodWeeks.length === 1 && side.totalProjectedPointsLive != null) {
        cell.proj = side.totalProjectedPointsLive;
        if (weekStarted) {
          cell.status = weekOver ? 'final' : 'live';
          cell.actual = side.totalPointsLive ?? side.totalPoints ?? 0;
          if (!weekOver) cell.detail = `${cell.proj.toFixed(1)} proj`;
        }
      }
      byWeek[week] = cell;
    });

    const gamesPlayed = team.wins + team.losses + team.ties;
    return {
      id: team.id,
      name: team.name,
      abbrev: team.abbrev,
      record: `${team.wins}-${team.losses}${team.ties ? `-${team.ties}` : ''}`,
      seed: team.seed,
      avg: gamesPlayed ? team.pointsFor / gamesPlayed : null,
      gamesPlayed,
      onTeamId: team.id,
      weeks: byWeek,
    };
  });

  return { ...base, fetchedAt: new Date(at).toISOString(), rows };
}

function explain(err, league) {
  if (err instanceof EspnError) {
    if (league && (err.status === 401 || err.status === 403)) {
      return league.isDefault
        ? "ESPN refused access to the default league. Its login cookies (ESPN_S2, ESPN_SWID) may be missing or expired; see README."
        : `ESPN won't share league ${league.id}. Check the ID; if it's right, the league is private, and only public ESPN leagues can be opened here.`;
    }
    if (league && err.status === 404) {
      return league.isDefault
        ? `ESPN couldn't find the default league for the ${SEASON} season. Check ESPN_LEAGUE_ID.`
        : `ESPN couldn't find league ${league.id} for the ${SEASON} season.`;
    }
    return `ESPN request failed (HTTP ${err.status}). Try again in a minute.`;
  }
  if (err.name === 'TimeoutError') return 'ESPN took too long to respond. Try again.';
  return `Something went wrong: ${err.message}`;
}

// Runs a request and returns { status, body } for either the local server or a Vercel Function.
async function respond(searchParams, load) {
  let league = null;
  try {
    league = resolveLeague(searchParams.get('league'));
    return { status: 200, body: await load(league) };
  } catch (err) {
    if (err instanceof BadRequest) return { status: 400, body: { error: err.message } };
    console.error(err);
    return { status: err instanceof EspnError ? 502 : 500, body: { error: explain(err, league) } };
  }
}

// GET /api/players?pos=DST&scope=fa|all&team=<id>&q=<search>&league=<id|none>&refresh=1
export function handlePlayers(searchParams) {
  const position = (searchParams.get('pos') || 'DST').toUpperCase();
  if (!POSITIONS[position]) return { status: 400, body: { error: `Unknown position "${position}".` } };
  return respond(searchParams, (league) =>
    getPlayers({
      position,
      freeAgentsOnly: searchParams.get('scope') === 'fa',
      teamId: Number(searchParams.get('team')) || null,
      // The page sends searches already tidied this way; doing it here too keeps the cache keys consistent.
      query: (searchParams.get('q') ?? '').trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 40),
      league,
      fresh: searchParams.has('refresh'),
    }),
  );
}

// GET /api/teams?league=<id|none>&refresh=1
export function handleTeams(searchParams) {
  return respond(searchParams, (league) => getTeams({ league, fresh: searchParams.has('refresh') }));
}

export function setupSummary() {
  return DEFAULT_LEAGUE_ID
    ? `Default league ${DEFAULT_LEAGUE_ID} (${SEASON}), ${ESPN_S2 && ESPN_SWID ? 'with' : 'without'} ESPN login cookies`
    : `No ESPN_LEAGUE_ID set: no default league (${SEASON})`;
}
