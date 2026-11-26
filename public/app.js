const TEAM_KEY = 'stash-planner.team';

const state = { pos: 'DST', scope: 'all', team: readSavedTeam(), sort: null, dir: -1, query: '', data: null };

// Views that mix positions show each player's position next to their name.
const MIXED_POSITIONS = new Set(['ALL', 'FLEX']);
const NOUNS = { ALL: 'players', FLEX: 'flex players', DST: 'defenses' };
let requestId = 0;

const $ = (sel) => document.querySelector(sel);
const grid = $('#grid');

const INJURY_LABELS = {
  QUESTIONABLE: 'Q',
  DOUBTFUL: 'D',
  OUT: 'Out',
  INJURY_RESERVE: 'IR',
  SUSPENSION: 'Susp',
};

// The highlighted team is a per-browser preference; the page works the same if storage is unavailable.
function readSavedTeam() {
  try {
    return localStorage.getItem(TEAM_KEY) || '';
  } catch {
    return '';
  }
}

function saveTeam(team) {
  try {
    if (team) localStorage.setItem(TEAM_KEY, team);
    else localStorage.removeItem(TEAM_KEY);
  } catch {
    // Not remembered across visits, which is fine.
  }
}

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value == null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'style') node.style.cssText = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? '' : value);
  }
  node.append(...children.flat().filter((c) => c != null && c !== false));
  return node;
}

const fmt = (n) => (n == null ? '–' : n.toFixed(1));

function setStatus(text, isError = false) {
  const status = $('#status');
  status.textContent = text;
  status.classList.toggle('error', isError);
}

async function load({ refresh = false } = {}) {
  const id = ++requestId;
  setStatus('Loading projections from ESPN…');
  grid.classList.add('loading');
  const params = new URLSearchParams({ pos: state.pos, scope: state.scope });
  if (state.team) params.set('team', state.team);
  if (refresh) params.set('refresh', '1');
  try {
    const res = await fetch(`/api/projections?${params}`);
    const body = await res.json();
    if (id !== requestId) return; // a newer request has started
    if (!res.ok) throw new Error(body.error || `Request failed (HTTP ${res.status})`);
    state.data = body;
    if (!sortKeys(body).has(state.sort)) {
      state.sort = defaultSort(body);
      state.dir = -1;
    }
    render();
  } catch (err) {
    if (id !== requestId) return;
    setStatus(err.message, true);
  } finally {
    if (id === requestId) grid.classList.remove('loading');
  }
}

// Week columns grouped into regular season / playoff rounds, limited to weeks still to come.
function groups(data) {
  const shown = new Set(data.weeks);
  const roundWeeks = new Set(data.rounds.flatMap((r) => r.weeks));
  const result = [];
  const regular = data.weeks.filter((w) => !roundWeeks.has(w));
  if (regular.length) result.push({ label: 'Regular season', weeks: regular, total: null });
  for (const round of data.rounds) {
    const weeks = round.weeks.filter((w) => shown.has(w));
    if (weeks.length) result.push({ label: round.label, weeks, total: `total:${round.label}`, round: true });
  }
  return result;
}

function sortKeys(data) {
  const keys = new Set(['name', 'avg']);
  for (const g of groups(data)) {
    g.weeks.forEach((w) => keys.add(`week:${w}`));
    if (g.total) keys.add(g.total);
  }
  return keys;
}

function defaultSort(data) {
  const gs = groups(data);
  return gs.find((g) => g.total)?.total ?? (data.weeks.length ? `week:${data.weeks[0]}` : 'name');
}

// What a week cell shows: the real score once the game has started, otherwise the projection.
function shownPoints(cell) {
  if (!cell || cell.bye) return null;
  return cell.actual ?? cell.proj ?? null;
}

// What a week adds to a round total: the final score once the game is over, otherwise the projection.
function totalPoints(cell) {
  if (!cell || cell.bye) return 0;
  return cell.status === 'final' ? cell.actual : cell.proj ?? 0;
}

function groupTotal(player, weeks) {
  return weeks.reduce((sum, w) => sum + totalPoints(player.weeks[w]), 0);
}

function sortValue(player, key, data) {
  if (key === 'name') return player.name;
  if (key === 'avg') return player.avg;
  if (key.startsWith('week:')) return shownPoints(player.weeks[key.slice(5)]);
  const label = key.slice(6);
  const round = groups(data).find((g) => g.label === label);
  return round ? groupTotal(player, round.weeks) : 0;
}

const isMine = (player) => Boolean(state.team) && player.onTeamId === Number(state.team);

function visiblePlayers(data) {
  const q = state.query.trim().toLowerCase();
  const players = q
    ? data.players.filter((p) => p.name.toLowerCase().includes(q) || p.team.toLowerCase().includes(q))
    : data.players.slice();
  // state.dir: 1 = ascending, -1 = descending. Ties go to the more-owned player.
  players.sort((a, b) => {
    const va = sortValue(a, state.sort, data);
    const vb = sortValue(b, state.sort, data);
    // Byes and missing values stay at the bottom whichever way the column is sorted.
    if (va == null || vb == null) {
      if (va == null && vb == null) return b.percOwned - a.percOwned;
      return va == null ? 1 : -1;
    }
    const cmp = typeof va === 'string' ? va.localeCompare(vb) : va - vb;
    return cmp * state.dir || b.percOwned - a.percOwned;
  });
  return players;
}

// Shade each column from its own low to high, so the best matchups in a week stand out.
function heatScale(values) {
  const nums = values.filter((v) => Number.isFinite(v));
  const min = Math.min(...nums);
  const max = Math.max(...nums);
  return (v) => {
    if (!Number.isFinite(v) || max === min) return 0;
    return (v - min) / (max - min);
  };
}

function heatStyle(t) {
  const pct = Math.round(t * t * 55);
  return pct > 0 ? `background: color-mix(in oklab, var(--heat) ${pct}%, transparent)` : null;
}

const firstDirection = (key) => (key === 'name' ? 1 : -1);

function ariaSort(key) {
  if (state.sort !== key) return null;
  return state.dir === -1 ? 'descending' : 'ascending';
}

// Every header gets an arrow: faint until active, showing which way a click will sort.
function sortButton(key, label, ariaLabel = label) {
  const active = state.sort === key;
  const dir = active ? state.dir : firstDirection(key);
  return el(
    'button',
    {
      type: 'button',
      class: `sort${active ? ' active' : ''}`,
      'aria-label': `Sort by ${ariaLabel}`,
      onclick: () => {
        if (state.sort === key) state.dir = -state.dir;
        else {
          state.sort = key;
          state.dir = firstDirection(key);
        }
        render();
      },
    },
    label,
    el('span', { class: 'arrow', 'aria-hidden': 'true' }, dir === -1 ? '▼' : '▲'),
  );
}

function nameCell(p, showPosition) {
  const meta = [
    showPosition && p.pos ? el('span', { class: 'pos' }, p.pos) : null,
    el('span', {}, p.team),
    el('span', {}, `${p.percOwned}% owned`),
  ];
  if (p.injury) meta.push(el('span', { class: 'tag warn', title: p.injury }, INJURY_LABELS[p.injury] ?? p.injury));
  if (p.status === 'WAIVERS') meta.push(el('span', { class: 'tag' }, 'Waivers'));
  if (p.rosteredBy) meta.push(el('span', { class: 'tag rostered' }, `On ${p.rosteredBy}`));
  return el(
    'th',
    { scope: 'row', class: `name${isMine(p) ? ' mine' : ''}` },
    el('span', { class: 'pname' }, p.name),
    el('span', { class: 'meta' }, meta),
  );
}

function avgCell(p) {
  const games = `${p.gamesPlayed} game${p.gamesPlayed === 1 ? '' : 's'}`;
  return el(
    'td',
    { class: 'avg', title: p.avg == null ? 'No games played this season' : `${fmt(p.avg)} points per game over ${games}` },
    el('span', { class: 'pts' }, fmt(p.avg)),
    el('span', { class: 'opp' }, p.gamesPlayed ? games : 'no games'),
  );
}

function weekCell(cell, heat, roundStart) {
  const cls = ['wk', roundStart ? 'round-start' : ''];
  if (!cell || cell.bye) return el('td', { class: [...cls, 'bye'].join(' ') }, el('span', { class: 'pts' }, 'BYE'));
  const matchup = `${cell.home ? 'vs' : '@'} ${cell.opp}`;
  if (cell.status) {
    const live = cell.status === 'live';
    return el(
      'td',
      { class: [...cls, cell.status].join(' '), title: `${live ? 'In progress' : 'Final'} ${matchup} · projected ${fmt(cell.proj)}` },
      el('span', { class: 'pts' }, fmt(cell.actual)),
      el('span', { class: 'opp' }, live ? [el('span', { class: 'dot', 'aria-hidden': 'true' }), cell.detail] : `Final · ${matchup}`),
    );
  }
  return el(
    'td',
    { class: cls.join(' '), style: heatStyle(heat) },
    el('span', { class: 'pts' }, fmt(cell.proj)),
    el('span', { class: 'opp' }, matchup),
  );
}

function renderTeamSelect(data) {
  const select = $('#team');
  const teams = data.league.connected ? data.league.teams : [];
  select.hidden = teams.length === 0;
  if (state.team && !teams.some((t) => String(t.id) === state.team)) {
    state.team = '';
    saveTeam('');
  }
  select.replaceChildren(
    el('option', { value: '' }, 'Highlight a team…'),
    ...teams.map((t) => el('option', { value: t.id }, t.name)),
  );
  select.value = state.team;
}

function renderLegend(data, selectedTeam) {
  const live = data.players.some((p) => Object.values(p.weeks).some((c) => c.status === 'live'));
  const final = data.players.some((p) => Object.values(p.weeks).some((c) => c.status === 'final'));
  const keys = [
    final && el('span', { class: 'key' }, el('span', { class: 'swatch final' }), 'Final score'),
    live && el('span', { class: 'key' }, el('span', { class: 'dot' }), 'Live score'),
    selectedTeam && el('span', { class: 'key' }, el('span', { class: 'swatch mine' }), selectedTeam.name),
  ];
  $('#legend').replaceChildren(...keys.filter(Boolean));
}

function render() {
  const data = state.data;
  if (!data) return;

  $('#league-line').textContent = data.league.connected
    ? `${data.league.name} · your league's scoring · ${data.season} season, week ${data.currentWeek}`
    : `Not connected to a league · ESPN default half-PPR scoring · ${data.season} season, week ${data.currentWeek}`;

  const scopeGroup = $('#scope');
  scopeGroup.classList.toggle('disabled', !data.league.connected);
  scopeGroup.title = data.league.connected ? '' : 'Set ESPN_LEAGUE_ID in .env to see which players are free agents in your league';
  scopeGroup.querySelectorAll('button').forEach((b) => {
    b.disabled = !data.league.connected;
    // Without a league every player is listed, so show that rather than the "Free agents" default.
    if (!data.league.connected) b.setAttribute('aria-pressed', String(b.dataset.scope === 'all'));
  });

  renderTeamSelect(data);
  const selectedTeam = data.league.connected ? data.league.teams.find((t) => String(t.id) === state.team) : null;
  renderLegend(data, selectedTeam);

  const gs = groups(data);
  const players = visiblePlayers(data);

  if (!gs.length) {
    grid.replaceChildren();
    setStatus(`Week ${data.currentWeek} is past the championship weeks; nothing left to stash for.`);
    return;
  }

  const columns = []; // { key, week?, weeks?, total?, roundStart, group }
  for (const g of gs) {
    g.weeks.forEach((w, i) => columns.push({ key: `week:${w}`, week: w, roundStart: g.round && i === 0, group: g }));
    if (g.total) columns.push({ key: g.total, weeks: g.weeks, total: true, group: g });
  }

  // Week shading compares projections only; finished and live games get their own colors.
  const scales = new Map(
    columns.map((c) => {
      const values = players.map((p) => {
        if (c.total) return groupTotal(p, c.weeks);
        const cell = p.weeks[c.week];
        return cell && !cell.bye && !cell.status ? cell.proj : NaN;
      });
      return [c.key, heatScale(values)];
    }),
  );

  const groupRow = el(
    'tr',
    { class: 'groups' },
    el(
      'th',
      { rowspan: 2, class: 'name corner', scope: 'col', 'aria-sort': ariaSort('name') },
      sortButton('name', data.position === 'DST' ? 'Defense' : 'Player'),
    ),
    el(
      'th',
      { rowspan: 2, class: 'avg', scope: 'col', 'aria-sort': ariaSort('avg'), title: 'Season average points per game' },
      sortButton('avg', 'Avg', 'season average'),
    ),
    gs.map((g) =>
      el(
        'th',
        { colspan: g.weeks.length + (g.total ? 1 : 0), scope: 'colgroup', class: g.round ? 'round round-start' : '' },
        g.round ? `${g.label} · Wk ${g.weeks.join('–')}` : g.label,
      ),
    ),
  );

  const weekRow = el(
    'tr',
    { class: 'weeks' },
    columns.map((c) =>
      el(
        'th',
        {
          scope: 'col',
          class: [c.total ? 'total' : 'wk', c.group.round ? 'round' : '', c.roundStart ? 'round-start' : ''].join(' '),
          'aria-sort': ariaSort(c.key),
        },
        c.total ? sortButton(c.key, 'Total', `${c.group.label} total`) : sortButton(c.key, `Wk ${c.week}`, `week ${c.week}`),
      ),
    ),
  );

  const body = players.map((p) =>
    el(
      'tr',
      { class: p.rosteredBy && !isMine(p) ? 'is-rostered' : '' },
      nameCell(p, MIXED_POSITIONS.has(data.position)),
      avgCell(p),
      columns.map((c) => {
        if (c.total) {
          const total = groupTotal(p, c.weeks);
          return el('td', { class: 'total', style: heatStyle(scales.get(c.key)(total)) }, el('span', { class: 'pts' }, fmt(total)));
        }
        const cell = p.weeks[c.week];
        return weekCell(cell, scales.get(c.key)(cell?.proj), c.roundStart);
      }),
    ),
  );

  grid.replaceChildren(el('thead', {}, groupRow, weekRow), el('tbody', {}, body));

  const noun = NOUNS[data.position] ?? `${data.position}s`;
  const which = data.freeAgentsOnly ? `free-agent ${noun}` : noun;
  const filtered = state.query ? ` matching "${state.query}"` : '';
  const mine = data.freeAgentsOnly && selectedTeam ? players.filter(isMine).length : 0;
  const count = players.length - mine;
  const time = new Date(data.fetchedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  setStatus(
    players.length
      ? `${count} ${which}${filtered}${mine ? ` + ${mine} on ${selectedTeam.name}` : ''} · ESPN data from ${time}`
      : `No ${which}${filtered}.`,
  );
}

function wireSegmented(container, attr, onPick) {
  container.addEventListener('click', (e) => {
    const button = e.target.closest(`button[${attr}]`);
    if (!button || button.disabled) return;
    container.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b === button)));
    onPick(button.getAttribute(attr));
  });
}

wireSegmented($('#positions'), 'data-pos', (pos) => {
  state.pos = pos;
  load();
});
wireSegmented($('#scope'), 'data-scope', (scope) => {
  state.scope = scope;
  load();
});
$('#team').addEventListener('change', (e) => {
  state.team = e.target.value;
  saveTeam(state.team);
  // The free-agent view has to fetch the team's players; the all-players view already has them.
  if (state.scope === 'fa') load();
  else render();
});
$('#search').addEventListener('input', (e) => {
  state.query = e.target.value;
  render();
});
$('#refresh').addEventListener('click', () => load({ refresh: true }));

load();
