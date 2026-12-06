# OneInbox
**A unified inbox for Gmail and Telegram.** Read and reply to conversations from one interface without switching apps.

## Features
- Unified inbox with real-time updates via Socket.IO
- Gmail OAuth 2.0, thread-aware replies, and periodic sync
- Personal Telegram account connection, messaging, and real-time sync via MTProto
- Gemini conversation summaries and selectable AI reply suggestions
- Inbox triage with unread and follow-up filters, smart priority, and grouping by app or account
- Integrations directory for active and planned app connections
- JWT authentication, bcrypt password hashing, encrypted provider credentials
- Extensible provider architecture

## Tech Stack
- **Frontend:** React, TypeScript, Vite, Tailwind CSS, React Router, Zustand, TanStack Query
- **Backend:** Node.js, Express, TypeScript, Socket.IO
- **Database:** PostgreSQL, Prisma ORM
- **Integrations:** Gmail API, Telegram MTProto (GramJS)

## Architecture
```text
Gmail ────────┐
              ├─ Provider adapters ─ Unified message model
Telegram ─────┘                           │
                                          ▼
                                 Express + Socket.IO
                                          │
                                          ▼
                                     React app
```

## Requirements
- Node.js 18+ and npm
- Docker Desktop
- Google account and Telegram account

## Getting Started
**1. Install dependencies** (run from the project root):
```bash
cd server && npm install
cd ../client && npm install
cd ..
```
**2. Start PostgreSQL** (start Docker Desktop first):
```bash
docker compose up -d
```
**3. Configure `.env`** based on `.env.example`:
```env
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/oneinbox
JWT_SECRET=your-strong-random-secret
ENCRYPTION_KEY=your-secure-encryption-key
GOOGLE_CLIENT_ID=your-client-id.apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=your-client-secret
GOOGLE_REDIRECT_URI=http://localhost:3000/api/integrations/gmail/callback
CLIENT_URL=http://localhost:5173
SERVER_URL=http://localhost:3000
TELEGRAM_POLL_INTERVAL=5
GMAIL_SYNC_INTERVAL=30
GEMINI_API_KEY=your-gemini-api-key
GEMINI_MODEL=gemini-3.6-flash
```
In [Google Cloud Console](https://console.cloud.google.com/), enable the Gmail API, configure OAuth consent, and create a **Web application** OAuth client. Add the redirect URI above exactly and add your account as a test user if needed. **Never commit `.env` or real tokens.**

AI conversation briefs are optional. Create a key in [Google AI Studio](https://aistudio.google.com/app/apikey) and set `GEMINI_API_KEY`. When you request a brief, OneInbox sends the latest conversation text to Gemini; attachments are not included. The generated reply stays in the composer for review and is never sent automatically.

**4. Set up the database and start the backend:**
```bash
cd server
npm run prisma:generate
npm run prisma:migrate
npm run dev
```
**5. Start the frontend** in a second terminal:
```bash
cd client
npm install
npm run dev
```
Open [http://localhost:5174](http://localhost:5174) and register.

## Connect Accounts
- **Gmail:** Select **Connect Gmail** and complete Google authorization. Initial sync fetches up to 50 recent threads; polling runs every 30 seconds by default.
- **Telegram:** Configure `TELEGRAM_API_ID` and `TELEGRAM_API_HASH` from [my.telegram.org](https://my.telegram.org), then connect your personal account by phone number in Settings.

## API Overview
- **Auth:** `POST /api/auth/register`, `/api/auth/login`, `/api/auth/logout`; `GET /api/auth/me`
- **Accounts:** `GET /api/accounts`; `DELETE /api/accounts/:id`
- **Gmail:** `GET /api/integrations/gmail/auth`, `/callback`; `POST /api/integrations/gmail/sync/:accountId`
- **Telegram:** `POST /api/integrations/telegram/initiate`, `/verify`
- **Conversations:** `GET /api/conversations`; `GET /api/conversations/:id/messages`; `POST /api/conversations/:id/messages`

## Limitations
WhatsApp, Instagram, Discord, and a mobile app are not implemented. Gmail uses polling. V1 is a learning project and has not been independently security-audited.

## Troubleshooting
- **Database:** Check Docker Desktop and `docker ps`; restart with `docker compose restart`.
- **Gmail:** Verify the Gmail API is enabled and OAuth redirect URIs match exactly.
- **Telegram:** Connect a personal account with its phone number. Older bot-token connections must be reconnected from Settings.
- **Prisma:** Run `npm run prisma:generate` in `server` and verify `DATABASE_URL`.

## Production
Use strong secrets, HTTPS, production OAuth URLs, restricted CORS, monitoring, and a security review before public deployment.

## License: Private project for training and development purposes.
