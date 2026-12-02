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

## Tests

```bash
cd backend
npm test
```

The suite boots its own throw-away Postgres (no local database needed), applies the
migrations and drives the real Fastify app. `test/phase1.test.mjs` covers auth and
profiles, `test/phase2.test.mjs` covers profile setup, discovery, conversations,
messages and the Socket.IO path.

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
