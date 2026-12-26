import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Activity,
  ArrowRight,
  ArrowUpRight,
  BriefcaseBusiness,
  Building2,
  CheckCircle2,
  ChevronRight,
  CircleAlert,
  Clock3,
  FileCheck2,
  Inbox,
  Layers3,
  LockKeyhole,
  LogOut,
  RefreshCw,
  Search,
  Settings2,
  ShieldCheck,
  UserRound,
  UserRoundCheck,
} from 'lucide-react';

type Actor = { name: string; role: 'manager' | 'reviewer' | 'observer' };
type Persona = Actor & { id: string; workspace: string };
const labels = {
  claim: 'Claim request',
  release: 'Release',
  close: 'Close request',
  reopen: 'Reopen request',
};
type Case = {
  id: string;
  title: string;
  company: string;
  created: number;
  state: 'open' | 'claimed' | 'closed';
  owner: string | null;
  mine: boolean;
  late: boolean;
  version: number;
  actions: (keyof typeof labels)[];
};
type Entry = {
  seq: number;
  actor: string;
  at: number;
  target: string;
  action: string;
  before: string;
  after: string;
};
type Snapshot = {
  now: number;
  identity: Actor;
  config: { name: string; sla: number; version: number };
  cases: Case[];
  log: Entry[];
};
type Login = { token: string; state: Snapshot };

class Failure extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
async function request<T>(path: string, token = '', method = 'GET', data?: object): Promise<T> {
  const res = await fetch('/api/' + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }) },
    body: data && JSON.stringify(data),
    signal: AbortSignal.timeout(10000),
  });
  const value = await res.json();
  if (!res.ok) throw new Failure(res.status, value.error);
  return value;
}

const initials = (name: string) =>
  name
    .split(' ')
    .map((s) => s[0])
    .join('');
const time = (ms: number) =>
  new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'UTC',
  }).format(ms);
function message(error: unknown) {
  return error instanceof Failure
    ? error.message
    : 'Connection lost. Refresh to confirm the latest state.';
}

function Brand() {
  return (
    <div className="brand">
      <Layers3 size={27} strokeWidth={2.2} />
      Relay
    </div>
  );
}

function SignIn({ onLogin, notice }: { onLogin: (s: Login) => void; notice: string }) {
  const [people, setPeople] = useState<Persona[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(notice);
  useEffect(() => {
    request<Persona[]>('personas')
      .then(setPeople)
      .catch((error) => setError(message(error)));
  }, []);
  async function enter(data: object) {
    setBusy(true);
    try {
      const { token } = await request<{ token: string }>('session', '', 'POST', data);
      onLogin({ token, state: await request<Snapshot>('workspace', token) });
    } catch (error) {
      setError(message(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="login">
      <article>
        <header>
          <Brand />
          <small>Review operations</small>
        </header>
        {people.length ? (
          <>
            <h1>Choose a workspace</h1>
            <p>Local demo · Each identity has its own access level. All records are fictional.</p>
            {Array.from(new Set(people.map((p) => p.workspace))).map((workspace) => (
              <section key={workspace}>
                <h2>{workspace}</h2>
                {people
                  .filter((p) => p.workspace === workspace)
                  .map((p) => (
                    <button
                      className="persona"
                      disabled={busy}
                      key={p.id}
                      onClick={() => enter({ fixture: p.id })}
                    >
                      <span className="avatar">{initials(p.name)}</span>
                      {p.name}
                      <small>{p.role}</small>
                      <ArrowRight />
                    </button>
                  ))}
              </section>
            ))}
          </>
        ) : (
          <>
            <h1>Open your workspace</h1>
            <p>
              Paste one of the temporary access keys printed by the local server. Refreshing this tab
              clears your session.
            </p>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const pass = new FormData(e.currentTarget).get('key');
                void enter({ pass: String(pass).trim() });
              }}
            >
              <label>
                Access key
                <input type="password" name="key" autoComplete="off" required />
              </label>
              <button className="primary" disabled={busy}>
                Sign in <ArrowRight />
              </button>
            </form>
          </>
        )}
        {error && <p role="alert">{error}</p>}
      </article>
    </main>
  );
}

const states = { open: 'Unassigned', claimed: 'In review', closed: 'Closed' };
function Status({ row }: { row: Case }) {
  return <span className={'state ' + row.state}>{states[row.state]}</span>;
}

function History({ entries }: { entries: Entry[] }) {
  return (
    <ol className="timeline">
      {entries.map((item) => (
        <li key={item.seq}>
          <b>{item.action}</b> by {item.actor}
          <time>{time(item.at)} UTC</time>
        </li>
      ))}
    </ol>
  );
}

function Queue({
  state,
  mutate,
  busy,
}: {
  state: Snapshot;
  mutate: (path: string, body: object) => void;
  busy: boolean;
}) {
  const [active, setActive] = useState('All requests');
  const [selected, setSelected] = useState('');
  const [search, setSearch] = useState('');
  const [reverse, setReverse] = useState(false);
  const [showDetail, setShowDetail] = useState(false);
  const filters = [
    { name: 'All requests', test: () => true, Icon: Inbox },
    { name: 'In review', test: (r: Case) => r.state === 'claimed', Icon: UserRoundCheck },
    { name: 'Overdue', test: (r: Case) => r.late, Icon: Clock3 },
    { name: 'Closed', test: (r: Case) => r.state === 'closed', Icon: CheckCircle2 },
  ];
  const filter = filters.find((f) => f.name === active)!;
  const rows = state.cases.filter(
    (r) =>
      filter.test(r) &&
      [r.company, r.title, r.id, r.owner].some((value) =>
        value?.toLowerCase().includes(search.trim().toLowerCase()),
      ),
  );
  if (reverse) rows.reverse();
  const row = rows.find((r) => r.id === selected) ?? rows[0];
  const entries = state.log.filter((e) => e.target === row?.id);
  return (
    <>
      <div className="cards">
        {filters.map(({ name, test, Icon }) => (
          <button
            className="card"
            key={name}
            aria-pressed={name === active}
            onClick={() => {
              setActive(name);
              setSelected('');
              setShowDetail(false);
            }}
          >
            <span>
              <Icon />
              {name}
            </span>
            <b>{state.cases.filter(test).length}</b>
          </button>
        ))}
      </div>
      <div className="split">
        <section className="panel queue">
          <div className="tools">
            <label className="search">
              <Search />
              <input
                type="search"
                placeholder="Find a request"
                aria-label="Find a request"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setShowDetail(false);
                }}
              />
            </label>
            <select
              aria-label="Sort by age"
              value={reverse ? 'new' : 'old'}
              onChange={(e) => setReverse(e.target.value === 'new')}
            >
              <option value="old">Oldest first</option>
              <option value="new">Newest first</option>
            </select>
          </div>
          <div className="row headings">
            <span>Request</span>
            <span>Owner</span>
            <span>Status</span>
            <span />
          </div>
          {rows.map((r) => (
            <button
              className="row record"
              key={r.id}
              aria-pressed={r.id === row?.id}
              onClick={() => {
                setSelected(r.id);
                setShowDetail(true);
              }}
            >
              <span>
                <b>{r.title}</b>
                <small>
                  {r.id} · {r.company}
                </small>
              </span>
              <span className="owner">{r.owner || '—'}</span>
              <span>
                <Status row={r} />
                {r.late && <small className="warn">Overdue</small>}
              </span>
              <ChevronRight />
            </button>
          ))}
          {!rows.length && <p className="empty">No requests match this view.</p>}
        </section>
        {row && (
          <section className={'panel detail ' + (showDetail ? 'visible' : '')}>
            <button className="back" onClick={() => setShowDetail(false)}>
              ← Back to requests
            </button>
            <div className="eyeline">
              <b>{row.id}</b>
              <Status row={row} />
            </div>
            <h2>{row.title}</h2>
            <p>{row.company}</p>
            <dl>
              <dt>
                <UserRound />
                Owner
              </dt>
              <dd>
                {row.owner || 'Unassigned'}
                {row.mine && ' (you)'}
              </dd>
              <dt>
                <BriefcaseBusiness />
                Received
              </dt>
              <dd>{time(row.created)}</dd>
              <dt>
                <Clock3 />
                Target
              </dt>
              <dd className={row.late ? 'warn' : ''}>
                {row.late ? 'Overdue · ' : ''}
                {state.config.sla} h
              </dd>
            </dl>
            <div className="controls">
              {row.actions.map((action) => (
                <button
                  key={action}
                  disabled={busy}
                  className={action === 'release' ? '' : 'primary'}
                  onClick={() => mutate('requests/' + row.id, { action, version: row.version })}
                >
                  {labels[action]}
                  {action !== 'release' && <ArrowUpRight />}
                </button>
              ))}
              {!row.actions.length && (
                <small>
                  <LockKeyhole />
                  No actions available for this role
                </small>
              )}
            </div>
            <h3>Recent activity</h3>
            {entries.length ? <History entries={entries} /> : <p>No entries in the latest 100 events.</p>}
          </section>
        )}
      </div>
    </>
  );
}

const tabs = [
  { name: 'Review queue', Icon: FileCheck2 },
  { name: 'Audit trail', Icon: Activity },
  { name: 'Service target', Icon: Settings2 },
];
function Workspace({ login, leave }: { login: Login; leave: (s: string) => void }) {
  const [state, setState] = useState(login.state);
  const [tab, setTab] = useState('Review queue');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const { identity, config, log } = state;
  async function run(path: string, body?: object) {
    setBusy(true);
    setNotice('');
    setError('');
    try {
      if (path === 'session') {
        await request(path, login.token, 'DELETE');
        leave('');
        return;
      }
      setState(await request<Snapshot>(path, login.token, body ? 'PATCH' : 'GET', body));
      setNotice(body ? 'Change recorded in the audit trail.' : 'Workspace refreshed.');
    } catch (e) {
      if (e instanceof Failure && e.status === 401) {
        leave(e.message);
        return;
      }
      if (e instanceof Failure && e.status === 409) {
        try {
          setState(await request<Snapshot>('workspace', login.token));
        } catch {
          setError('Refresh to see the latest version.');
          return;
        }
      }
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="shell">
      <aside>
        <Brand />
        <nav>
          {tabs.map(({ name, Icon }) => (
            <button
              key={name}
              aria-current={tab === name ? 'page' : undefined}
              disabled={busy}
              onClick={() => {
                setTab(name);
                setNotice('');
                setError('');
              }}
            >
              <Icon />
              {name}
            </button>
          ))}
        </nav>
        <div className="safe">
          <ShieldCheck />
          <b>Local sandbox</b>
          <small>Fictional records only</small>
        </div>
      </aside>
      <main>
        <header className="bar">
          <Building2 />
          <b>{config.name}</b>
          <span className="avatar">{initials(identity.name)}</span>
          <span className="user">
            {identity.name}
            <small>{identity.role}</small>
          </span>
          <button aria-label="Sign out" title="Sign out" disabled={busy} onClick={() => run('session')}>
            <LogOut />
          </button>
        </header>
        <div className="content">
          <div className="page-title">
            <div>
              <h1>{tab}</h1>
              <p>
                {time(state.now)} UTC · {config.sla} h target
              </p>
            </div>
            <button className="refresh" disabled={busy} onClick={() => run('workspace')}>
              <RefreshCw />
              Refresh
            </button>
          </div>
          {notice && <p role="status">{notice}</p>}
          {error && (
            <p role="alert">
              <CircleAlert />
              {error}
            </p>
          )}
          {tab === 'Review queue' ? (
            <Queue state={state} busy={busy} mutate={run} />
          ) : tab === 'Audit trail' ? (
            <section className="panel audit">
              <h2>Latest 100 workspace events</h2>
              <table>
                <thead>
                  <tr>
                    <th>Time (UTC)</th>
                    <th>Actor</th>
                    <th>Target</th>
                    <th>Action</th>
                    <th>Change</th>
                  </tr>
                </thead>
                <tbody>
                  {log.map((e) => (
                    <tr key={e.seq}>
                      <td>{time(e.at)}</td>
                      <td>{e.actor}</td>
                      <td>{e.target}</td>
                      <td>{e.action}</td>
                      <td>
                        {e.before} → {e.after}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          ) : (
            <section className="panel settings">
              <h2>Review deadline</h2>
              <p>
                Flag active requests once their age reaches this threshold. It applies immediately to
                existing and new requests in {config.name}. Reopening keeps the original intake time.
              </p>
              {identity.role === 'manager' ? (
                <form
                  key={config.version}
                  onSubmit={(event) => {
                    event.preventDefault();
                    void run('config', {
                      sla: Number(new FormData(event.currentTarget).get('hours')),
                      version: config.version,
                    });
                  }}
                >
                  <label>
                    Hours (1–72)
                    <input
                      required
                      name="hours"
                      type="number"
                      min="1"
                      max="72"
                      defaultValue={config.sla}
                    />
                  </label>
                  <button className="primary" disabled={busy}>
                    Save target
                  </button>
                </form>
              ) : (
                <p>
                  <LockKeyhole /> Only managers can update this target.
                </p>
              )}
            </section>
          )}
        </div>
      </main>
    </div>
  );
}

function App() {
  const [login, setLogin] = useState<Login | null>(null);
  const [notice, setNotice] = useState('');
  return login ? (
    <Workspace
      login={login}
      leave={(s) => {
        setLogin(null);
        setNotice(s);
      }}
    />
  ) : (
    <SignIn onLogin={setLogin} notice={notice} />
  );
}

createRoot(document.getElementById('root')!).render(<App />);
