// Players page: weekly projections for players, filtered by position and availability.
import { el } from './dom.js';
import { ensureSort, renderTable, sortRows } from './table.js';

const POSITIONS = [
  ['ALL', 'ALL'],
  ['QB', 'QB'],
  ['RB', 'RB'],
  ['WR', 'WR'],
  ['TE', 'TE'],
  ['FLEX', 'FLEX', 'RB, WR and TE'],
  ['DST', 'D/ST'],
  ['K', 'K'],
];
// Views that mix positions show each player's position next to their name.
const MIXED_POSITIONS = new Set(['ALL', 'FLEX']);
const NOUNS = { ALL: 'players', FLEX: 'flex players', DST: 'defenses' };

const INJURY_LABELS = {
  QUESTIONABLE: 'Q',
  DOUBTFUL: 'D',
  OUT: 'Out',
  INJURY_RESERVE: 'IR',
  SUSPENSION: 'Susp',
};

// Searches are lowercase with single spaces, as ESPN's name filter expects. One letter isn't sent to ESPN.
function searchTerm(text) {
  const q = text.trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 40);
  return q.length >= 2 ? q : '';
}

// Matches the way ESPN's search does, so the instant filter and ESPN's results agree: the start of any
// word in the name ("jeff" finds Van Jefferson, "st. b" finds Amon-Ra St. Brown), or the start of the
// team's abbreviation ("ws" finds Washington).
function matchesSearch(p, q) {
  if (p.team.toLowerCase().startsWith(q)) return true;
  const name = p.name.toLowerCase();
  for (let i = name.indexOf(q); i !== -1; i = name.indexOf(q, i + 1)) {
    if (i === 0 || !/[\p{L}\p{N}]/u.test(name[i - 1])) return true;
  }
  return false;
}

function segmented(label, options, current, onPick) {
  const group = el('div', { class: 'segmented', role: 'group', 'aria-label': label });
  for (const [value, text, title] of options) {
    group.append(
      el(
        'button',
        {
          type: 'button',
          'data-value': value,
          'aria-pressed': String(value === current),
          title,
          onclick: () => {
            group.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.value === value)));
            onPick(value);
          },
        },
        text,
      ),
    );
  }
  return group;
}

// On phones the meta line uses shorter wording: "99.9%" instead of "99.9% owned", and team abbreviations.
function nameCell(p, showPosition, abbrevOf) {
  const rosteredAbbrev = abbrevOf.get(p.onTeamId);
  const meta = [
    showPosition && p.pos ? el('span', { class: 'pos' }, p.pos) : null,
    el('span', {}, p.team),
    el('span', {}, `${p.percOwned}%`, el('span', { class: 'wide-only' }, ' owned')),
    p.injury ? el('span', { class: 'tag warn', title: p.injury }, INJURY_LABELS[p.injury] ?? p.injury) : null,
    p.status === 'WAIVERS' ? el('span', { class: 'tag' }, 'Waivers') : null,
    p.rosteredBy
      ? el(
          'span',
          { class: 'tag rostered', title: `On ${p.rosteredBy}` },
          el('span', { class: rosteredAbbrev ? 'wide-only' : '' }, `On ${p.rosteredBy}`),
          rosteredAbbrev ? el('span', { class: 'narrow-only' }, `On ${rosteredAbbrev}`) : null,
        )
      : null,
  ];
  return [el('span', { class: 'pname' }, p.name), el('span', { class: 'meta' }, meta)];
}

export function createPlayersView(app) {
  const state = { pos: 'FLEX', scope: 'all', query: '', sort: { key: null, dir: -1 } };
  let scopeGroup = null;
  // The page loads each position's most-owned players. A search filters those straight away, then asks
  // ESPN for every match once typing pauses.
  let requestedTerm = '';
  let searchTimer = 0;

  return {
    id: 'players',
    title: 'Players',
    endpoint: '/api/players',

    controls() {
      scopeGroup = segmented('Which players', [['fa', 'Free agents'], ['all', 'All players']], state.scope, (scope) => {
        state.scope = scope;
        app.load();
      });
      return [
        segmented('Position', POSITIONS, state.pos, (pos) => {
          state.pos = pos;
          app.load();
        }),
        scopeGroup,
        el('input', {
          type: 'search',
          placeholder: 'Search by name or team',
          'aria-label': 'Search by name or team',
          value: state.query,
          oninput: (e) => {
            state.query = e.target.value;
            app.render();
            clearTimeout(searchTimer);
            searchTimer = setTimeout(() => {
              if (searchTerm(state.query) !== requestedTerm) app.load({ keepScroll: true });
            }, 300);
          },
        }),
      ];
    },

    params() {
      const params = { pos: state.pos, scope: state.scope };
      // In free-agent mode the server adds the highlighted team's players, for comparison.
      if (state.scope === 'fa' && app.team) params.team = app.team;
      requestedTerm = searchTerm(state.query);
      if (requestedTerm) params.q = requestedTerm;
      return params;
    },

    reloadOnTeamChange: () => state.scope === 'fa',

    note: () => [
      "Projections are ESPN's and get revised every week as injuries and matchups change, so read the playoff " +
        'weeks as a guide, not a promise. Avg is points per game played this season. Past weeks show actual ' +
        "points (– means the player didn't play). Once a game is over, its final score replaces the projection, " +
        'including in the totals; a bye counts as 0. ',
      el('span', { class: 'tag' }, 'Waivers'),
      ' means the player must clear waivers before you can add them.',
    ],

    render(data, grid) {
      // Without a league there's no free-agent list, so the toggle shows "All players" and is disabled.
      const connected = data.league.connected;
      scopeGroup.classList.toggle('disabled', !connected);
      scopeGroup.title = connected ? '' : 'Choose a league from the League menu to see which players are free agents';
      scopeGroup.querySelectorAll('button').forEach((b) => {
        b.disabled = !connected;
        b.setAttribute('aria-pressed', String(b.dataset.value === (connected ? state.scope : 'all')));
      });

      // Default: this week's points, highest first.
      ensureSort(state.sort, data, { key: `week:${data.currentWeek}`, dir: -1 });
      const q = state.query.trim().toLowerCase().replace(/\s+/g, ' ');
      const matches = q ? data.rows.filter((p) => matchesSearch(p, q)) : data.rows;
      const rows = sortRows(matches, data, state.sort, (p) => p.percOwned);
      const abbrevOf = new Map((data.league.teams ?? []).map((t) => [t.id, t.abbrev]));
      renderTable(grid, {
        data,
        rows,
        sort: state.sort,
        onSort: app.render,
        nameLabel: data.position === 'DST' ? 'Defense' : 'Player',
        nameCell: (p) => nameCell(p, MIXED_POSITIONS.has(data.position), abbrevOf),
        isHighlighted: app.isMine,
        isDimmed: (p) => Boolean(p.rosteredBy) && !app.isMine(p),
      });

      const noun = NOUNS[data.position] ?? `${data.position}s`;
      const which = data.freeAgentsOnly ? `free-agent ${noun}` : noun;
      const filtered = q ? ` matching "${state.query.trim()}"` : '';
      const team = app.selectedTeam();
      const mine = data.freeAgentsOnly && team ? rows.filter(app.isMine).length : 0;
      const status = rows.length
        ? `${rows.length - mine} ${which}${filtered}${mine ? ` + ${mine} on ${team.name}` : ''}`
        : `No ${which}${filtered}.`;
      return { rows, status };
    },
  };
}
