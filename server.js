import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { people, Problem, ReviewStore } from './store.js';

function secret() {
  return randomBytes(32).toString('base64url');
}

async function body(req) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json')
    throw new Problem(415, 'Use application/json.');
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > 2048) throw new Problem(413, 'Payload too large.');
    chunks.push(chunk);
  }
  let data;
  try {
    data = JSON.parse(Buffer.concat(chunks).toString());
  } catch {
    /* see below */
  }
  if (!data || typeof data !== 'object' || Array.isArray(data))
    throw new Problem(400, 'Expected a JSON object.');
  return data;
}

function fields(data, allowed) {
  if (Object.keys(data).length !== allowed.length || allowed.some((k) => !Object.hasOwn(data, k)))
    throw new Problem(400, 'Unexpected or missing fields.');
  if (allowed.includes('version') && (!Number.isSafeInteger(data.version) || data.version < 1))
    throw new Problem(400, 'A valid version is required.');
}

export function makeServer({ store = new ReviewStore(), clock = Date.now, demo = false } = {}) {
  const sessions = new Map();
  const passes = new Map(people.map((person) => [secret(), person]));
  const resources = new Map([
    ['/', ['index.html', 'text/html; charset=utf-8']],
    ['/client.js', ['dist/client.js', 'text/javascript; charset=utf-8']],
    ['/style.css', ['style.css', 'text/css; charset=utf-8']],
  ]);
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    );
    const json = (value, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(value));
    };
    try {
      const path = req.url;
      const method = req.method;
      if (method === 'GET' && resources.has(path)) {
        const [name, mime] = resources.get(path);
        const contents = readFileSync(new URL(name, import.meta.url));
        res.writeHead(200, { 'Content-Type': mime });
        return res.end(contents);
      }
      if (method === 'GET' && path === '/api/personas') return json(demo ? people : []);
      if (method === 'POST' && path === '/api/session') {
        const data = await body(req);
        const useDemo = demo && Object.hasOwn(data, 'fixture');
        fields(data, [useDemo ? 'fixture' : 'pass']);
        const person = useDemo ? people.find((p) => p.id === data.fixture) : passes.get(data.pass);
        if (!person) throw new Problem(401, 'Check your access key.');
        const now = clock();
        for (const [id, session] of sessions) if (session.until <= now) sessions.delete(id);
        if (sessions.size >= 128) throw new Problem(429, 'Too many active sessions.');
        const token = secret();
        sessions.set(token, { person, until: now + 30 * 60000 });
        return json({ token }, 201);
      }
      const token = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1];
      const session = sessions.get(token);
      if (!session || session.until <= clock()) {
        sessions.delete(token);
        throw new Problem(401, 'Sign in again to continue.');
      }
      if (path === '/api/session' && method === 'DELETE') {
        sessions.delete(token);
        return json({ signedOut: true });
      }
      const person = session.person;
      if (path === '/api/workspace' && method === 'GET') return json(store.snapshot(person));
      const match = path.match(/^\/api\/requests\/(R-\d+)$/);
      if (method === 'PATCH' && match) {
        const data = await body(req);
        fields(data, ['action', 'version']);
        if (!['claim', 'release', 'close', 'reopen'].includes(data.action))
          throw new Problem(400, 'Unknown action.');
        store.change(person, match[1], data.action, data.version);
        return json(store.snapshot(person));
      }
      if (method === 'PATCH' && path === '/api/config') {
        const data = await body(req);
        fields(data, ['sla', 'version']);
        store.configure(person, data.sla, data.version);
        return json(store.snapshot(person));
      }
      throw new Problem(404, 'Not found.');
    } catch (error) {
      if (error instanceof Problem) return json({ error: error.message }, error.status);
      console.error('Workspace operation failed:', error.message);
      return json({ error: 'Request could not be completed.' }, 500);
    }
  });
  server.on('close', () => store.close());
  return { server, passes };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const demo = process.argv.includes('--demo');
  const store = new ReviewStore(process.env.DB_FILE || ':memory:');
  const { server, passes } = makeServer({ store, demo });
  const port = Number(process.env.PORT ?? 4180);
  server.listen(port, process.env.HOST || '127.0.0.1', () => {
    console.log('Relay at http://127.0.0.1:' + server.address().port);
    if (demo) console.log('Local demo mode. Anyone with network access can choose any fixture identity.');
    else for (const [pass, p] of passes) console.log(p.workspace, p.role, p.name, pass);
  });
}
