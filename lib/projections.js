// ESPN data loading shared by the local server (server.js) and the Vercel Function (api/projections.js).
// Settings come from environment variables, read when this module loads.

const env = (name) => process.env[name]?.trim() || undefined;

const SEASON = Number(env('SEASON')) || defaultSeason();
const LEAGUE_ID = env('ESPN_LEAGUE_ID');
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
const PPR_PRESET = 3; // ESPN's stock full-PPR scoring preset, used when no league is connected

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

// Later weeks only need projections. The current week also needs actual points (for finished and
// live games) and season totals (for the per-game average).
const PROJECTIONS_ONLY = {
  filterStatsForSourceIds: { value: [PROJECTED] },
  filterStatsForSplitTypeIds: { value: [WEEKLY] },
};
const PROJECTIONS_AND_ACTUALS = {
  filterStatsForSourceIds: { value: [ACTUAL, PROJECTED] },
  filterStatsForSplitTypeIds: { value: [SEASON_TOTAL, WEEKLY] },
};
const BY_OWNERSHIP = { sortPercOwned: { sortPriority: 1, sortAsc: false } }; // ESPN rejects a limit without a sort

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

// In-memory cache. Locally it lasts as long as the server; on Vercel, as long as a warm instance.
const cache = new Map();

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
  cache.set(key, entry);
  return entry;
}

function espnGet(pathAndQuery, { filter, auth = false, ...options } = {}) {
  const headers = {};
  if (filter) headers['X-Fantasy-Filter'] = JSON.stringify(filter);
  if (auth && ESPN_S2 && ESPN_SWID) headers.Cookie = `espn_s2=${ESPN_S2}; SWID=${ESPN_SWID}`;
  return getJson(ESPN_BASE + pathAndQuery, { headers, ...options });
}

async function loadCurrentWeek(fresh) {
  const { data } = await espnGet('', { fresh });
  return data.currentScoringPeriod?.id ?? 1;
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

async function loadLeague(fresh) {
  if (!LEAGUE_ID) return null;
  const { data } = await espnGet(
    `/segments/0/leagues/${encodeURIComponent(LEAGUE_ID)}?view=mTeam&view=mRoster&view=mSettings`,
    { auth: true, fresh, ttl: ROSTER_CACHE_MS },
  );
  const teams = (data.teams ?? []).map((t) => ({
    id: t.id,
    name: (t.name || [t.location, t.nickname].filter(Boolean).join(' ') || t.abbrev || `Team ${t.id}`).trim(),
    abbrev: t.abbrev,
    playerIds: (t.roster?.entries ?? []).map((r) => r.playerId),
  }));
  return { name: data.settings?.name || `League ${LEAGUE_ID}`, teams };
}

async function loadPlayers({ position, freeAgentsOnly, teamPlayerIds, currentWeek, weeks, league, fresh }) {
  const { slotIds, limit } = POSITIONS[position];
  const slot = { filterSlotIds: { value: slotIds } };
  const segment = league ? `leagues/${encodeURIComponent(LEAGUE_ID)}` : `leaguedefaults/${PPR_PRESET}`;
  const fetchWeek = (week, players, ttl) =>
    espnGet(`/segments/0/${segment}?view=kona_player_info&scoringPeriodId=${week}`, {
      auth: Boolean(league),
      fresh,
      ttl,
      filter: { players },
    });

  const main = { ...PROJECTIONS_AND_ACTUALS, ...slot, ...BY_OWNERSHIP, limit };
  if (league && freeAgentsOnly) main.filterStatus = { value: ['FREEAGENT', 'WAIVERS'] };
  const requests = [fetchWeek(currentWeek, main, LIVE_CACHE_MS)];
  // In free-agent mode, also pull the highlighted team's players so they can be compared side by side.
  if (league && freeAgentsOnly && teamPlayerIds.length) {
    const ids = { filterIds: { value: teamPlayerIds } };
    requests.push(
      fetchWeek(currentWeek, { ...PROJECTIONS_AND_ACTUALS, ...slot, ...ids, ...BY_OWNERSHIP, limit: teamPlayerIds.length }, LIVE_CACHE_MS),
    );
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

function toRow(entry, { weeks, currentWeek, schedule, gameStates, league }) {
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

async function getProjections({ position, freeAgentsOnly, teamId, fresh }) {
  const [currentWeek, schedule, league] = await Promise.all([
    loadCurrentWeek(fresh),
    loadSchedule(fresh),
    loadLeague(fresh),
  ]);
  const lastWeek = Math.max(...PLAYOFF_WEEKS, ...CHAMPIONSHIP_WEEKS);
  const weeks = [];
  for (let w = currentWeek; w <= lastWeek; w++) weeks.push(w);

  const teamPlayerIds = league?.teams.find((t) => t.id === teamId)?.playerIds ?? [];
  const [{ entries, at }, gameStates] = await Promise.all([
    loadPlayers({ position, freeAgentsOnly, teamPlayerIds, currentWeek, weeks, league, fresh }),
    loadGameStates(currentWeek, fresh),
  ]);
  const players = entries
    .filter((e) => schedule.has(e.player?.proTeamId))
    .map((e) => toRow(e, { weeks, currentWeek, schedule, gameStates, league }));

  return {
    season: SEASON,
    position,
    currentWeek,
    weeks,
    rounds: [
      { label: 'Playoffs', weeks: PLAYOFF_WEEKS },
      { label: 'Championship', weeks: CHAMPIONSHIP_WEEKS },
    ],
    league: league
      ? { connected: true, name: league.name, teams: league.teams.map(({ playerIds, ...team }) => team) }
      : { connected: false },
    freeAgentsOnly: Boolean(league && freeAgentsOnly),
    fetchedAt: new Date(at).toISOString(),
    players,
  };
}

function explain(err) {
  if (err instanceof EspnError) {
    if (LEAGUE_ID && (err.status === 401 || err.status === 403)) {
      return `ESPN refused access to league ${LEAGUE_ID}. It's probably private: set ESPN_S2 and ESPN_SWID (see README).`;
    }
    if (LEAGUE_ID && err.status === 404) {
      return `ESPN couldn't find league ${LEAGUE_ID} for the ${SEASON} season. Check ESPN_LEAGUE_ID.`;
    }
    return `ESPN request failed (HTTP ${err.status}). Try again in a minute.`;
  }
  if (err.name === 'TimeoutError') return 'ESPN took too long to respond. Try again.';
  return `Something went wrong: ${err.message}`;
}

// Handles GET /api/projections?pos=DST&scope=fa|all&team=<id>&refresh=1 and returns { status, body }.
export async function handleProjections(searchParams) {
  const position = (searchParams.get('pos') || 'DST').toUpperCase();
  if (!POSITIONS[position]) return { status: 400, body: { error: `Unknown position "${position}".` } };
  try {
    const body = await getProjections({
      position,
      freeAgentsOnly: searchParams.get('scope') !== 'all',
      teamId: Number(searchParams.get('team')) || null,
      fresh: searchParams.has('refresh'),
    });
    return { status: 200, body };
  } catch (err) {
    console.error(err);
    return { status: err instanceof EspnError ? 502 : 500, body: { error: explain(err) } };
  }
}

export function setupSummary() {
  return LEAGUE_ID
    ? `League ${LEAGUE_ID} (${SEASON}), ${ESPN_S2 && ESPN_SWID ? 'with' : 'without'} ESPN login cookies`
    : `No ESPN_LEAGUE_ID set: showing all players with ESPN's default half-PPR scoring (${SEASON})`;
}
