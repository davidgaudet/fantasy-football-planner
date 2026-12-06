// Local development server: serves public/ and the /api routes on http://localhost:3000.
// On Vercel, public/ is served as static files and the files in api/ handle the API instead.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(ROOT, 'public');

try {
  process.loadEnvFile(path.join(ROOT, '.env'));
} catch {
  // No .env file: run without a league connection.
}

// Imported after .env is loaded, because the module reads its settings when it loads.
const { handlePlayers, handleTeams, setupSummary } = await import('./lib/espn.js');
const API_ROUTES = { '/api/players': handlePlayers, '/api/teams': handleTeams };

const PORT = Number(process.env.PORT) || 3000;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
};

async function serveStatic(pathname, res) {
  const file = path.resolve(PUBLIC_DIR, pathname === '/' ? 'index.html' : `.${pathname}`);
  if (!file.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(404).end('Not found');
    return;
  }
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404).end('Not found');
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  // Vercel serves its analytics script only on deployments. Locally, an empty script keeps the page
  // from logging a 404, and no page views are sent.
  if (url.pathname.startsWith('/_vercel/')) {
    res.writeHead(200, { 'Content-Type': MIME['.js'] }).end();
    return;
  }
  const handler = API_ROUTES[url.pathname];
  if (handler) {
    const { status, body } = await handler(url.searchParams);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(body));
    return;
  }
  await serveStatic(url.pathname, res);
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Stash Planner running at http://localhost:${PORT}`);
  console.log(setupSummary());
});
