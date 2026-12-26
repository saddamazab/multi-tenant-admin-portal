# Relay · Multi-tenant review portal

[![Build and test](https://github.com/saddamazab/multi-tenant-admin-portal/actions/workflows/ci.yml/badge.svg)](https://github.com/saddamazab/multi-tenant-admin-portal/actions/workflows/ci.yml)

**Two workspaces have a request called R-410. What stops a reviewer in one workspace from closing the other one?**

Relay is a runnable insurance operations exercise built with React, TypeScript, Node.js and SQLite. It demonstrates the difference between identifying a user, deciding what that user may do and recording exactly what changed. All organizations, users and records are fictional.

![Manager queue and audit history for a fictional review](preview.png)

## Run the demo

Use Node.js 24 and npm. From the repository root, run

```sh
npm ci --ignore-scripts
npm run build
npm test
npm run demo
```

Open [127.0.0.1:4180](http://127.0.0.1:4180). **Demo mode lets any visitor choose any sample user. Keep it on loopback.** Choose Nora Bell for the manager view. The sign-out button returns to the identity picker.

For separate access keys, stop the demo and run `npm start`. The server prints one random key per user. Paste the key for the identity you want to test. These temporary development credentials rotate on restart. Use fictional data only. Neither mode is intended for public hosting.

## Try three failure cases

| Experiment | Steps | Expected result |
| --- | --- | --- |
| Same ID in two tenants | Claim R-410 as Nora. Sign out and select Sam Reed. | Sam sees Reed Freight, still unassigned. Nora sees Juniper Fleet and a claim event. |
| Concurrent claim | Restart the in-memory demo. Open two tabs as Nora and Leo. Claim R-410 in one, then press Claim in the stale tab. | The second write returns HTTP 409. The client reloads the queue and asks the reviewer to reconsider. Only one claim is recorded. |
| Configuration change | As Nora, set the service target to 9 hours. Switch to Ivy, then Sam. | Northwind flags open work at least 9 hours old. Ivy can read the change but cannot edit it. Summit keeps its 6-hour threshold. |

The four numbers above the queue are interactive filters. Overdue work overlaps the active queues. The age calculation uses wall-clock hours since the original intake, including weekends. Refresh to recalculate. All clocks are in UTC.

## How the boundary works

```mermaid
flowchart TD
  A[React client] -->|Bearer token and expected version| B[HTTP handler]
  B --> C[Resolve session on server]
  C --> D[Look up tenant and request ID]
  D --> E{Role, owner and version valid?}
  E -->|Yes| F[Update request and append event in one transaction]
  E -->|No| G[Reject without writing]
  F --> H[Return fresh workspace snapshot]
```

[server.js](server.js) accepts a fixed set of fields on each route. The session supplies the tenant and role. A client cannot select its authority with a tenant header or a request body field. A request ID outside the current tenant produces the same 404 as a nonexistent ID.

[store.js](store.js) uses a composite primary key of `(tenant, id)`. A write acquires a SQLite write lock, confirms the expected version and checks the transition. The update also conditions on that version. A journal failure rolls back the request or target change. Two triggers reject ordinary updates and deletes on the journal. A database administrator can still change the schema.

[client.tsx](client.tsx) uses the action list supplied by the server. The API checks the same policy again at write time. Sessions live in memory for 30 minutes. Signing out revokes the current token. Reloading the page forgets the client token.

| Role | Read queue and audit | Claim | Close or release | Reopen | Change target |
| --- | --- | --- | --- | --- | --- |
| Observer | Yes | No | No | No | No |
| Reviewer | Yes | Yes | Own requests | No | No |
| Manager | Yes | Yes | Any in tenant | Yes | Yes |

## Service contract

| Route | Input or response |
| --- | --- |
| POST /api/session | JSON with `pass`. Demo mode also allows a fixture ID. Returns a bearer token. |
| GET /api/workspace | Identity, settings, requests, allowed transitions and the latest 100 journal entries for this tenant |
| PATCH /api/requests/R-410 | `{"action":"claim","version":1}` |
| PATCH /api/config | `{"sla":9,"version":1}` |
| DELETE /api/session | Revoke the bearer token |

Workspace reads and writes require the Authorization header with the bearer token. Mutations require JSON, except sign-out. Versions start at one and advance independently per request and configuration. An invalid transition returns 403. Stale versions return 409.

## Persistence and containers

By default, stopping the process discards the data. For a local database that survives restarts, run `DB_FILE=relay.db npm start` in a POSIX shell. The seed runs once per workspace. Never commit a working database.

```sh
docker build -t relay-review .
docker run --rm -p 127.0.0.1:4180:4180 relay-review
```

The container builds the client, runs the tests and starts in access-key mode as a non-root user. Read the temporary credentials from its terminal. To run the identity picker locally, append `node server.js --demo` to the run command.

## Verification and limits

[api.test.js](api.test.js) uses real HTTP requests and SQLite, including a forced journal failure, two competing claims and a restart against a temporary file. The build type-checks the React app before bundling. The automated suite covers the API and store. The three scenarios above are a manual UI check.

SQLite keeps this exercise reproducible. A single process and synchronous database calls are a poor fit for sustained concurrent writes. A production design would need a real identity provider, key and session controls, rate limits, database-level tenant policies, pagination and a separately protected audit sink. This journal records successful state changes. It does not record sign-ins or rejected requests.
