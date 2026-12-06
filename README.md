# Stash Planner

ESPN's app only shows future-week projections for rostered players. This shows them for everyone, so
you can scout free agents (D/ST, K, QB, RB, WR, TE) for your fantasy playoff weeks ahead of time.

Two pages share the same table: weeks from now through the championship, playoff-round totals, sorting
on every column, and a highlight for any team in the league. The table opens at the current week; past
weeks' actual scores are to the left (scroll, or use the "Past weeks" button).

- **Players**: weekly projections and season averages by position (ALL, QB, RB, WR, TE, FLEX, D/ST, K),
  for free agents or all players. This week's final and live scores replace projections once games start.
  The list holds each position's most-owned players; searching by name or team abbreviation also looks
  up every match on ESPN, so deep bench players show up too.
- **Teams**: each fantasy team's projected points per week. Future weeks use the team's best possible
  lineup from its current roster under the league's lineup slots; this week uses ESPN's own matchup
  projection and live score.

The **League** menu switches between the default league (set by the site owner), any public ESPN league
by ID, or no league (players only, ESPN's default half-PPR scoring). Each visitor's choice is saved in
their browser.

## Run it locally

Requires Node 24. There are no dependencies to install.

```sh
cp .env.example .env   # then fill in ESPN_LEAGUE_ID (and cookies for a private league)
npm start
```

Open http://localhost:3000.

## Setting the default league

`ESPN_LEAGUE_ID` sets the league the site opens with. A league gives you its free agents, its exact
scoring (which matters most for D/ST and kickers), and the Teams page. The league ID is the number after
`leagueId=` in your ESPN league URL. Without one, the site opens with no league.

**A private default league** also needs two login cookies. The cookies are only ever sent for the default
league, never for a league a visitor enters in the League menu, so visitors can only open public leagues. On espn.com, signed in, open DevTools, go to
Application > Cookies > `https://www.espn.com`, and copy `espn_s2` and `SWID`. Keep the curly braces in
`SWID`. These cookies act like your ESPN password: `.env` is git-ignored, so don't commit or share it.

Restart the local server after editing `.env`.

## Deploy to Vercel

`public/` is served as static files and the files in `api/` run as Vercel Functions (`/api/players`,
`/api/teams`), both built on `lib/espn.js`. There's no build step.

1. Import the GitHub repo at https://vercel.com/new. Leave the framework preset as **Other** and the
   build settings empty.
2. Under **Environment Variables**, add `ESPN_LEAGUE_ID`, `ESPN_S2` and `ESPN_SWID` with the same values
   as your `.env`. Add `PLAYOFF_WEEKS` / `CHAMPIONSHIP_WEEKS` only if they differ from 14,15 / 16,17.
3. Deploy. Every push to `main` redeploys automatically.

When the ESPN cookies expire, update them under **Project Settings > Environment Variables** and redeploy.

The deployed site has no login: anyone with the URL can see the default league's teams, rosters and free
agents through it. The cookies themselves stay on the server and are never sent to the browser.

**Analytics:** turn on Web Analytics in the project's **Analytics** tab. The page loads Vercel's script
from `/_vercel/insights/script.js` and reports each page as `/players` or `/teams` (the script can't see
`#hash` page changes on its own). It counts page views only, with no cookies. Locally, `server.js`
answers that path with an empty script, so nothing is sent.

## Notes

- Data comes from ESPN's unofficial fantasy API (`lm-api-reads.fantasy.espn.com`), the same one the ESPN
  site uses. It isn't documented and could change without notice.
- Live game status comes from ESPN's public NFL scoreboard (`site.api.espn.com`). If that's unavailable,
  this week's cells just show projections.
- This week's scores and game clocks are cached for 1 minute, rosters for 5, and future-week projections
  for 15. "Refresh from ESPN" bypasses the cache. The page doesn't refresh on its own during games.
- ESPN revises future-week projections every week, so check back as the playoffs get closer.
