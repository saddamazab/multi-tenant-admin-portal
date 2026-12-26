import { DatabaseSync } from 'node:sqlite';

export class Problem extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// IDs belong to a workspace. Both tenants intentionally have an R-410.
const examples = [
  [
    'north',
    'Northwind Benefits',
    12,
    [
      ['R-410', 'Eligibility mismatch', 'Juniper Fleet', 17, 'open'],
      ['R-411', 'Check renewal dates', 'Dune Studio', 14, 'claimed'],
      ['R-412', 'Confirm plan change', 'Linen Workshop', 9, 'open'],
      ['R-413', 'Verify group size', 'Mesa Logistics', 7, 'claimed'],
      ['R-414', 'Review regional coverage', 'Olive Mills', 5, 'open'],
      ['R-415', 'Reconcile duplicate quote', 'Lantern Foods', 2, 'closed'],
      ['R-416', 'Correct plan tier', 'Elm Foundry', 1, 'closed'],
    ],
  ],
  [
    'south',
    'Summit Collective',
    6,
    [
      ['R-410', 'Confirm contract dates', 'Reed Freight', 9, 'open'],
      ['R-501', 'Reconcile headcount', 'Bay Ceramics', 4, 'claimed'],
      ['R-502', 'Check renewal pricing', 'Paper Garden', 2, 'closed'],
    ],
  ],
];

export const people = [
  { id: 'n1', name: 'Nora Bell', tenant: 'north', role: 'manager' },
  { id: 'n2', name: 'Leo Park', tenant: 'north', role: 'reviewer' },
  { id: 'n3', name: 'Ivy Lake', tenant: 'north', role: 'observer' },
  { id: 's1', name: 'Sam Reed', tenant: 'south', role: 'manager' },
  { id: 's2', name: 'Pia Dale', tenant: 'south', role: 'reviewer' },
].map((person) => ({ ...person, workspace: examples.find((e) => e[0] === person.tenant)[1] }));

export function actionsFor(person, row) {
  if (person.role === 'observer') return [];
  if (row.state === 'open') return ['claim'];
  if (row.state === 'closed') return person.role === 'manager' ? ['reopen'] : [];
  return person.role === 'manager' || row.owner === person.id ? ['close', 'release'] : [];
}

function findName(id) {
  return people.find((p) => p.id === id)?.name ?? null;
}

export class ReviewStore {
  constructor(file = ':memory:', clock = Date.now) {
    this.clock = clock;
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 2500;
      CREATE TABLE IF NOT EXISTS tenants (
        id TEXT PRIMARY KEY, name TEXT NOT NULL,
        sla INTEGER NOT NULL CHECK(sla BETWEEN 1 AND 72), version INTEGER NOT NULL DEFAULT 1
      ) STRICT;
      CREATE TABLE IF NOT EXISTS requests (
        tenant TEXT NOT NULL REFERENCES tenants(id), id TEXT NOT NULL,
        title TEXT NOT NULL, company TEXT NOT NULL, created INTEGER NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('open', 'claimed', 'closed')), owner TEXT,
        version INTEGER NOT NULL DEFAULT 1,
        PRIMARY KEY (tenant, id),
        CHECK((state = 'open') = (owner IS NULL))
      ) STRICT;
      CREATE TABLE IF NOT EXISTS journal (
        seq INTEGER PRIMARY KEY, tenant TEXT NOT NULL REFERENCES tenants(id),
        actor TEXT NOT NULL, at INTEGER NOT NULL, target TEXT NOT NULL,
        action TEXT NOT NULL, before TEXT NOT NULL, after TEXT NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS journal_by_tenant ON journal(tenant, seq DESC);
      CREATE TRIGGER IF NOT EXISTS no_log_update BEFORE UPDATE ON journal
      BEGIN SELECT RAISE(ABORT, 'Append only'); END;
      CREATE TRIGGER IF NOT EXISTS no_log_delete BEFORE DELETE ON journal
      BEGIN SELECT RAISE(ABORT, 'Append only'); END;
    `);
    this.transaction(() => {
      const now = clock();
      for (const [tenant, name, sla, rows] of examples) {
        const res = this.db
          .prepare('INSERT OR IGNORE INTO tenants(id, name, sla) VALUES(?,?,?)')
          .run(tenant, name, sla);
        if (!res.changes) continue;
        for (const [id, title, company, hours, state] of rows) {
          const owner =
            state === 'open' ? null : tenant === 'south' ? 's2' : id === 'R-413' ? 'n1' : 'n2';
          const at = now - hours * 3600000;
          this.db
            .prepare(
              'INSERT INTO requests(tenant,id,title,company,created,state,owner) VALUES (?,?,?,?,?,?,?)',
            )
            .run(tenant, id, title, company, at, state, owner);
          this.record(tenant, 'Intake', at, id, 'Created', '—', 'open');
          if (owner) this.record(tenant, findName(owner), at + 600000, id, 'Claimed', 'open', 'claimed');
          if (state === 'closed')
            this.record(tenant, findName(owner), at + 1200000, id, 'Closed', 'claimed', 'closed');
        }
      }
    });
  }

  transaction(work, write = true) {
    this.db.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN');
    try {
      const value = work();
      this.db.exec('COMMIT');
      return value;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  record(tenant, actor, timestamp, target, action, before, after) {
    this.db
      .prepare('INSERT INTO journal(tenant,actor,at,target,action,before,after) VALUES(?,?,?,?,?,?,?)')
      .run(tenant, actor, timestamp, target, action, before, after);
  }

  snapshot(person) {
    return this.transaction(() => {
      const config = this.db
        .prepare('SELECT name,sla,version FROM tenants WHERE id=?')
        .get(person.tenant);
      const now = this.clock();
      const cases = this.db
        .prepare(
          `SELECT id,title,company,created,state,owner,version FROM requests
        WHERE tenant=? ORDER BY created,id`,
        )
        .all(person.tenant)
        .map((row) => ({
          ...row,
          owner: findName(row.owner),
          mine: row.owner === person.id,
          late: row.state !== 'closed' && now - row.created >= config.sla * 3600000,
          actions: actionsFor(person, row),
        }));
      const log = this.db
        .prepare(
          `SELECT seq,actor,at,target,action,before,after FROM journal
        WHERE tenant=? ORDER BY seq DESC LIMIT 100`,
        )
        .all(person.tenant);
      return { now, identity: { name: person.name, role: person.role }, config, cases, log };
    }, false);
  }

  change(person, id, action, version) {
    this.transaction(() => {
      const row = this.db
        .prepare('SELECT state, owner, version FROM requests WHERE tenant=? AND id=?')
        .get(person.tenant, id);
      if (!row) throw new Problem(404, 'Request not found.');
      if (row.version !== version)
        throw new Problem(409, 'This request changed. Review the refreshed queue.');
      if (!actionsFor(person, row).includes(action))
        throw new Problem(403, 'Action unavailable for this role or request.');
      const [next, label] = {
        claim: ['claimed', 'Claimed'],
        close: ['closed', 'Closed'],
        reopen: ['open', 'Reopened'],
        release: ['open', 'Released'],
      }[action];
      const owner = next === 'open' ? null : action === 'claim' ? person.id : row.owner;
      const result = this.db
        .prepare(
          `UPDATE requests SET state=?,owner=?,version=version+1
        WHERE tenant=? AND id=? AND version=?`,
        )
        .run(next, owner, person.tenant, id, version);
      if (result.changes !== 1) throw new Problem(409, 'Request changed. Refresh and try again.');
      this.record(person.tenant, person.name, this.clock(), id, label, row.state, next);
    });
  }

  configure(person, hours, version) {
    if (person.role !== 'manager') throw new Problem(403, 'Only managers can change service targets.');
    if (!Number.isInteger(hours) || hours < 1 || hours > 72)
      throw new Problem(400, 'Enter whole hours from 1 to 72.');
    this.transaction(() => {
      const prior = this.db.prepare('SELECT sla FROM tenants WHERE id=?').get(person.tenant);
      const updated = this.db
        .prepare('UPDATE tenants SET sla=?, version=version+1 WHERE id=? AND version=?')
        .run(hours, person.tenant, version);
      if (updated.changes !== 1) throw new Problem(409, 'Service target changed. Review the new value.');
      this.record(
        person.tenant,
        person.name,
        this.clock(),
        'Target',
        'Adjusted',
        prior.sla + ' h',
        hours + ' h',
      );
    });
  }

  close() {
    this.db.close();
  }
}
