# INFRA Multi-Target Hosting & Deployment Guide

INFRA is architected to remain **vendor-neutral**. Every tier — frontend static SPA, backend Express + WebSocket runtime, database persistence, and object storage — can be deployed independently or together without hardcoding a single cloud provider.

---

## Architecture Portability Matrix

| Layer | Option A (Full-Stack Single Container) | Option B (Split Static + Backend) | Adapter / Env Controls |
| :--- | :--- | :--- | :--- |
| **Frontend (SPA)** | Served directly from `dist/` by `server.ts` | Vercel, Netlify, Cloudflare Pages, S3 + CloudFront | `VITE_API_BASE_URL` (blank for same-origin; `https://api.example.com` for split) |
| **Backend (HTTP + WS)** | Google Cloud Run, Fly.io, Render, Railway, VPS | Google Cloud Run, Render Web Service, Fly.io, AWS ECS, VPS (`Dockerfile`) | `PORT`, `APP_URL`, `PUBLIC_APP_URL`, `ALLOWED_ORIGIN` |
| **Database** | Firebase Firestore + server JSON state (`file`) | Firestore, PostgreSQL (`DATABASE_URL`), or local persistent volume | `INFRA_DB_ADAPTER=file \| firestore \| postgres` |
| **Object Storage** | Firebase Storage or persistent container volume | Google Cloud Storage, AWS S3 / R2, Firebase Storage, local disk | `INFRA_STORAGE_ADAPTER=local \| firebase \| gcs \| s3` |

---

## Recommended Production Setup (Best Value & Reliability)

For INFRA's architecture — which combines a React 19 Vite SPA, Express SSE streaming (`/api/chat/stream`), real-time WebSocket Live Voice (`/api/live-voice`), and server-side OAuth relays (`/auth/oauth/callback`):

1. **Primary Recommendation — Single-Container Full-Stack on Google Cloud Run (with Firestore + Firebase Storage)**:
   - Runs both the built Vite frontend and the Express/WebSocket server on port `3000` using the included [`Dockerfile`](./Dockerfile).
   - Supports WebSockets (`/api/live-voice`) and long-lived SSE streams natively without CORS friction or split-origin cookie/callback complexity.
   - **Pricing / Cost**: Cloud Run scales to zero when idle and includes a monthly free tier (`180,000 vCPU-seconds`, `360,000 GiB-seconds`, `2M requests`); Firestore Spark/Blaze + Firebase Auth also include generous free tiers.
   - **DNS / Edge**: Put Cloudflare Free DNS/CDN in front for custom domain SSL, caching of static assets, and DDoS mitigation.

2. **Alternative Recommendation — Decoupled Static Frontend + Container Backend**:
   - **Frontend**: Deploy `dist/` to **Vercel** (`vercel.json`) or **Netlify** (`netlify.toml`), setting `VITE_API_BASE_URL=https://api.yourdomain.com`.
   - **Backend**: Deploy [`Dockerfile`](./Dockerfile) to **Fly.io**, **Render**, **Railway**, or a **VPS** (`node dist/server.cjs`), setting:
     - `APP_URL=https://api.yourdomain.com`
     - `ALLOWED_ORIGIN=https://yourdomain.com`
   - *Note*: Register `<APP_URL>/auth/oauth/callback` as the Redirect URI with third-party OAuth providers so callback `postMessage` relays work securely back to `ALLOWED_ORIGIN`.

---

## Quick Start: Container Deployment (`Dockerfile`)

```bash
# Build production bundle locally
npm ci
npm run build

# Or build & run via Docker
docker build -t infra-workspace .
docker run -p 3000:3000 \
  -e PORT=3000 \
  -e APP_URL="https://infra.example.com" \
  -e GEMINI_API_KEY="your-key" \
  -e GEMINI_MODEL="gemini-2.5-flash" \
  -e INFRA_AI_CONN_ENCRYPTION_SECRET="$(openssl rand -hex 32)" \
  -v infra_data:/app/data \
  -v infra_workspaces:/app/workspaces \
  infra-workspace
```

Check health anytime at:
`GET /api/infra/health` (verifies model readiness + active `infrastructure.database` and `infrastructure.storage` adapters).

---

## OAuth Callback URLs for Plugins Manager

When enabling third-party plugins (GitHub, GitLab, Discord, Notion, Dropbox, OneDrive, Slack, Figma, Trello), register this callback URL in each provider's developer console:

```text
<YOUR_PUBLIC_BACKEND_URL>/auth/oauth/callback
```

Also set `APP_URL` (or `PUBLIC_APP_URL`) in the server environment to `<YOUR_PUBLIC_BACKEND_URL>` so reverse-proxy deployments construct exact redirect URIs. See [`.env.example`](./.env.example) for the complete list of provider env variables.
