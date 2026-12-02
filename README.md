# AKAZ Sports Hub

This repository holds two things:

| Path | What it is | Status |
| --- | --- | --- |
| `src/`, `db/`, `scripts/`, `integration-tests/`, `nginx/`, `.github/`, `Dockerfile`, `docker-compose*.yml` | **Platform API** — the NestJS backend of the AKAZ Sports Hub super-app: court discovery, split-pay bookings, sign-in, payments, referee matches and skill ratings, ringers, venue manager console, academy, gear shop | Working, described below |
| `mobile/` | **App** (Flutter, English and Arabic) — for players, parents, venue managers and referees | Working — see `mobile/README.md` |
| `backend/`, `frontend/` | The existing B2B wholesale catalogue (FastAPI + MongoDB + React) | Unchanged |

The two are independent: they share no code, database or port.

---

## Platform API

A modular monolith (NestJS 10, TypeScript) on PostgreSQL 16 + PostGIS and Redis 7 + BullMQ.

### What is built

| Module | Folder | What it does |
| --- | --- | --- |
| Venues | `src/venues` | PostGIS radius search (`ST_DWithin`), venue detail, per-day slot availability in the venue's time zone |
| Bookings | `src/bookings` | 15-minute soft hold, equal or custom split between payers, cancellation with refund |
| Payments | `src/payments` | Payment attempts, escrow state machine, capture / void / refund, Tap and Checkout.com clients, a mock provider for local work |
| Webhooks | `src/webhooks` | Tap (`hashstring`) and Checkout.com (`Cko-Signature`) HMAC verification, idempotent processing |
| Matches | `src/matches` | Offline-first referee event batch sync, live score, 2-minute White Card sin-bin timers |
| Ringers | `src/ringers` | Substitute-player requests, invitations, and payment of a ringer's share |
| Ratings | `src/ratings` | Elo skill rating from referee-recorded matches, balanced teams from a booking's paid players |
| Manager | `src/manager` | Venue manager console: bookings, courts and prices, closures, earnings |
| Academy | `src/academy` | Training groups, enrolment of children or adults, weekly sessions, attendance, monthly fees |
| Shop | `src/shop` | Gear sold by each venue: stock, orders, card payment, pickup code, refunds |
| Notifications | `src/notifications` | Outbox of messages (SMS through Unifonic, email through Resend; written to the log in development) |
| Users | `src/users` | Home area, language, finding a friend by phone |
| Queues | `src/queues` | Redis connection, distributed lock, BullMQ producers |
| Workers | `src/workers` | Hold expiry (TTL), payment settlement, ringer recruitment, once-a-minute safety sweep |
| Auth | `src/auth` | Sign-in by phone code or email code, access tokens (1 hour) and refresh tokens (60 days, rotated), role guard (`PLAYER`, `PARENT`, `VENUE_MANAGER`, `REFEREE`, `ADMIN`) |

### How a split-pay booking works

1. `POST /v1/bookings` reserves the slot (`HOLD`) for `HOLD_MINUTES` (15) and creates one share per payer. Shares always add up to the total exactly; an indivisible remainder goes to the first payers one minor unit at a time.
2. Each payer calls `POST /v1/bookings/:id/shares/:shareId/pay` and is sent to the provider's hosted payment page.
   - `flow: "AUTHORIZE"` holds the amount on a credit card.
   - `flow: "CHARGE"` (default) takes it immediately — required for debit rails such as mada, NAPS, BenefitPay and OmanNet, which cannot hold funds.
3. The provider's webhook marks the share paid. When the **last** share is paid the booking becomes `CONFIRMED` and card holds are captured.
4. If the hold runs out first, the booking becomes `EXPIRED`, the court is free again, card holds are voided and charges refunded. The same happens to a payment that lands after the deadline, and to the second payment if a share is paid twice.

Double-booking is prevented in the database itself: `bookings` carries an `EXCLUDE USING gist (court_id WITH =, slot_range WITH &&)` constraint over live bookings, so two overlapping bookings on one court cannot both be stored whatever the application does. A short Redis lock per court sits in front of it to queue simultaneous requests; if Redis is down, bookings still work on the database guarantee alone.

No provider call runs inside a database transaction. Each capture, void or refund is claimed first (`… → *_PENDING`) and settled afterwards, and a sweep that runs every minute re-queues anything whose job was lost and flags provider actions that were never confirmed (`payment_attempts.needs_review`).

### Other areas in brief

- **Sign-in.** A code is sent by SMS or email, checked, and exchanged for an access token and a refresh token. Codes are stored hashed, expire after 5 minutes, allow 5 tries and are rate limited. With no SMS or email provider configured the code is written to the API log (`docker compose logs api --tail 30`); the process refuses to do that in production.
- **Ratings.** When a referee ends a match, each player's Elo rating moves once. Before kickoff the referee can split a booking's paid players into balanced teams.
- **Academy.** A venue creates a group (day, time, monthly fee, places). Sessions appear weekly. Parents enrol a child, the venue marks attendance and creates each month's fees, then records them paid (cash or bank) or waived. Online payment of fees is not built.
- **Gear shop.** A customer orders from one venue. Stock is held for 15 minutes while they pay by card, then they show a 6-digit pickup code at the venue. A paid order that is cancelled is refunded automatically. Order payments are kept apart from booking escrow; a once-a-minute sweep resends refunds that were never sent.

### Run it locally

You need Docker Desktop, and Flutter for the app.

```bash
cp .env.example .env          # set JWT_SECRET and POSTGRES_PASSWORD (on Windows: copy .env.example .env)
docker compose up --build -d  # Postgres + PostGIS, Redis, migrations, API on http://localhost:3000
curl http://localhost:3000/v1/health
```

The `migrate` service applies every new file in `db/migrations` each time you run `docker compose up`, so after pulling new code just run `docker compose up --build -d` again.

Then the app, from the `mobile` folder (not the repository root):

```bash
cd mobile
flutter pub get
flutter run -d windows --dart-define=API_BASE_URL=http://localhost:3000
```

Set `DEV_LOGIN=true` in `.env` to sign in as any seeded demo user without a code. Email sign-in codes appear in the API log.

`package-lock.json` is committed, so the Dockerfile and CI both use the reproducible `npm ci`.

Without Docker: `npm install`, start Postgres (with PostGIS) and Redis yourself, then `npm run db:migrate` and `npm run start:dev`.

`PAYMENT_PROVIDER=mock` (the default, refused in production) lets you run the whole flow without a payment account:

```bash
TOKEN=$(npm run -s dev:token -- 00000000-0000-4000-a000-000000000010 PLAYER)

# 1. hold a slot (pick a future date; 18:00 Doha time)
curl -s -X POST localhost:3000/v1/bookings -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"court_id":"00000000-0000-4000-d000-000000000001","starts_at":"2026-12-01T18:00:00+03:00","ends_at":"2026-12-01T19:00:00+03:00"}'

# 2. start the payment for the share id returned above
curl -s -X POST localhost:3000/v1/bookings/<booking-id>/shares/<share-id>/pay -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -d '{}'

# 3. play the provider's part
curl -s -X POST localhost:3000/v1/dev/payments/attempts/<attempt-id>/simulate -H 'Content-Type: application/json' -d '{"outcome":"CAPTURED"}'
```

### API

All routes are under `/v1` and need `Authorization: Bearer <token>` unless marked public.

| Method & path | Who | Purpose |
| --- | --- | --- |
| `GET /health` | public | Database and Redis status |
| `GET /venues/nearby?lat&lng&radius_km&sport&limit` | public | Venues around a point, nearest first |
| `GET /venues/:id` | public | Venue with its courts and rules (e.g. TF turf footwear) |
| `GET /courts/:id/availability?date=YYYY-MM-DD` | public | Slots of one local day, each available or not |
| `POST /bookings` | any user | Hold a slot and create the shares |
| `GET /bookings/mine` | any user | Bookings organized or shared by the caller |
| `GET /bookings/:id` | organizer, payers, venue manager, admin | Booking with shares and escrow status |
| `POST /bookings/:id/shares/:shareId/pay` | payer, organizer, admin | Returns `checkout_url` |
| `POST /bookings/:id/cancel` | organizer (until the venue's cut-off), venue manager, admin | Cancel and refund everyone |
| `POST /bookings/:id/ringer-requests` | organizer | Ask for N extra players |
| `GET /ringer-invites/mine` | any user | Invitations received |
| `POST /ringer-invites/:id/respond` | invited player | Accept or decline; first to accept get the places |
| `POST /auth/otp/request`, `POST /auth/otp/verify` | public | Sign in with a code sent by SMS |
| `POST /auth/email/request`, `POST /auth/email/verify` | public | Sign in with a code sent by email. A new address also sends `full_name` and `country` |
| `POST /auth/refresh`, `POST /auth/logout` | public (needs the refresh token) | Swap a refresh token for new tokens; end the session |
| `PATCH /users/me/location`, `PATCH /users/me/language`, `GET /users/lookup?phone=` | any user | Home area, language, find a friend by phone |
| `GET /manager/venues` | venue manager | Venues the caller manages |
| `GET /manager/venues/:id/bookings` | venue manager (own venue) | Bookings with who booked and how many have paid (default: today + 14 days) |
| `GET/POST /manager/venues/:id/courts`, `PATCH /manager/courts/:id` | venue manager (own venue) | List, add and edit courts, prices, hours. Hours, slot length and switching off are refused while bookings exist |
| `GET /manager/venues/:id/blocks`, `POST /manager/courts/:id/blocks`, `DELETE /manager/blocks/:id` | venue manager (own venue) | Close a court for a time. Cannot overlap a booking; the database enforces it |
| `GET /manager/venues/:id/earnings` | venue manager (own venue) | Confirmed/completed bookings by day, AKAZ commission and net. Payouts are not tracked yet |
| `POST /matches` | referee, venue manager, admin | Create a match |
| `GET /ratings/me` | any user | The caller's skill rating and last ten rated matches |
| `GET /academy/groups` | any user | Training groups open for enrolment, with spots left (filter by `venue_id`, `sport`) |
| `POST /academy/groups/:id/enrol` | any user | Enrol the caller or one of their children (`dependent_id`) |
| `GET/POST /academy/children` | any user | The caller's child profiles |
| `GET /academy/enrolments`, `GET /academy/enrolments/:id`, `POST /academy/enrolments/:id/leave` | any user | Their groups, attendance and fees |
| `/manager/venues/:id/academy/groups`, `/manager/academy/...` | `VENUE_MANAGER` | Groups, roster, weekly sessions, attendance, monthly fees (record cash/bank payment or waive) |
| `GET /shop/products`, `POST /shop/orders`, `GET /shop/orders[/:id]`, `POST /shop/orders/:id/cancel` | any user | Browse venue gear, order (stock is held 15 minutes for payment), follow and cancel orders |
| `/manager/venues/:id/shop/...`, `/manager/shop/...` | `VENUE_MANAGER` | Products and stock, orders; mark ready, hand over with the customer's 6-digit pickup code, cancel |
| `POST /shop/orders/:id/pay` | any user | Opens the provider's payment page for an unpaid order (immediate charge). A paid order that is cancelled is refunded automatically |
| `POST /dev/shop/payments/:id/simulate` | dev only | Plays the provider's part for a mock order payment (`CAPTURED` or `FAILED`) |
| `GET /referee/bookings?court_id=` | referee, venue manager, admin | Confirmed bookings around now with no match yet (to start a rated match from) |
| `POST /matches/:id/teams/auto`, `PUT /matches/:id/teams`, `GET /matches/:id/teams` | referee, venue manager, admin (GET also players in the match) | Split the booking's paid players into balanced teams, move players, read the teams. Only before kickoff |
| `GET /matches/:id` | any user | Match, events, active sin bins |
| `GET /matches/:id/sin-bins` | any user | Live White Card countdowns |
| `POST /matches/:id/events/batch` | match referee, admin | Idempotent offline sync (max 200 events) |
| `POST /webhooks/tap`, `POST /webhooks/checkout` | provider (HMAC-signed) | Payment notifications |

Errors have the shape `{ "code": "SLOT_TAKEN", "message": "…" }`; the app should branch on `code`.

Amounts are integers in minor units everywhere (`25000` = QAR 250.00, `30000` = BHD 30.000). Timestamps must carry a UTC offset.

### Database

- `db/migrations/001_initial_schema.sql` — schema, PostGIS and GiST indexes, the double-booking constraint, and `court_slot_violation()` (opening hours and slot alignment in the venue's time zone, including courts open past midnight).
- `db/migrations/002_seed_data.sql` — **demo data**: six venues across Qatar, Saudi Arabia, UAE, Bahrain and Oman, eleven courts, twelve users. Names, coordinates, prices and phone numbers are placeholders.
- `scripts/migrate.sh` applies migrations once each and records them in `schema_migrations`. Use `SKIP_SEED=true` in production.

`slot_range` is a `TSTZRANGE`, not the `TSRANGE` named in the master guide: the platform spans UTC+3 and UTC+4, and a range without a time zone would let two countries' bookings be compared wrongly.

### Tests

```bash
npm test                      # unit tests (186 at last count): split maths, money, webhook signatures, ratings, academy and shop rules, config
npm run db:check              # schema guarantees, straight in SQL (rolls back)
npm run test:integration      # end-to-end booking and payment flows through the real services against a *_test database
```

The integration suite covers the booking payment lifecycle (pay, confirm, capture, expire, cancel, refund, double payment, late payment, provider outage, amount mismatch), simultaneous requests for one slot, the referee sync and ringer recruitment. It replaces Redis and the payment providers with in-memory stand-ins and needs a migrated database whose name ends in `_test`.

### Configuration

See `.env.example`. The process refuses to start with a missing or invalid setting and lists every problem at once. `RUN_WORKERS=false` turns a replica into API-only; at least one process must run the workers.

### Going live with payments

1. Set `PAYMENT_PROVIDER` and the provider's keys.
2. Point the provider's webhook at `<PUBLIC_BASE_URL>/v1/webhooks/tap` or `/v1/webhooks/checkout`.
3. **Run every call once against the provider's sandbox.** The request shapes follow the providers' public API references, but they have not been exercised against a live sandbox yet. `src/payments/tap.gateway.ts` marks the fields to confirm.

### Deploying

| File | What it does |
| --- | --- |
| `.github/workflows/deploy.yml` | Pull request → typecheck, unit tests, migrations, SQL schema checks, integration tests, `shellcheck`, Docker build. Push to `main` → the same, then push the image to GHCR and deploy over SSH. |
| `docker-compose.prod.yml` | Production override: runs the published image instead of building on the host, stops publishing Postgres and Redis on any port, forces `SKIP_SEED=true`, caps container logs. |
| `nginx/conf.d/akaz.conf` | TLS termination, security headers, three rate-limit zones (reads, writes, provider webhooks), WebSocket upgrade for match timers. |
| `scripts/backup-postgres.sh` | Daily compressed `pg_dump -Fc`, verified with `pg_restore --list` before it is kept, 14-day retention. |

The deploy replaces only the `api` container (`--no-deps`), so Postgres and Redis keep running. Migrations are applied first and are idempotent. If the new container does not report healthy within 90 seconds the previous image is put back and the job fails.

**The deploy job is switched off** until there is a host to deploy to. To turn it on, add the secrets `SSH_HOST`, `SSH_USER`, `SSH_KEY`, `DEPLOY_PATH` (and `SSH_PORT` if it is not 22), then set the repository variable `DEPLOY_ENABLED` to `true`. Test and publish run either way. The host needs `docker-compose.yml`, `docker-compose.prod.yml` and a filled-in `.env` in `DEPLOY_PATH`; nothing else, and no copy of the source.

Install the backup as a cron job on the host and **copy the snapshots off it** — a backup on the same disk as the database is not a backup:

```cron
0 2 * * * DATABASE_URL=postgres://... /opt/akaz/scripts/backup-postgres.sh >> /var/log/akaz-backup.log 2>&1
```

### Not built yet

- **Push notifications.** Messages go out as SMS or email through the notifications outbox, and invitations are listed in the app, but nothing is pushed to the phone (FCM and APNs).
- **Real SMS.** Unifonic is written but unverified against its live API and not in use (cost); email sign-in is the working route. WhatsApp templates are not set up.
- **Real payment providers.** Tap and Checkout.com requests follow their public docs but have never run against a sandbox. Refund code for bookings and shop orders is in the same position.
- **Venue payouts** (what the platform owes each venue is shown as earnings, but payouts are not tracked), **online payment of academy fees**, and reminders for fees due.
- **Live match timers over WebSocket.** Sin-bin countdowns are served over HTTP with `server_time` for clock correction.
- **QR passes, IoT floodlights and turnstiles, POS sync, tournament brackets.**
- **Hosting.** No production host yet; the deploy job is switched off (see above).
- **Protected token storage on phones.** The app keeps sign-in tokens in ordinary app storage for now. Before a phone release it should use the system keychain or keystore.
- **Referee console** is English-only and football-only.
- **Ratings** are not recalculated if a score is corrected after the match was rated, and there is no leaderboard on purpose (privacy).
- **Rate limits** for sign-in are kept in memory, so they are per API instance. Use Redis before running several instances.
