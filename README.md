# ShowingStory

A realtor-led home showing app for Canadian buyers. Each buyer household gets one shared
"story" run by their realtor: shared listings, per-buyer offline capture during showings,
and a ranking that shows where partners agree and disagree. Launch region: Ontario (GTA pilot).

## Docs

- [Phase 1: Discovery](docs/phase-1-discovery.md): research, risks, decisions
- [Phase 2: Architecture](docs/phase-2-architecture.md): stack, data model, API, idempotency keys, NFRs
- [Phases 3–4: MVP scope and delivery plan](docs/phase-3-4-plan.md): epics, stories, acceptance criteria

## Layout

| Path | What |
|---|---|
| `packages/domain` | Pure TypeScript shared by app and API: land transfer tax, ranking, listing import parsers, orientation, day route, sync outbox |
| `apps/api` | Fastify API on PostgreSQL + PostGIS: auth, stories, consent, listings, showings, offline sync, ranking, CSV export, privacy |

## Running the tests

Requires Node 22, pnpm 10 and PostgreSQL 16 with PostGIS.

```sh
pnpm install
export TEST_DATABASE_ADMIN_URL=postgres://postgres:postgres@localhost:5432/postgres
pnpm -r typecheck
pnpm -r test
```

Each API test file creates and drops its own database.

## Running the API locally

```sh
cd apps/api
DATABASE_URL=postgres://postgres:postgres@localhost:5432/showstory \
JWT_SECRET=$(openssl rand -hex 32) pnpm dev
```

Sign-in codes and invitations are printed to the console in development.

## Ground rules

- Every state-changing call carries an idempotency key (see Phase 2 §8).
- Listing import keeps facts only: no scraping, no copying of photos or remarks.
- Staging before production, always.
