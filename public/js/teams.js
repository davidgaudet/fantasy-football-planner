// Teams page: each fantasy team's projected points per week.
import { el } from './dom.js';
import { ensureSort, renderTable, sortRows } from './table.js';

export function createTeamsView(app) {
  const state = { sort: { key: null, dir: -1 } };

  return {
    id: 'teams',
    title: 'Teams',
    endpoint: '/api/teams',
    controls: () => [],
    params: () => ({}),
    reloadOnTeamChange: () => false,

    note: () =>
      "Future weeks show each team's best possible lineup from its current roster, using ESPN projections and " +
      "the league's lineup slots. This week shows ESPN's own matchup projection, then points scored so far " +
      'once games start. Opponents appear once ESPN schedules each matchup, so playoff weeks fill in after the ' +
      'bracket is set. Past weeks show each final score with its result. Avg is points per game this season.',

    render(data, grid) {
      if (!data.league.connected) {
        grid.replaceChildren();
        return { rows: [], status: 'The Teams page needs a league. Choose one from the League menu.' };
      }
      // Default: by playoff seed, which isn't a column, so no header shows as sorted.
      ensureSort(state.sort, data, { key: 'seed', dir: 1 });
      const rows = sortRows(data.rows, data, state.sort, (t) => t.avg ?? 0);
      renderTable(grid, {
        data,
        rows,
        sort: state.sort,
        onSort: app.render,
        nameLabel: 'Team',
        nameCell: (t) => [
          el('span', { class: 'pname' }, t.name),
          el(
            'span',
            { class: 'meta' },
            el('span', {}, t.abbrev),
            el('span', {}, t.record),
            t.seed ? el('span', {}, `Seed ${t.seed}`) : null,
          ),
        ],
        isHighlighted: app.isMine,
        isDimmed: () => false,
      });
      return { rows, status: `${rows.length} teams${state.sort.key === 'seed' ? ' by seed' : ''}` };
    },
  };
}
