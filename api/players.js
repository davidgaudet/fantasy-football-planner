// Vercel Function for /api/players. Vercel serves public/ as static files alongside it.
import { handlePlayers } from '../lib/espn.js';

export default {
  async fetch(request) {
    const { status, body } = await handlePlayers(new URL(request.url).searchParams);
    return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
  },
};
