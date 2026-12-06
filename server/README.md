# YourSmartPrint API

Backend for YourSmartPrint. Node.js + TypeScript, Express 5, PostgreSQL (Prisma 7), Redis.

## Run it locally

```bash
docker compose up -d          # from the repo root: Postgres on 5433, Redis on 6379
cd server
cp .env.example .env          # first time only
npm install
npm run db:generate
npm run db:migrate            # create the tables
npm run dev                   # http://127.0.0.1:4000
```

Check it: `curl http://127.0.0.1:4000/health/ready` should return `{"status":"ok",...}`.

## Scripts

| Script | What it does |
|---|---|
| `npm run dev` | Start with auto-reload |
| `npm test` | Run the test suite (needs `docker compose up -d`; uses a separate `yoursmartprint_test` database that it wipes) |
| `npm run typecheck` | Type-check without building |
| `npm run build` / `npm start` | Production build and start |
| `npm run db:migrate` | Create and apply a migration (development) |
| `npm run db:deploy` | Apply migrations (production) |
| `npm run audit` | Check production dependencies for known vulnerabilities |
| `npm run printer -- add --code LAG-001 --name "…"` | Add a printer station and show its key once. Also `list`, `new-key CODE`, `disable CODE`, `enable CODE` (see `scripts/printer.ts`) |

## API (accounts, documents, print jobs, wallet, printers)

All routes are under `/api/v1`. Errors always look like `{"error": {"code", "message", "requestId", "details?"}}`.

| Route | Auth | What it does |
|---|---|---|
| `POST /auth/signup` | – | `{fullName, email, phone, password, acceptTerms: true}` → 201 `{user, accessToken, expiresIn}` + refresh cookie |
| `POST /auth/login` | – | `{email, password}` → 200, same as signup |
| `POST /auth/refresh` | cookie | New access token and a new refresh cookie. 409 `REFRESH_CONFLICT` means another tab won the race: retry once |
| `POST /auth/logout` | cookie | Signs this device out → 204 |
| `POST /auth/logout-all` | bearer | Signs every device out → 204 |
| `POST /auth/forgot-password` | – | `{email}` → always 202, emails a link to `APP_URL/reset-password#token=…` if the account exists |
| `POST /auth/reset-password` | – | `{token, password}` → 204, signs every device out |
| `POST /auth/change-password` | bearer | `{currentPassword, newPassword}` → 204, signs other devices out |
| `GET /users/me` | bearer | `{user}` |
| `PATCH /users/me` | bearer | Any of `{firstName, lastName, phone, preferences: {defaultDoubleSided, bwEconomyMode}}` |
| `POST /documents` | bearer | The file itself as the body, its name URL-encoded in `X-File-Name` → 201 `{document}` with the server's page count |
| `GET /documents` | bearer | `{documents}`: your documents that aren't deleted or expired, newest first |
| `GET /documents/:id` | bearer | `{document}` |
| `GET /documents/:id/file` | bearer | The file, as a download |
| `DELETE /documents/:id` | bearer | → 204. The stored file is removed straight after |

A document is `{id, name, contentType, sizeBytes, pageCount, createdAt, expiresAt}`. Uploads can be PDF, JPG or PNG, up to `UPLOAD_MAX_MB` (10 MB). Word files must be saved as PDF first. Errors: 413 `FILE_TOO_LARGE`, 415 `UNSUPPORTED_FILE_TYPE`, 422 `UNREADABLE_DOCUMENT` / `PROTECTED_DOCUMENT` / `TOO_MANY_PAGES`, 409 `TOO_MANY_DOCUMENTS` (more than `MAX_DOCUMENTS_PER_USER`), 404 `DOCUMENT_NOT_FOUND`.

**How the frontend should use it.** Keep the access token in memory only (not localStorage), send it as `Authorization: Bearer …`, and call `/auth/refresh` with `credentials: 'include'` on page load and when a request returns 401. The refresh token lives in an HttpOnly cookie that JavaScript can't read. Only let one refresh run at a time across tabs.

Passwords need 8+ characters, an uppercase letter and a number (the reset screen's rules). Phone numbers are stored as E.164 (`08123456789` → `+2348123456789`).

**Deploying.** Serve the API from the same site as the frontend: for example, proxy `/api/*` through Netlify's `_redirects` to the API host. The refresh cookie then stays `SameSite=Lax` and works in Safari, which blocks cookies from other sites. If the API must stay on a separate site, set `COOKIE_SAMESITE=none`, and expect some browsers to sign users out on reload.

| Route | Auth | What it does |
|---|---|---|
| `GET /print-jobs/pricing` | bearer | `{currency, pricePerPageKobo: {BW: {A4, A3, LETTER}, COLOR: {...}}}` |
| `POST /print-jobs/quote` | bearer | Same body as creating a job → `{quote}` with pages, sheets and total. Creates nothing |
| `POST /print-jobs` | bearer | `{items: [{documentId, pageRange?}], colorMode: BW\|COLOR, paperSize: A4\|A3\|LETTER, copies: 1-100, doubleSided}` → 201 `{job}`. Send an `Idempotency-Key` header so a retry returns the same job (200) |
| `GET /print-jobs?limit=&cursor=` | bearer | `{jobs, nextCursor}`, newest first. Pass `nextCursor` back for the next page |
| `GET /print-jobs/:id` | bearer | `{job}` |
| `POST /print-jobs/:id/cancel` | bearer | Cancels an unpaid job → `{job}`; 409 `JOB_NOT_CANCELLABLE` otherwise |

**Print jobs.** Money is always in kobo (N1 = 100 kobo). Prices per printed page side are in `src/modules/printJobs/pricing.ts` (B&W N200, colour N300; A3 double). Double-sided costs the same per side and only saves paper. Page ranges look like `1-5, 8, 11-13`; overlaps are charged once. A new job is `AWAITING_PAYMENT` and expires after `UNPAID_JOB_TTL_HOURS` (24), or sooner if a document expires first. A document can't be deleted while an unfinished job uses it (409 `DOCUMENT_IN_USE`), and a paid job's documents are kept until it's printed.

| Route | Auth | What it does |
|---|---|---|
| `GET /wallet` | bearer | `{wallet: {balanceKobo, currency}, limits, paymentsEnabled}` |
| `GET /wallet/transactions?limit=&cursor=` | bearer | `{transactions, nextCursor}`: the ledger, newest first |
| `POST /wallet/topups` | bearer | `{amountKobo, returnTo?}` → 201 `{payment, authorizationUrl}`. Send the browser to `authorizationUrl` (Paystack checkout) |
| `POST /wallet/topups/:reference/verify` | bearer | Checks with Paystack and credits if paid → `{payment, wallet}`. Called by `/wallet/topup-complete` |
| `POST /print-jobs/:id/pay` | bearer | Pays from the wallet → `{job, wallet}` with the job `QUEUED` and a 7-digit `collectionCode`. 402 `INSUFFICIENT_FUNDS` with `details.shortfallKobo` |
| `POST /webhooks/paystack` | signature | Paystack's `charge.success` webhook |

### Printers (Phase 6)

Three kinds of caller: the student's phone (bearer), the printer's touchscreen and the Pi agent (both send `Authorization: Printer ysp_prn_…`, the key from `npm run printer -- add`).

| Route | Auth | What it does |
|---|---|---|
| `GET /printers` | bearer | `{printers}`: each with `online`, `ready`, `problems` (like "Paper jam") and what it can print |
| `POST /printers/connect` | bearer | `{token}` from the QR code on a printer screen → `{printer}`. 410 `QR_EXPIRED` (old or already used), 409 `PRINTER_BUSY` |
| `GET /printers/session` | bearer | `{connected, printer, sent}`: which printer you're signed in at and how your printing is going |
| `POST /printers/disconnect` | bearer | Signs you out of the printer screen → 204 |
| `GET /terminal/screen` | printer | What the screen shows: printer status, a fresh QR link (`APP_URL/connect#t=…`) or the signed-in student's first name and jobs |
| `POST /terminal/sign-in` | printer | `{code}` (the 7-digit collection code) → signs in with only that job. 404 `CODE_NOT_FOUND` with `details.attemptsLeft`, 429 `KEYPAD_LOCKED` |
| `POST /terminal/touch` | printer | Someone tapped the screen: keeps the session open |
| `POST /terminal/print` | printer | `{jobIds}` → sends them to this printer. 503 `PRINTER_OFFLINE`, 422 `PRINTER_CANNOT_PRINT` (colour on a mono printer…) |
| `POST /terminal/sign-out` | printer | → 204 |
| `POST /agent/heartbeat` | printer | `{state: idle\|processing\|stopped, reasons: [IPP printer-state-reasons]}` → 204. Every ~10s |
| `POST /agent/recover` | printer | At agent start: fails and refunds jobs it was printing → `{failed}` |
| `POST /agent/jobs/claim` | printer | The next released job → `{job}`, or 204 |
| `GET /agent/jobs/:id/items/:position/file` | printer | The file to print (check it against the job's `sha256`) |
| `POST /agent/jobs/:id/done` | printer | Printed → 204. The collection code stops working |
| `POST /agent/jobs/:id/fail` | printer | `{reason}` → 204. The student is refunded (once) |

**How a print happens.** The student pays (job `QUEUED`). At the printer they scan the QR code with the phone (signs in with all their waiting jobs) or type the collection code on the keypad (only that job). The jobs appear on the printer screen; tapping Print releases them to that printer. The Pi agent (`agent/`) claims them, prints through CUPS, and reports done or failed. The screen signs out after 60 seconds without a tap, and after printing. The Pi setup is in `agent/README.md`.

**Wallet and Paystack.** Credit is only added once Paystack confirms a payment: by the student returning to `/wallet/topup-complete` (the server asks Paystack), by Paystack's signed webhook, or by a timer that re-checks unconfirmed payments every 15 minutes. All three are safe to run together; a payment is credited once. Every change to a balance is written with a ledger entry in one transaction, the database refuses negative balances, and a job can be paid once and refunded once. Cancelling a paid job before it prints refunds it to the wallet. Wallet money is print credit only; it can't be withdrawn. Limits: `WALLET_MIN_TOPUP_NAIRA` (100), `WALLET_MAX_TOPUP_NAIRA` (50,000), `WALLET_MAX_BALANCE_NAIRA` (100,000).

**Setting up Paystack.** Put the secret key (Settings → API Keys & Webhooks) in `PAYSTACK_SECRET_KEY`; without it, top-ups are switched off. Production needs the live key (`sk_live_…`) and the webhook URL set in the Paystack dashboard to `https://<api host>/api/v1/webhooks/paystack`. In local development Paystack can't reach the webhook, which is fine: the return page and the timer confirm payments. Paystack's fee comes out of what Paystack pays you; students are credited the full amount.

**File storage.** Development keeps uploads in `server/storage/` (gitignored). Production must use `STORAGE_DRIVER=s3`, which works with Cloudflare R2 or AWS S3:

1. Create a **private** bucket (no public access; files are only served through the API).
2. Create an API token limited to that bucket with read and write access.
3. Set `S3_BUCKET`, `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY`. For R2 also set `S3_ENDPOINT=https://<account id>.r2.cloudflarestorage.com` and leave `S3_REGION=auto`; for AWS set `S3_REGION` to the bucket's region.

`/health/ready` checks storage too. Documents are deleted automatically `DOCUMENT_RETENTION_DAYS` (7) days after upload; a cleanup job runs every 15 minutes.

## Security rules this codebase follows

- **Config is checked at startup.** `src/config/env.ts` declares every setting. A missing or unsafe value stops the server, and the error never prints the value itself.
- **Strict headers on every response**, and `Cache-Control: no-store`.
- **CORS allowlist.** Only the origins in `CORS_ORIGINS` can read responses. State-changing requests that a browser marks as coming from any other site are refused with 403.
- **Rate limits are stored in Redis**, so they hold across every server instance. `TRUST_PROXY` must match the real number of proxies, or clients could fake their IP.
- **Validate all input** with `validate()` and `z.strictObject`, and read it from `res.locals.validated`. Never trust prices or amounts sent by the client.
- **Throw `AppError` for errors the client should see.** Anything else becomes a generic 500 and is logged in full.
- **Never log secrets.** Headers and query strings are not logged, and password and token fields are redacted. Don't put tokens in URLs.
- **Passwords are hashed with Argon2id** and never logged or returned. Login gives the same answer for a wrong password and an unknown email, and takes the same time.
- **Refresh tokens rotate on every use** and are stored only as SHA-256 hashes. Replaying an old one signs that whole session out. Every authenticated request also checks the session still exists, so logouts take effect at once.
- **Login, signup and reset limits fail closed**: if Redis is down they answer 503 instead of allowing unlimited guesses. Ten wrong passwords lock that account for 15 minutes; reset emails are limited to 3 an hour per address.
- **Reset links expire in 30 minutes, work once, and keep the token after `#`** so it never reaches a server log.
- **Users can't set their own role, email or any other field they shouldn't**: the routes accept only listed fields.
- **Uploaded files are checked by their contents**, not by the name or type the browser sends. Page counts (and so prices) come from the server. Nothing is read from an upload until the user is signed in, and compressed uploads are refused.
- **Each student sees only their own documents.** Someone else's document gets the same 404 as one that doesn't exist. Storage keys are random and never contain the file name.
- **Prices come from the server.** A job's price is worked out from the server's page counts and price table, and locked when the job is created. Prices and page counts sent by the browser are rejected.
- **Money is only credited when Paystack confirms it**, never because the browser says so. Webhooks are accepted only with a valid Paystack signature. Amounts are checked against what we asked for. Balances can't go below zero (a database rule), and every change has a matching ledger entry.
- **Documents expire.** They're personal, so they're deleted after the retention period, and deleting one removes the stored file too (retried until it succeeds).
- **Printers have their own keys**, stored only as SHA-256 hashes, and only work on printer routes. A disabled printer is cut off at once. The screen takes its key from the address after `#` and keeps it in the browser, so it never reaches a server log.
- **QR codes last 45 seconds and work once** (a used code is refused), and a printer screen serves one student at a time. The screen shows only a first name and file names.
- **The keypad locks for 5 minutes after 5 wrong codes**, on top of a per-printer rate limit that fails closed.
- **A job can only be sent to a printer from that printer's screen**, by a signed-in student, and only if the printer is online and can print its settings. An agent can only see and report jobs sent to its own printer.
- **A job that fails is refunded once**, including jobs cut off when the agent restarts.
- **Exact dependency versions** (`--save-exact`), and audit after adding any.

Every rule has a test in `tests/` that tries to break it. Add one whenever you add a rule.
