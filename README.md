# SSD Tracker Management System

Nexteer Automotive internal web application for Supplier Scouting & Development
(Global Supply Management / GSM team).

## Structure

- **`frontend/`** — React + TypeScript + Vite (user interface)
- **`backend/`** — Node.js + Express + TypeScript + Prisma (API server)

## Quick Start

This is an npm workspace — install once from the repo root (a single
`package-lock.json` here covers both `frontend/` and `backend/`; do not run
`npm install`/`npm ci` inside either subpackage):

```bash
npm ci
```

### Frontend (http://localhost:5173)
```bash
cd frontend
npm run dev
```

### Backend (http://localhost:3000/api)
```bash
cd backend
npm run dev
```

For detailed instructions, see [frontend/README.md](./frontend/README.md) and
[backend/README.md](./backend/README.md).

## Project Details

- **Team:** Global Supply Management (GSM)
- **Location:** Nexteer Automotive, Querétaro México
- **Status:** TEST phase — running against `MX_MFGIT_SSD_TEST`; the
  `MX_MFGIT_SSD` production database does not exist yet (see
  [`backend/sql/prod/RUNBOOK_PROMOCION.md`](./backend/sql/prod/RUNBOOK_PROMOCION.md)
  for the promotion steps).

## Production run model

- **Backend:** `npm run build` (TypeScript → `dist/`), then `npm start` runs
  `dist/server.js` under **PM2 as a single instance** — the SLA sync daily job
  (`backend/README.md` §2.1) assumes exactly one process; cluster mode would
  run it once per instance.
- **Frontend:** `npm run build` (Vite → static `dist/`), served by **IIS**.
