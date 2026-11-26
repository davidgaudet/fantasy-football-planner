// The weekly table shared by the Players and Teams pages: week columns grouped into rounds,
// round totals, per-column shading, and sorting on every column.
import { el, fmt } from './dom.js';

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

// Keeps a view's sort if its column still exists; otherwise sorts by the first round total.
export function ensureSort(sort, data) {
  if (sortKeys(data).has(sort.key)) return;
  const gs = groups(data);
  sort.key = gs.find((g) => g.total)?.total ?? (data.weeks.length ? `week:${data.weeks[0]}` : 'name');
  sort.dir = -1;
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

function groupTotal(row, weeks) {
  return weeks.reduce((sum, w) => sum + totalPoints(row.weeks[w]), 0);
}

function sortValue(row, key, data) {
  if (key === 'name') return row.name;
  if (key === 'avg') return row.avg;
  if (key.startsWith('week:')) return shownPoints(row.weeks[key.slice(5)]);
  const label = key.slice(6);
  const round = groups(data).find((g) => g.label === label);
  return round ? groupTotal(row, round.weeks) : 0;
}

// sort.dir: 1 = ascending, -1 = descending. Ties go to the higher tiebreak value.
export function sortRows(rows, data, sort, tiebreak) {
  return rows.slice().sort((a, b) => {
    const va = sortValue(a, sort.key, data);
    const vb = sortValue(b, sort.key, data);
    // Byes and missing values stay at the bottom whichever way the column is sorted.
    if (va == null || vb == null) {
      if (va == null && vb == null) return tiebreak(b) - tiebreak(a);
      return va == null ? 1 : -1;
    }
    const cmp = typeof va === 'string' ? va.localeCompare(vb) : va - vb;
    return cmp * sort.dir || tiebreak(b) - tiebreak(a);
  });
}

// Shade each column from its own low to high, so the best values in a week stand out.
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

function ariaSort(sort, key) {
  if (sort.key !== key) return null;
  return sort.dir === -1 ? 'descending' : 'ascending';
}

// Every header gets an arrow: faint until active, showing which way a click will sort.
function sortButton(sort, onSort, key, label, ariaLabel = label) {
  const active = sort.key === key;
  const dir = active ? sort.dir : firstDirection(key);
  return el(
    'button',
    {
      type: 'button',
      class: `sort${active ? ' active' : ''}`,
      'aria-label': `Sort by ${ariaLabel}`,
      onclick: () => {
        if (sort.key === key) sort.dir = -sort.dir;
        else {
          sort.key = key;
          sort.dir = firstDirection(key);
        }
        onSort();
      },
    },
    label,
    el('span', { class: 'arrow', 'aria-hidden': 'true' }, dir === -1 ? '▼' : '▲'),
  );
}

function avgCell(row) {
  const games = `${row.gamesPlayed} game${row.gamesPlayed === 1 ? '' : 's'}`;
  return el(
    'td',
    { class: 'avg', title: row.avg == null ? 'No games played this season' : `${fmt(row.avg)} points per game over ${games}` },
    el('span', { class: 'pts' }, fmt(row.avg)),
    el('span', { class: 'opp' }, row.gamesPlayed ? games : 'no games'),
  );
}

function weekCell(cell, heat, roundStart) {
  const cls = ['wk', roundStart ? 'round-start' : ''];
  if (!cell || cell.bye) return el('td', { class: [...cls, 'bye'].join(' ') }, el('span', { class: 'pts' }, 'BYE'));
  const matchup = cell.opp ? `${cell.home ? 'vs' : '@'} ${cell.opp}` : '';
  if (cell.status) {
    const live = cell.status === 'live';
    const title = [live ? 'In progress' : 'Final', matchup].filter(Boolean).join(' ');
    return el(
      'td',
      { class: [...cls, cell.status].join(' '), title: `${title} · projected ${fmt(cell.proj)}` },
      el('span', { class: 'pts' }, fmt(cell.actual)),
      el(
        'span',
        { class: 'opp' },
        live ? [el('span', { class: 'dot', 'aria-hidden': 'true' }), cell.detail] : ['Final', matchup ? ` · ${matchup}` : ''],
      ),
    );
  }
  return el(
    'td',
    { class: cls.join(' '), style: heatStyle(heat) },
    el('span', { class: 'pts' }, fmt(cell.proj)),
    el('span', { class: 'opp' }, matchup || ' '),
  );
}

// Renders rows (already sorted) into the table.
//   nameLabel: header for the first column; nameCell(row): contents of a row's first cell
//   isHighlighted(row): the highlighted team's rows; isDimmed(row): rows to fade
export function renderTable(grid, { data, rows, sort, onSort, nameLabel, nameCell, isHighlighted, isDimmed }) {
  const gs = groups(data);
  const columns = []; // { key, week?, weeks?, total?, roundStart, group }
  for (const g of gs) {
    g.weeks.forEach((w, i) => columns.push({ key: `week:${w}`, week: w, roundStart: g.round && i === 0, group: g }));
    if (g.total) columns.push({ key: g.total, weeks: g.weeks, total: true, group: g });
  }

  // Week shading compares projections only; finished and live games get their own colors.
  const scales = new Map(
    columns.map((c) => {
      const values = rows.map((r) => {
        if (c.total) return groupTotal(r, c.weeks);
        const cell = r.weeks[c.week];
        return cell && !cell.bye && !cell.status ? cell.proj : NaN;
      });
      return [c.key, heatScale(values)];
    }),
  );

  const groupRow = el(
    'tr',
    { class: 'groups' },
    el('th', { rowspan: 2, class: 'name corner', scope: 'col', 'aria-sort': ariaSort(sort, 'name') }, sortButton(sort, onSort, 'name', nameLabel)),
    el(
      'th',
      { rowspan: 2, class: 'avg', scope: 'col', 'aria-sort': ariaSort(sort, 'avg'), title: 'Season average points per game' },
      sortButton(sort, onSort, 'avg', 'Avg', 'season average'),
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
          'aria-sort': ariaSort(sort, c.key),
        },
        c.total
          ? sortButton(sort, onSort, c.key, 'Total', `${c.group.label} total`)
          : sortButton(sort, onSort, c.key, `Wk ${c.week}`, `week ${c.week}`),
      ),
    ),
  );

  const body = rows.map((row) =>
    el(
      'tr',
      { class: isDimmed(row) ? 'is-rostered' : '' },
      el('th', { scope: 'row', class: `name${isHighlighted(row) ? ' mine' : ''}` }, nameCell(row)),
      avgCell(row),
      columns.map((c) => {
        if (c.total) {
          const total = groupTotal(row, c.weeks);
          return el('td', { class: 'total', style: heatStyle(scales.get(c.key)(total)) }, el('span', { class: 'pts' }, fmt(total)));
        }
        const cell = row.weeks[c.week];
        return weekCell(cell, scales.get(c.key)(cell?.proj), c.roundStart);
      }),
    ),
  );

  grid.replaceChildren(el('thead', {}, groupRow, weekRow), el('tbody', {}, body));
}
