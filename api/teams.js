// Vercel Function for /api/teams.
import { handleTeams } from '../lib/espn.js';

export default {
  async fetch(request) {
    const { status, body } = await handleTeams(new URL(request.url).searchParams);
    return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
  },
};
