// Vercel Function for /api/projections. Vercel serves public/ as static files alongside it.
import { handleProjections } from '../lib/projections.js';

export default {
  async fetch(request) {
    const { status, body } = await handleProjections(new URL(request.url).searchParams);
    return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
  },
};
