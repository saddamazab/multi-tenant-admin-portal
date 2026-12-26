import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { makeServer } from './server.js';
import { ReviewStore, people } from './store.js';

const hour = 3600000;

async function setup(t, demo = false) {
  let now = 1800000000000;
  const clock = () => now;
  const store = new ReviewStore(':memory:', clock);
  const { server, passes } = makeServer({ store, clock, demo });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port + '/api/';
  async function call(path, token = '', method = 'GET', body, headers = {}) {
    const response = await fetch(base + path, {
      method,
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json', ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
    return { status: response.status, data: await response.json() };
  }
  async function login(id) {
    const [pass] = [...passes].find(([, p]) => p.id === id);
    const response = await call('session', '', 'POST', { pass });
    assert.equal(response.status, 201);
    return response.data.token;
  }
  const get = async (token) => (await call('workspace', token)).data;
  const write = (token, action, version = 1, id = 'R-410') =>
    call('requests/' + id, token, 'PATCH', { action, version });
  return {
    call,
    login,
    get,
    write,
    store,
    advance: (elapsed) => {
      now += elapsed;
    },
  };
}

test('access keys are required by default, sessions expire and sign-out revokes immediately', async (t) => {
  const { call, login, advance } = await setup(t);
  assert.deepEqual((await call('personas')).data, []);
  assert.equal((await call('workspace')).status, 401);
  assert.equal((await call('session', '', 'POST', { pass: 'n1' })).status, 401);
  assert.equal((await call('session', '', 'POST', { fixture: 'n1' })).status, 400);
  const token = await login('n1');
  const other = await login('n1');
  assert.equal((await call('session', token, 'DELETE')).status, 200);
  assert.equal((await call('workspace', token)).status, 401);
  assert.equal((await call('workspace', other)).status, 200);
  advance(hour / 2);
  assert.equal((await call('workspace', other)).status, 401);
});

test('even in demonstration mode the API rejects role and workspace overrides', async (t) => {
  const { call, get } = await setup(t, true);
  const personas = (await call('personas')).data;
  assert.equal(personas.length, 5);
  assert.equal((await call('session', '', 'POST', { fixture: 'n3', role: 'manager' })).status, 400);
  const {
    data: { token },
  } = await call('session', '', 'POST', { fixture: 'n3' });
  assert.equal((await get(token)).identity.role, 'observer');
  assert.equal(
    (await call('config', token, 'PATCH', { sla: 1, version: 1, tenant: 'south' })).status,
    400,
  );
  assert.equal((await call('config', token, 'PATCH', { sla: 1, version: 1 })).status, 403);
});

test('the same request ID resolves within the session tenant for reads, changes and history', async (t) => {
  const { login, get, write, call } = await setup(t);
  const north = await login('n1'),
    south = await login('s1');
  const before = await get(south);
  assert.equal(before.cases[0].id, 'R-410');
  assert.equal(before.cases[0].company, 'Reed Freight');
  assert.equal((await get(north)).cases[0].company, 'Juniper Fleet');
  assert.equal((await write(north, 'claim', 1, 'R-501')).status, 404);
  assert.equal((await write(north, 'claim', 1, 'R-999')).status, 404);
  assert.equal((await write(north, 'claim')).status, 200);
  assert.equal((await call('config', north, 'PATCH', { sla: 2, version: 1 })).status, 200);
  assert.deepEqual(await get(south), before);
  const snapshot = await call('workspace', north, 'GET', undefined, { 'X-Tenant': 'south' });
  assert.equal(snapshot.data.config.name, 'Northwind Benefits');
  assert.equal(snapshot.data.log[0].actor, 'Nora Bell');
});

test('reviewer can claim and close only assigned work, manager can reopen and release', async (t) => {
  const { login, get, write } = await setup(t);
  const manager = await login('n1'),
    reviewer = await login('n2'),
    observer = await login('n3');
  assert.ok((await get(observer)).cases.every((r) => !r.actions.length));
  assert.equal((await write(observer, 'claim')).status, 403);
  assert.equal((await write(reviewer, 'close', 1, 'R-413')).status, 403);
  assert.equal((await write(reviewer, 'claim')).status, 200);
  assert.equal((await write(reviewer, 'close', 2)).status, 200);
  assert.equal((await write(reviewer, 'reopen', 3)).status, 403);
  assert.equal((await write(manager, 'reopen', 3)).status, 200);
  await write(reviewer, 'claim', 4);
  const result = await write(manager, 'release', 5);
  assert.equal(result.status, 200);
  assert.equal(result.data.cases[0].owner, null);
  assert.equal(result.data.log[0].action, 'Released');
});

test('two simultaneous claims at version one commit exactly one change and one event', async (t) => {
  const { login, get, write } = await setup(t);
  const a = await login('n1'),
    b = await login('n2');
  const logLength = (await get(a)).log.length;
  const results = await Promise.all([write(a, 'claim'), write(b, 'claim')]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  const state = await get(a);
  assert.equal(state.log.length, logLength + 1);
  assert.equal(state.cases[0].version, 2);
  assert.equal(state.log[0].actor, state.cases[0].owner);
});

test('an audit write failure rolls back the state change and existing history resists updates', async (t) => {
  const { store } = await setup(t);
  const manager = people[0];
  const before = store.snapshot(manager);
  store.db.exec(
    "CREATE TRIGGER fail_append BEFORE INSERT ON journal BEGIN SELECT RAISE(ABORT, 'simulated'); END",
  );
  assert.throws(() => store.change(manager, 'R-410', 'claim', 1), /simulated/);
  assert.deepEqual(store.snapshot(manager), before);
  assert.throws(() => store.db.exec('DELETE FROM journal'), /Append only/);
  assert.throws(() => store.db.exec("UPDATE journal SET actor='Nobody'"), /Append only/);
});

test('service targets include exact deadlines, exclude closed work and reject stale versions', async (t) => {
  const { login, call, get } = await setup(t);
  const manager = await login('n1');
  const configure = (sla, version = 1) => call('config', manager, 'PATCH', { sla, version });
  for (const value of [0, 73, 4.1, '6', null]) assert.equal((await configure(value)).status, 400);
  assert.equal((await configure(9)).status, 200);
  assert.equal((await configure(7)).status, 409);
  assert.equal((await get(manager)).cases.filter((r) => r.late).length, 3);
  assert.equal((await configure(1, 2)).data.cases.filter((r) => r.late).length, 5);
});

test('invalid payloads and non-JSON requests fail without changes', async (t) => {
  const { login, call, get } = await setup(t);
  const token = await login('n1');
  const before = await get(token);
  const patch = (body, extra) => call('requests/R-410', token, 'PATCH', body, extra);
  for (const body of [
    '{',
    [],
    { action: 'claim', version: 0 },
    { action: 'assign', version: 1 },
    { action: 'claim', version: 1, actor: 'n2' },
  ])
    assert.equal((await patch(body)).status, 400);
  assert.equal((await patch('z'.repeat(2400))).status, 413);
  assert.equal((await patch({}, { 'content-type': 'text/plain' })).status, 415);
  assert.deepEqual(await get(token), before);
});

test('reopening a file database retains the audit record without seeding again', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'relay-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'queue.db');
  const first = new ReviewStore(path);
  first.change(people[0], 'R-410', 'claim', 1);
  const events = first.snapshot(people[0]).log;
  first.close();
  const second = new ReviewStore(path);
  assert.deepEqual(second.snapshot(people[0]).log, events);
  assert.equal(second.snapshot(people[0]).cases[0].version, 2);
  second.close();
});
