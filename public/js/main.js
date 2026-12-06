// Page shell: switching between pages, the League menu, the team highlight, and loading data.
import { el, storage } from './dom.js';
import { createPlayersView } from './players.js';
import { createTeamsView } from './teams.js';

const KEYS = {
  league: 'stash-planner.league',
  team: 'stash-planner.team',
  defaultName: 'stash-planner.default-league-name',
};

const $ = (sel) => document.querySelector(sel);
const grid = $('#grid');

const app = {
  // '' = the site's default league, 'none' = no league, or an ESPN league ID the visitor entered.
  league: storage.get(KEYS.league),
  team: storage.get(KEYS.team),
  view: null,
  data: null,
  load,
  render,
  isMine: (row) => Boolean(app.team) && row.onTeamId === Number(app.team),
  selectedTeam: () =>
    app.data?.league.connected ? app.data.league.teams.find((t) => String(t.id) === app.team) ?? null : null,
};

const views = { players: createPlayersView(app), teams: createTeamsView(app) };
let requestId = 0;

function setStatus(text, isError = false) {
  const status = $('#status');
  status.textContent = text;
  status.classList.toggle('error', isError);
}

function route() {
  const view = views[location.hash.slice(1)] ?? views.players;
  app.view = view;
  app.data = null;
  document.title = `${view.title} · Stash Planner`;
  for (const link of document.querySelectorAll('.tabs a')) {
    if (link.dataset.view === view.id) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  $('#view-controls').replaceChildren(...view.controls());
  $('#note').replaceChildren(...[view.note()].flat());
  grid.replaceChildren();
  $('#legend').replaceChildren();
  trackPageView(view);
  load();
}

// Vercel Web Analytics only notices a page change when the URL path changes, and these pages differ
// only by #hash, so each page is reported as a path of its own: /players or /teams.
function trackPageView(view) {
  window.va?.('pageview', { route: `/${view.id}`, path: `/${view.id}` });
}

// keepScroll: leave the table where it is (for a search) instead of going back to the current week.
async function load({ refresh = false, keepScroll = false } = {}) {
  const id = ++requestId;
  const view = app.view;
  setStatus('Loading from ESPN…');
  grid.classList.add('loading');
  const params = new URLSearchParams(view.params());
  if (app.league) params.set('league', app.league);
  if (refresh) params.set('refresh', '1');
  try {
    const res = await fetch(`${view.endpoint}?${params}`);
    const body = await res.json().catch(() => ({}));
    if (id !== requestId) return; // a newer request has started
    if (!res.ok) throw new Error(body.error || `Request failed (HTTP ${res.status})`);
    app.data = body;
    render();
    // Only on a new page, position or league, so sorting or searching doesn't move the table.
    if (!keepScroll) scrollToCurrentWeek();
  } catch (err) {
    if (id !== requestId) return;
    app.data = null;
    grid.replaceChildren();
    $('#legend').replaceChildren();
    $('#league-line').textContent = ' '; // don't keep describing the previous league
    updateLeagueMenu(null);
    updatePastToggle();
    setStatus(err.message, true);
  } finally {
    if (id === requestId) grid.classList.remove('loading');
  }
}

function render() {
  const data = app.data;
  if (!data) return;
  if (data.league.isDefault) storage.set(KEYS.defaultName, data.league.name);

  const when = `${data.season} season, week ${data.currentWeek}`;
  $('#league-line').textContent = data.league.connected
    ? `${data.league.name} · league scoring · ${when}`
    : `No league · ESPN default half-PPR scoring · ${when}`;
  updateLeagueMenu(data);
  renderTeamSelect(data);

  if (!data.weeks.length) {
    grid.replaceChildren();
    fitTable();
    updatePastToggle();
    setStatus(`Week ${data.currentWeek} is past the championship weeks, so there's nothing left to plan for.`);
    return;
  }
  // Rebuilding the table (on every sort or search) briefly leaves it at its natural width, and the
  // browser pulls the scroll position back to fit. Put the view back where it was afterwards: on the
  // current week if it was there, otherwise at the same spot.
  const scrolledTo = tableWrap.scrollLeft;
  const wasAtCurrentWeek = Math.abs(scrolledTo - currentWeekLeft()) < 8;
  const { rows, status } = app.view.render(data, grid);
  fitTable();
  tableWrap.scrollLeft = wasAtCurrentWeek ? currentWeekLeft() : scrolledTo;
  renderLegend(rows);
  updatePastToggle();
  const time = new Date(data.fetchedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  setStatus(rows.length ? `${status} · ESPN data from ${time}` : status);
}

// ---- League menu ----

const picker = $('#league-picker');

function leagueOption(value, hint) {
  return el(
    'button',
    { type: 'button', class: 'option', onclick: () => chooseLeague(value) },
    el('span', { class: 'option-label' }),
    el('span', { class: 'hint' }, hint),
  );
}

const leagueOptions = {
  default: leagueOption('', 'Default'),
  none: leagueOption('none', 'Players only, ESPN default half-PPR scoring'),
};
leagueOptions.none.querySelector('.option-label').textContent = 'No league';

const leagueInput = el('input', {
  type: 'text',
  inputmode: 'numeric',
  autocomplete: 'off',
  placeholder: 'League ID',
  'aria-label': 'ESPN league ID',
});
const leagueError = el('p', { class: 'hint error', hidden: true });

$('#league-panel').append(
  leagueOptions.default,
  leagueOptions.none,
  el('p', { class: 'panel-label' }, 'Another ESPN league'),
  el(
    'form',
    {
      class: 'league-form',
      onsubmit: (e) => {
        e.preventDefault();
        const id = leagueInput.value.trim();
        leagueError.hidden = /^\d{1,12}$/.test(id);
        if (!leagueError.hidden) {
          leagueError.textContent = "Enter the number after leagueId= in the league's URL.";
          return;
        }
        chooseLeague(id);
      },
    },
    leagueInput,
    el('button', { type: 'submit', class: 'btn' }, 'Open'),
  ),
  leagueError,
  el('p', { class: 'hint' }, "Public leagues only. The ID is the number after leagueId= in the league's URL."),
);

function updateLeagueMenu(data) {
  const hasDefault = data ? data.league.hasDefault : true;
  const defaultName = storage.get(KEYS.defaultName) || 'Default league';
  const choice = app.league || (hasDefault ? '' : 'none');
  const custom = /^\d+$/.test(choice);

  leagueOptions.default.hidden = !hasDefault;
  leagueOptions.default.querySelector('.option-label').textContent = defaultName;
  leagueOptions.default.setAttribute('aria-pressed', String(choice === ''));
  leagueOptions.none.setAttribute('aria-pressed', String(choice === 'none'));
  if (custom && document.activeElement !== leagueInput) leagueInput.value = choice;

  let label = defaultName;
  if (data?.league.connected) label = data.league.name;
  else if (choice === 'none' || data) label = 'None';
  else if (custom) label = `League ${choice}`;
  $('#league-name').textContent = label;
}

function chooseLeague(value) {
  picker.open = false;
  leagueError.hidden = true;
  if (value === app.league) return;
  app.league = value;
  storage.set(KEYS.league, value);
  // Team IDs only mean something within one league.
  app.team = '';
  storage.set(KEYS.team, '');
  load();
}

// Close the menu when clicking anywhere else.
document.addEventListener('click', (e) => {
  if (picker.open && !picker.contains(e.target)) picker.open = false;
});

// ---- Team highlight ----

const teamSelect = $('#team');

function renderTeamSelect(data) {
  const teams = data.league.connected ? data.league.teams : [];
  teamSelect.hidden = teams.length === 0;
  if (app.team && !teams.some((t) => String(t.id) === app.team)) {
    app.team = '';
    storage.set(KEYS.team, '');
  }
  teamSelect.replaceChildren(
    el('option', { value: '' }, 'Highlight a team…'),
    ...teams.map((t) => el('option', { value: t.id }, t.name)),
  );
  teamSelect.value = app.team;
}

teamSelect.addEventListener('change', () => {
  app.team = teamSelect.value;
  storage.set(KEYS.team, app.team);
  if (app.view.reloadOnTeamChange()) load();
  else render();
});

// ---- Past weeks ----
// Past weeks sit left of the Avg column, scrolled out of view. The button jumps between them and now.

const tableWrap = $('.table-wrap');
const pastToggle = $('#past-toggle');

// Scroll position that puts the Avg column right after the frozen name column.
function currentWeekLeft() {
  const avg = grid.querySelector('thead th.avg');
  const name = grid.querySelector('thead th.name');
  return avg && name ? avg.offsetLeft - name.offsetWidth : 0;
}

// On wide screens the columns from Avg onward can be narrower than the table area, leaving no room to
// scroll the past weeks out of view. Widen just those columns until they fill it, so the name and
// past-week columns keep their natural widths.
function fitTable() {
  const columns = [grid.querySelector('thead th.avg'), ...grid.querySelectorAll('thead tr.weeks th:not(.past)')].filter(Boolean);
  columns.forEach((th) => (th.style.minWidth = ''));
  if (!grid.querySelector('thead th.past')) return;
  const shortfall = currentWeekLeft() + tableWrap.clientWidth - grid.offsetWidth;
  if (shortfall < 1) return;
  const extra = Math.ceil(shortfall / columns.length);
  const widths = columns.map((th) => th.offsetWidth); // read every width before changing any
  columns.forEach((th, i) => (th.style.minWidth = `${widths[i] + extra}px`));
}

let resizeFrame = 0;
window.addEventListener('resize', () => {
  cancelAnimationFrame(resizeFrame);
  resizeFrame = requestAnimationFrame(() => {
    const wasAtCurrentWeek = pastToggle.dataset.target === 'past';
    fitTable();
    if (wasAtCurrentWeek) scrollToCurrentWeek();
    else updatePastToggle();
  });
});

function scrollToCurrentWeek(behavior = 'auto') {
  tableWrap.scrollTo({ left: currentWeekLeft(), behavior });
  updatePastToggle();
}

function updatePastToggle() {
  const hasPast = Boolean(app.data?.pastWeeks?.length) && grid.querySelector('thead th.past');
  pastToggle.hidden = !hasPast;
  if (!hasPast) return;
  const showingPast = tableWrap.scrollLeft < currentWeekLeft() - 8;
  pastToggle.textContent = showingPast ? 'This week ▸' : '◂ Past weeks';
  pastToggle.dataset.target = showingPast ? 'current' : 'past';
}

pastToggle.addEventListener('click', () => {
  if (pastToggle.dataset.target === 'past') tableWrap.scrollTo({ left: 0, behavior: 'smooth' });
  else scrollToCurrentWeek('smooth');
});

let scrollFrame = 0;
tableWrap.addEventListener('scroll', () => {
  cancelAnimationFrame(scrollFrame);
  scrollFrame = requestAnimationFrame(updatePastToggle);
});

function renderLegend(rows) {
  const cells = rows.flatMap((r) => Object.values(r.weeks));
  const team = app.selectedTeam();
  const keys = [
    cells.some((c) => c.status === 'final') && el('span', { class: 'key' }, el('span', { class: 'swatch final' }), 'Final score'),
    cells.some((c) => c.status === 'live') && el('span', { class: 'key' }, el('span', { class: 'dot' }), 'Live score'),
    team && el('span', { class: 'key' }, el('span', { class: 'swatch mine' }), team.name),
  ];
  $('#legend').replaceChildren(...keys.filter(Boolean));
}

$('#refresh').addEventListener('click', () => load({ refresh: true }));
window.addEventListener('hashchange', route);
updateLeagueMenu(null);
route();
