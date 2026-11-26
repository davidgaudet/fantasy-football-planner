// The weekly table shared by the Players and Teams pages: week columns grouped into rounds,
// round totals, per-column shading, and sorting on every column.
import { el, fmt } from './dom.js';

// Week columns in groups: past weeks, then regular season and playoff rounds for weeks still to come.
function groups(data) {
  const shown = new Set(data.weeks);
  const roundWeeks = new Set(data.rounds.flatMap((r) => r.weeks));
  const result = [];
  if (data.pastWeeks?.length) result.push({ label: 'Past weeks', weeks: data.pastWeeks, total: null, past: true });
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

// Keeps a view's sort if it still applies; otherwise falls back to the view's default
// ({ key, dir }), which may be a row field with no column, like a team's seed.
export function ensureSort(sort, data, fallback) {
  if (sort.key === fallback.key || sortKeys(data).has(sort.key)) return;
  Object.assign(sort, fallback);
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
  if (key.startsWith('total:')) {
    const round = groups(data).find((g) => g.label === key.slice(6));
    return round ? groupTotal(row, round.weeks) : 0;
  }
  return row[key] ?? null;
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

// A week cell's number: actual points for past weeks, otherwise the projection.
const cellValue = (cell) => cell.actual ?? cell.proj ?? null;

function weekCell(cell, heat, roundStart) {
  const cls = ['wk', roundStart ? 'round-start' : ''];
  if (!cell || cell.bye) return el('td', { class: [...cls, 'bye'].join(' ') }, el('span', { class: 'pts' }, 'BYE'));
  const matchup = [cell.result, cell.opp && `${cell.home ? 'vs' : '@'} ${cell.opp}`].filter(Boolean).join(' ');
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
        // On phones the cell color alone marks a final score, so the word is dropped to save width.
        live
          ? [el('span', { class: 'dot', 'aria-hidden': 'true' }), cell.detail]
          : matchup
            ? [el('span', { class: 'wide-only' }, 'Final · '), matchup]
            : 'Final',
      ),
    );
  }
  const value = cellValue(cell);
  return el(
    'td',
    { class: cls.join(' '), style: heatStyle(heat), title: value == null && 'actual' in cell ? "Didn't play" : null },
    el('span', { class: 'pts' }, fmt(value)),
    el('span', { class: 'opp' }, matchup || ' '),
  );
}

// Renders rows (already sorted) into the table.
//   nameLabel: header for the first column; nameCell(row): contents of a row's first cell
//   isHighlighted(row): the highlighted team's rows; isDimmed(row): rows to fade
// Column order: name, past weeks, Avg, then this week onward. The page scrolls the table so Avg sits
// next to the frozen name column, leaving past weeks off to the left.
export function renderTable(grid, { data, rows, sort, onSort, nameLabel, nameCell, isHighlighted, isDimmed }) {
  const gs = groups(data);
  const toColumns = (list) =>
    list.flatMap((g) => [
      ...g.weeks.map((w, i) => ({ key: `week:${w}`, week: w, roundStart: g.round && i === 0, group: g })),
      ...(g.total ? [{ key: g.total, weeks: g.weeks, total: true, group: g }] : []),
    ]);
  const pastGroups = gs.filter((g) => g.past);
  const comingGroups = gs.filter((g) => !g.past);
  const pastColumns = toColumns(pastGroups);
  const comingColumns = toColumns(comingGroups);

  // Shading compares actual points in past weeks and projections after; this week's finished and live
  // games get their own colors instead.
  const scales = new Map(
    [...pastColumns, ...comingColumns].map((c) => {
      const values = rows.map((r) => {
        if (c.total) return groupTotal(r, c.weeks);
        const cell = r.weeks[c.week];
        return cell && !cell.bye && !cell.status ? cellValue(cell) ?? NaN : NaN;
      });
      return [c.key, heatScale(values)];
    }),
  );

  const groupHeader = (g) =>
    el(
      'th',
      {
        colspan: g.weeks.length + (g.total ? 1 : 0),
        scope: 'colgroup',
        class: [g.round ? 'round round-start' : '', g.past ? 'past' : ''].join(' '),
      },
      g.round ? `${g.label} · Wk ${g.weeks.join('–')}` : g.label,
    );
  const weekHeader = (c) =>
    el(
      'th',
      {
        scope: 'col',
        class: [c.total ? 'total' : 'wk', c.group.round ? 'round' : '', c.group.past ? 'past' : '', c.roundStart ? 'round-start' : ''].join(' '),
        'aria-sort': ariaSort(sort, c.key),
      },
      c.total
        ? sortButton(sort, onSort, c.key, 'Total', `${c.group.label} total`)
        : sortButton(sort, onSort, c.key, `Wk ${c.week}`, `week ${c.week}`),
    );
  const bodyCell = (row) => (c) => {
    if (c.total) {
      const total = groupTotal(row, c.weeks);
      return el('td', { class: 'total', style: heatStyle(scales.get(c.key)(total)) }, el('span', { class: 'pts' }, fmt(total)));
    }
    const cell = row.weeks[c.week];
    return weekCell(cell, cell && !cell.bye ? scales.get(c.key)(cellValue(cell)) : 0, c.roundStart);
  };

  const groupRow = el(
    'tr',
    { class: 'groups' },
    el('th', { rowspan: 2, class: 'name corner', scope: 'col', 'aria-sort': ariaSort(sort, 'name') }, sortButton(sort, onSort, 'name', nameLabel)),
    pastGroups.map(groupHeader),
    el(
      'th',
      { rowspan: 2, class: 'avg', scope: 'col', 'aria-sort': ariaSort(sort, 'avg'), title: 'Season average points per game' },
      sortButton(sort, onSort, 'avg', 'Avg', 'season average'),
    ),
    comingGroups.map(groupHeader),
  );
  // The name and Avg headers span both rows, so the browser skips their columns here.
  const weekRow = el('tr', { class: 'weeks' }, pastColumns.map(weekHeader), comingColumns.map(weekHeader));

  const body = rows.map((row) =>
    el(
      'tr',
      { class: isDimmed(row) ? 'is-rostered' : '' },
      el('th', { scope: 'row', class: `name${isHighlighted(row) ? ' mine' : ''}` }, nameCell(row)),
      pastColumns.map(bodyCell(row)),
      avgCell(row),
      comingColumns.map(bodyCell(row)),
    ),
  );

  grid.replaceChildren(el('thead', {}, groupRow, weekRow), el('tbody', {}, body));
}
