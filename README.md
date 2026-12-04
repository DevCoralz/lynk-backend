# Lynk

Lynk is a chat product with one shared backend for Web, iOS and Android.

## Layout

```
backend/    Node.js + TypeScript API (Fastify, Postgres, Socket.IO)
```

Future Python services go next to `backend/` (for example `services/`) and share the
same Postgres database.

## Backend quick start

```bash
cd backend
npm ci
cp .env.example .env          # set DATABASE_URL, APP_DATABASE_URL, JWT_SECRET
npm run db:migrate
npm run dev                   # http://localhost:3000
```

`scripts/local-db-setup.sql` creates the two Postgres roles the API expects:
`lynk` (owner, runs migrations) and `lynk_app` (restricted, every user query runs
under row level security).

With Docker, `backend/docker-compose.yml` does the same setup for you: Postgres
with both roles, migrations, then the API.

```bash
cd backend
docker compose up --build      # API on http://localhost:3000
docker compose down -v         # stop and drop the database volume
```

`JWT_SECRET` falls back to a development value, so override it for anything
shared: `JWT_SECRET=$(openssl rand -hex 32) docker compose up --build`. Wallet and
media features stay disabled until their secrets are set (see `.env.example`).


For a full local stack with a throw-away database and two seeded accounts:

```bash
cd backend
npm run build && node scripts/demo-server.mjs
```

The demo API listens on `:3001` (override with `LYNK_DEMO_API_PORT`) and seeds
`ava@lynk.app` and `ben@lynk.app`, both
with the password `Password123!`. It sends no email, so verification codes for
new sign-ups are printed in its log.

## Tests

```bash
cd backend
npm test
```

The suite boots its own throw-away Postgres (no local database needed), applies the
migrations and drives the real Fastify app. `test/phase1.test.mjs` covers auth and
profiles, `test/phase2.test.mjs` covers profile setup, discovery, conversations,
messages and the Socket.IO path, `test/phase3.test.mjs` covers media and
`test/bots.test.mjs` covers the bot platform.

## Background workers

The API process also runs two in-process timers. They are started in
`src/server.ts` after the app is built and before it starts listening, and on
`SIGINT`/`SIGTERM` they are stopped first: the timer is cleared and the tick
already running is allowed to finish before Socket.IO, Fastify and the pools
close.

- `scheduled-messages` (every `SCHEDULED_MESSAGES_INTERVAL_MS`, default 30s):
  sends scheduled messages whose `send_at` has passed and marks them `sent` or
  `failed`, checking membership again at send time.
- `webhook-delivery` (every `WEBHOOK_RETRY_INTERVAL_MS`, default 15s): retries bot
  webhook updates that are still undelivered. Retries are bounded (5 passes,
  and only within an hour of the update being created) and only updates that
  were queued for a webhook are retried, so bots on long polling are untouched.

Set `WORKERS_ENABLED=false` for a process that should only serve HTTP. These
workers assume one API process (there is no cross-process claim or lock), so
running several API replicas would need a leader or a `FOR UPDATE SKIP LOCKED`
claim first.

`GET /health` answers 200 while the process is up and now includes each
worker's state; its `status` becomes `degraded` if a worker is stopped or its
last tick failed. `GET /ready` answers 503 unless the database responds and the
workers are healthy, so a load balancer can take an instance out of rotation.

## What is implemented

Phase 1 - accounts:

- Email registration, 6-digit email verification, login, logout
- Rotating refresh tokens with reuse detection, password reset
- JWT access tokens, role guards, per-IP rate limits
- Own-profile read/update/delete, public profile by id
- Row level security for all user-owned tables

Phase 2 - text chat:

- Profile setup (username, name, date of birth, bio, profile picture URL) with an
  age floor of 13 and a profile gate on chat and discovery
- Username rules, live availability check, one change per 30 days
- User discovery by username and exact email
- 1-to-1 conversations (never duplicated), per-user hide/leave
- Text messages (max 5,000 characters, HTML stripped), keyset pagination,
  read markers, unread counts, soft delete
- Real-time delivery over Socket.IO: `message:new`, `message:read`, `typing`,
  `user:online`, `user:offline`; REST history is the fallback after a disconnect

Not in Phase 2: groups, attachments, voice/video, blocking, profile picture uploads.

## API surface

All endpoints are under `/api/v1` and need `Authorization: Bearer <access_token>`
unless noted.

| Method | Path | Purpose |
| --- | --- | --- |
| POST | `/auth/register`, `/auth/login`, `/auth/refresh`, `/auth/logout` | Sessions (public) |
| POST | `/auth/verify-email`, `/auth/resend-verification`, `/auth/forgot-password`, `/auth/reset-password` | Email flows (public) |
| GET/PATCH/DELETE | `/users/me` | Own account |
| PATCH | `/users/me/setup` | Complete profile once |
| POST | `/users/me/check-username`, `/users/me/change-username` | Username tools |
| GET | `/users/search?q=`, `/users/username/:username`, `/users/:id` | Discovery |
| POST/GET | `/conversations` | Create/list 1-to-1 conversations |
| GET/DELETE | `/conversations/:id` | Details, leave |
| POST/GET | `/conversations/:id/messages` | Send, history |
| PATCH | `/conversations/:id/read` | Mark read |
| DELETE | `/messages/:id` | Soft-delete own message |

## Real-time

Connect to the same host with Socket.IO, passing the access token:

```js
const socket = io('https://api.example.com', { auth: { token: accessToken } });
socket.emit('message:send', { conversation_id, text }, (reply) => {});
socket.on('message:new', (message) => {});
```

A socket can only join conversations it participates in, and connections are
rejected before profile setup is complete.

## Bots

Bots are shadow accounts: they have a handle, a profile and a chat like anyone
else, so people find them in discovery and message them directly. A bot can only
reply inside conversations it already belongs to, so it cannot message a stranger.

### Owner API (`/api/v1/bots`, user token)

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/bots` | list your bots with pending updates |
| POST | `/bots` | create a bot, returns the token once |
| GET/PATCH | `/bots/:id` | details, rename, set webhook or commands |
| POST | `/bots/:id/rotate-token` | rotate the token |
| POST | `/bots/:id/clear-updates` | drop queued updates |
| DELETE | `/bots/:id` | delete the bot and its messages |

Bot handles use `a-z`, `0-9` and `_`, are 3-30 characters and end in `bot`.
Only a SHA-256 hash of the token is stored, so copy the token when it is shown.

### Bot API (`/api/v1/bot/<token>/<method>`)

Every call answers `{ "ok": true, "result": ... }`; failures answer
`{ "ok": false, "error_code": 400, "description": "..." }`. `GET` and `POST`
both work, with parameters in JSON or the query string.

| Method | Purpose |
| --- | --- |
| `getMe` | the bot's identity |
| `getUpdates` | long polling: `offset`, `limit`, `timeout` (0-25s), `allowed_updates` |
| `setWebhook`, `deleteWebhook`, `getWebhookInfo` | push updates instead of polling |
| `sendMessage` | text plus an optional inline keyboard |
| `editMessageText`, `deleteMessage` | edit or recall the bot's own messages |
| `sendChatAction` | typing indicator |
| `getChat` | the conversation behind a `chat_id` |
| `answerCallbackQuery` | answer an inline button tap |
| `setMyCommands`, `getMyCommands`, `deleteMyCommands` | command list |
| `sendPhoto`, `sendVideo`, `sendAudio`, `sendDocument` | send uploaded media |
| `getFile` | metadata for a media id |

Media: `POST /bot/<token>/upload` (multipart field `file`) returns a
`media_id`; `GET /bot/<token>/file/<media_id>` downloads bytes the bot can see.

Inline keyboards look like Telegram's:

```json
{ "inline_keyboard": [[{ "text": "Help", "callback_data": "help" }]] }
```

A tap is queued for the bot as a `callback_query` update and the person gets an
answer through `answerCallbackQuery` (`show_alert: true` makes it an alert).

Webhooks are retried three times and carry
`X-Lynk-Bot-Api-Secret-Token` when a secret is set. `chat_id` accepts a
conversation id, a user id or `@username`.

## Phase 4 - status, channels, groups and settings

New endpoints under `/api/v1` (all require auth + completed profile setup):

- Status: `POST /status`, `GET /status`, `GET /status/me`, `GET /status/:id`,
  `POST /status/:id/view`, `POST /status/:id/react`, `DELETE /status/:id`
- Channels: `POST /channels`, `GET /channels`, `GET /channels/:id`,
  `PATCH /channels/:id`, `DELETE /channels/:id`, `POST/DELETE /channels/:id/follow`,
  `GET /channels/:id/posts`, `POST /channels/:id/posts`,
  `POST /channels/posts/:id/react`
- Groups: `POST /groups`, `GET/PATCH /groups/:conversation_id`,
  `POST/DELETE/PATCH /groups/:conversation_id/members[/:user_id]`,
  `GET/PATCH /groups/:conversation_id/settings`
- Settings: `GET/PATCH /settings`, `GET/PATCH /chats/:conversation_id/settings`,
  `GET/PATCH /channels/:id/settings`

Migrations 007-010 add the supporting tables with row-level security.

## Complete API surface (all phases)

All endpoints are under `/api/v1` and require `Authorization: Bearer <access_token>`
unless noted. Mutations are JSON unless stated.

### Auth (public unless noted)
- `POST /auth/register`, `POST /auth/login`, `POST /auth/refresh`, `POST /auth/logout`
- `POST /auth/verify-email`, `POST /auth/resend-verification`
- `POST /auth/forgot-password`, `POST /auth/reset-password`
- `GET /auth/me` (auth)

### Users
- `GET/PATCH/DELETE /users/me`
- `PATCH /users/me/setup`
- `POST /users/me/check-username`, `POST /users/me/change-username`
- `GET /users/search?q=`, `GET /users/username/:username`, `GET /users/:id`

### Conversations & messages
- `POST/GET /conversations`
- `GET/DELETE /conversations/:id`
- `POST /conversations/:id/messages`, `GET /conversations/:id/messages`
- `PATCH /conversations/:id/read`
- `POST /messages/:id/callback`
- `DELETE /messages/:id`

### Media
- `POST /media/upload` (multipart)
- `GET /media/:media_id`, `DELETE /media/:media_id`

### Status
- `POST /status`, `GET /status`, `GET /status/me`
- `GET /status/:id`, `POST /status/:id/view`, `POST /status/:id/react`
- `DELETE /status/:id`

### Channels
- `POST /channels`, `GET /channels`, `GET /channels/:id`
- `PATCH /channels/:id`, `DELETE /channels/:id`
- `POST/DELETE /channels/:id/follow`
- `GET /channels/:id/posts`, `POST /channels/:id/posts`
- `POST /channels/posts/:id/react`

### Groups
- `POST /groups`
- `GET/PATCH /groups/:conversation_id`
- `POST /groups/:conversation_id/members`
- `DELETE/PATCH /groups/:conversation_id/members/:user_id`
- `GET/PATCH /groups/:conversation_id/settings`

### Settings
- `GET/PATCH /settings` (user privacy)
- `GET/PATCH /chats/:conversation_id/settings`
- `GET/PATCH /channels/:id/settings`

### Bots (owner API)
- `GET /bots`, `POST /bots`
- `GET/PATCH /bots/:id`
- `POST /bots/:id/rotate-token`
- `POST /bots/:id/clear-updates`
- `DELETE /bots/:id`

### Bot API (`/api/v1/bot/<token>/<method>`)
- `getMe`, `getUpdates`, `setWebhook`, `deleteWebhook`, `getWebhookInfo`
- `sendMessage`, `editMessageText`, `deleteMessage`, `sendChatAction`, `getChat`
- `answerCallbackQuery`, `setMyCommands`, `getMyCommands`, `deleteMyCommands`
- `sendPhoto`, `sendVideo`, `sendAudio`, `sendDocument`, `getFile`
- `POST /bot/:token/upload`, `GET /bot/:token/file/:media_id`

### Admin
- `GET /admin/users`

## Feature summary (Phase 1 → now)

Phase 1 — Accounts:
- Email registration, 6-digit email verification, login, logout
- Rotating refresh tokens with reuse detection, password reset
- JWT access tokens, role guards, per-IP rate limits
- Own-profile read/update/delete, public profile by id
- Row level security for all user-owned tables

Phase 2 — Text chat:
- Profile setup (username, name, date of birth, bio, profile picture URL), age floor 13
- Username rules, live availability check, one change per 30 days
- User discovery by username and exact email
- 1-to-1 conversations (never duplicated), per-user hide/leave
- Text messages (max 5,000 chars, HTML stripped), keyset pagination
- Read markers, unread counts, soft delete
- Real-time delivery over Socket.IO: message:new, message:read, typing, user:online/offline

Phase 3 — Media:
- Telegram-backed media upload/download/delete (images, video, audio, documents)
- Media attached to messages and bot messages

Bots:
- Bot platform with shadow accounts, tokens, webhooks, long polling
- Inline keyboards and callback queries
- Bot media upload/download
- Per-bot commands

Phase 4 — Status, channels, groups, settings:
- Ephemeral status updates (text/image/video/voice) with audience control
- Status views and reactions; audience-filtered listing
- Public/private broadcast channels with follow/unfollow, posts, reactions
- Groups attached to conversations with roles and admin controls
- User privacy settings (last seen, profile photo, status visibility, read receipts, group add)
- Per-chat settings (mute, pin, archive, wallpaper)
- Per-channel settings (mute)

## Phase 5 - wallets, bot automation, view-once

New endpoints under `/api/v1` (auth + completed profile setup unless noted):

- Wallets: `POST /wallets`, `GET /wallets`, `GET /wallets/:id`, `GET /wallets/:id/transactions`, `POST /wallets/:id/deposit-address`, `POST /wallets/:id/send`, `POST /wallets/:id/estimate-fee`, `GET /wallets/:id/rate`, `POST /wallets/pin`, `POST /payments/attach`
- Admin: `GET /admin/wallets/:user_id`, `POST /admin/wallets/:id/freeze` (admin role)
- Internal: `POST /webhooks/chain/:chain` (HMAC-verified; requires `CHAIN_WEBHOOK_SECRET`, default-deny when unset)

> Note: the wallet module is currently a **simulated ledger**, not a real chain
> integration. `genPrivateKey`/`genAddress` produce random hex (not valid chain
> key material), `send()` never broadcasts to a blockchain (it fabricates a
> `chain_tx_hash` and marks the transaction confirmed immediately), and
> `getRate()`/`estimateFee()` are stubs. Treat external (non-`@username`)
> sends as internal ledger entries only until a real chain client is wired in.

> Note: bot automation currently implements only the `send_message`,
> `set_variable`, `delay`, and `call_webhook` action types; `send_media`,
> `send_payment`, and `branch` are rejected at create/update time until
> implemented. Only `command` and `keyword` triggers fire on incoming messages;
> other trigger types (`schedule`, `new_member`, etc.) do not fire yet.
- Bot automation: `GET/POST /bots/:id/flows`, `PATCH/DELETE /bots/:id/flows/:flow_id`, `POST /bots/:id/flows/:flow_id/test`, `GET /bots/:id/flows/:flow_id/runs`, `GET/PATCH/DELETE /bots/:id/variables[/:key]`, `POST /bots/discover`, `POST /bots/:id/publish`
- View-once: `GET /messages/:id/view-once`, `POST /messages/:id/forward` (rejects view-once), extended `POST /conversations/:id/messages` with `view_once`

Migrations 011-013 add the supporting tables with row-level security.
