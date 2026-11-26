# Stash Planner

ESPN's app only shows future-week projections for rostered players. This shows them for everyone, so
you can scout free agents (D/ST, K, QB, RB, WR, TE) for your fantasy playoff weeks ahead of time.

- Weekly projections from the current week through the championship, with playoff-round totals
- Season average points per game
- This week's final and live scores in place of projections once games start
- Highlight any team in your league to compare its players against the free agents

## Run it locally

Requires Node 24. There are no dependencies to install.

```sh
cp .env.example .env   # then fill in ESPN_LEAGUE_ID (and cookies for a private league)
npm start
```

Open http://localhost:3000.

## Connecting your league

Without a league ID the table lists every player, scored with ESPN's default half-PPR rules. Set
`ESPN_LEAGUE_ID` to:

- list only free agents and players on waivers in your league (toggle to "All players" to see who has the rest)
- use your league's exact scoring, which matters most for D/ST and kickers

The league ID is the number after `leagueId=` in your ESPN league URL.

**Private leagues** also need two login cookies. On espn.com, signed in, open DevTools, go to
Application > Cookies > `https://www.espn.com`, and copy `espn_s2` and `SWID`. Keep the curly braces in
`SWID`. These cookies act like your ESPN password: `.env` is git-ignored, so don't commit or share it.

Restart the local server after editing `.env`.

## Deploy to Vercel

`public/` is served as static files and `api/projections.js` runs as a Vercel Function, so there's no
build step.

1. Import the GitHub repo at https://vercel.com/new. Leave the framework preset as **Other** and the
   build settings empty.
2. Under **Environment Variables**, add `ESPN_LEAGUE_ID`, `ESPN_S2` and `ESPN_SWID` with the same values
   as your `.env`. Add `PLAYOFF_WEEKS` / `CHAMPIONSHIP_WEEKS` only if they differ from 14,15 / 16,17.
3. Deploy. Every push to `main` redeploys automatically.

When the ESPN cookies expire, update them under **Project Settings > Environment Variables** and redeploy.

The deployed site has no login: anyone with the URL can see your league's rosters and free agents
through it. The cookies themselves stay on the server and are never sent to the browser.

## Notes

- Data comes from ESPN's unofficial fantasy API (`lm-api-reads.fantasy.espn.com`), the same one the ESPN
  site uses. It isn't documented and could change without notice.
- Live game status comes from ESPN's public NFL scoreboard (`site.api.espn.com`). If that's unavailable,
  this week's cells just show projections.
- This week's scores and game clocks are cached for 1 minute, rosters for 5, and future-week projections
  for 15. "Refresh from ESPN" bypasses the cache. The page doesn't refresh on its own during games.
- ESPN revises future-week projections every week, so check back as the playoffs get closer.
