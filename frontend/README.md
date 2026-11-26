# SSD Tracker Management — Frontend

React + TypeScript + Vite frontend for the SSD Tracker Management System
(Nexteer Automotive — Global Supply Management team). See the [monorepo
README](../README.md) for the overall project structure and the [backend
README](../backend/README.md) for the API server this app is meant to consume.

## Stack

React 18 + TypeScript, Vite, Tailwind CSS, React Router, Chart.js (via
`react-chartjs-2`), Font Awesome.

## Running locally

Dependencies are installed once from the repo root (`npm ci` — this project is
an npm workspace with a single root `package-lock.json`; do not run
`npm install`/`npm ci` inside `frontend/`). Then:

```bash
npm run dev        # http://localhost:5173
```

Other scripts:

```bash
npm run build       # production build (dist/)
npm run preview      # preview a production build locally
npm run lint         # eslint
npm run typecheck    # tsc --noEmit -p tsconfig.app.json
npm test             # vitest run (frontend/tests/**/*.test.ts)
```

## Structure

```
src/
├── components/   # shared UI (Sidebar, GlobalHeader, NotesSidePanel, SearchBar, FilterPanel, LoadingState, …)
├── pages/        # route-level views, grouped by module (pipeline, events, …)
├── services/     # data-access functions consumed by pages
├── types/        # shared TypeScript interfaces (single source of truth for the domain model)
├── constants/    # small fixed values (e.g. design tokens, stage config, catalogs)
├── context/      # React context providers (AuthContext, ToastContext)
├── utils/        # pure helper functions
├── App.tsx, main.tsx, index.css, vite-env.d.ts
```

## Data access — services call the real API

`src/services/*.ts` make **real `fetch` calls** against the backend. All HTTP goes
through [src/services/api.config.ts](src/services/api.config.ts):

- `API_BASE_URL` — `VITE_API_URL`. In **development** it falls back to
  `http://localhost:3000/api`. In a **production** bundle there is no fallback:
  if `VITE_API_URL` is absent or empty, `api.config.ts` throws while the module
  loads and the app refuses to start, naming the missing variable. Vite inlines
  `import.meta.env.*` at build time, so a bundle built without it can never
  recover the value — it used to quietly point every user's browser at their own
  machine and turn every screen into "Could not reach the server". Note the
  check fires when the bundle **loads**, not during `vite build`, which still
  exits 0. Same-origin deployments must now write `VITE_API_URL=/api`
  explicitly; the old empty-string spelling is rejected. See
  [.env.example](.env.example).
- `apiGet/apiPost/apiPatch/apiDelete` — JSON in/out.
- **`apiGetCached`** — same as `apiGet`, but for list/catalog endpoints: caches
  the response by URL for 60s and folds concurrent identical requests into one
  in-flight fetch, so switching modules (Visuals ↔ Tracker ↔ Suppliers, …)
  within that window makes no new request. Any successful `apiPost/apiPatch/
  apiDelete` clears the whole cache, as does login/logout
  (`AuthContext.clearLocalSession`/`login`), so an edit is always visible the
  moment you navigate back and a cache never survives a session change. Used
  by every service's list call (`getSuppliers`, `getTrackerSuppliers`,
  `getScoutingEvents`, `getStrategyEntries`, `getUsers`, the `reportsService`
  reads, …). **Not** used for single-entity detail reads (`getSupplierById`,
  `getTrackerSupplier`, `getEventById`) or `/auth/me`, which must always be
  current, nor for `getNotifications`, which `GlobalHeader` already re-queries
  on every panel open so it can reflect another user's action — see
  `api.config.ts`'s cache comment and `src/services/*.ts` call sites for the
  full list. A GET already in flight when a mutation clears the cache is
  tracked by a generation counter (`clearApiCache` bumps it): the response is
  only written back into the cache if the generation is still the one the
  request started with, so a slow pre-mutation read can no longer repopulate
  the cache right after it was cleared. Unit tests:
  `frontend/tests/apiCache.test.ts` (`npm test`).
- **`ApiError`** — every failure is normalised to this. `message` is the
  backend's own `{ error }` sentence (business rules, validation, 404s), so it
  can be shown to a user. `status === 0` means the request never reached the
  server. `isUserFixable` is true for **400/403/409/422**; `isPermissionDenied`
  narrows that to 403. **`requestId`** carries the backend correlation code,
  sent on **500s only** (see below).

Services **throw**; components decide how to surface it. The convention, in the
order call sites must test it:

```ts
if (err instanceof ApiError && err.isPermissionDenied) toast.permissionError();
else if (err instanceof ApiError && err.isUserFixable) toast.validationError(title, err.message);
else toast.systemError(err instanceof ApiError ? err.message : fallback);
```

**Why 403 comes first, and why it is `isUserFixable` at all.** 403 was originally
excluded, so every permission rejection in the app fell through to
`toast.systemError` — telling a read-only user *"Technical problem — not your
data. Nothing was changed. Please try again in a moment."* That is wrong twice:
the system did exactly what it meant to, and retrying will fail identically
forever. It is `isUserFixable` because the failure is a refusal, not a fault; it
is tested first because the backend's own 403 sentence is `Requires role: SSD`,
which means nothing to a user, so `toast.permissionError()` supplies its own copy
(*"You do not have permission for this — your role can view this information but
not change it…"*) and does not surface `err.message`. `TabProspects` handles 403
separately, checking `err.status === 403` directly, because there the right
response is to re-sync the row rather than to explain a gate.

### List items vs. full suppliers — `SupplierListItem`

Every supplier **list** call returns `SupplierListItem` (or
`BlacklistedSupplierListItem` / `CompletedSupplierListItem`), not
`TrackerSupplier`. That covers `getSuppliers`, `getTrackerSuppliers` (both
services), `getBlacklistedSuppliers`, `getCompletedSuppliers` and
`getIntelexPhaseSuppliers`. The list type is the
full type minus `SupplierListOmittedField`, which `src/types/index.ts` defines:
notes, history, documents, parts, `prelim_parts`, the commercial profile, and
most of the company/technical profile. The backend leaves those out of list
responses to keep lists fast; see backend/README.md §2.0c for the field audit
and the before/after timings.

- The omitted fields are **absent**, not empty. If a list item were cast to
  `TrackerSupplier`, it would quietly show "no notes / no history". Don't cast:
  when a screen needs one of these fields, load the detail with
  `getTrackerSupplier` / `getSupplierById`, as every detail page already does.
- Helpers and components that only display list data take `SupplierListItem`
  (`SupplierTrackerCard`, `stageFilterConfig`, `getInfoCompletionPercent`,
  `IntelexLevelSections`, `MoveStageModal`, …). A full `TrackerSupplier` is
  still assignable to them, so detail pages can pass theirs.
- The card's "PN:" line and the Supplier Evaluation completion % read
  `prelim_firstPartNumber` / `prelim_hasParts`. The backend derives both from
  the part list and sends them on lists and on the detail.
- `npx tsc -b` enforces all of this. Reading an omitted field from list data is
  a compile error, so you need the detail type, or a backend change that adds
  the field to the list (see "Moving a field back onto the list" in the backend
  README).

### 500s carry a reference code

The backend stamps every request with a short `requestId`, prints it on its `[req]`
log line, stores it on the audit row and returns it in the body of a **500 only**
(the 400/401/403/404/409 shapes are unchanged — see
[backend/README.md §2.3](../backend/README.md)). `apiFetch` reads it into
`ApiError.requestId` **and folds it into the message**:

```
Internal server error. Reference: a1b2c3d4
```

so the red *"Technical problem — not your data"* toast shows it in all 50+ existing
`toast.systemError(err.message)` call sites **without touching any of them**, and
`ToastContext` keeps its styling logic untouched. A tester who reports that code
pins down the exact request in the server log and in `T_Audit_Log`.

The **Bearer token lives in `apiFetch` and nowhere else**. `api.config.ts` keeps a
module-level token store (`setToken`/`setRefreshToken`, driven by `AuthContext`);
`apiFetch` attaches `Authorization: Bearer <token>` when present. On a **401 only**
(never a 403 — that is legitimate RBAC), it makes a single deduplicated
`POST /auth/refresh` attempt and retries the original request once; if the refresh
fails it clears the stored tokens, fires a `ssd:session-expired` window event, and
lets the 401 propagate. `AuthContext` listens for that event and drops the user to
the login screen.

### Nothing renders a blank screen — `ErrorBoundary`, chunk failures and 404

Three separate failures used to end in an empty page with no message, no toast and
no way back. Each now has an explicit surface:

- **A render-time exception in any page.** `components/ErrorBoundary.tsx` is
  mounted **twice** in `App.tsx`, on purpose. The **outer** one wraps
  `<BrowserRouter>` and backstops the shell itself (header, sidebar, `Login`).
  The **inner** one sits inside `AppRoutes`' `key={location.pathname}` div, so it
  remounts — and therefore resets — on every navigation; it catches a page crash
  while leaving the header and sidebar usable, which is what lets the user
  navigate away instead of only reloading. It offers **Reload the application**
  and, for a plain render error, **Try again**, and prints the stack to the
  console. That `console.error` is the **one deliberate console call in `src/`**
  and only fires on an actual unhandled error.

- **A lazy chunk that fails to download.** The realistic case is a user who kept
  the tab open across a redeploy: their cached `index.html` names hashed chunks
  that no longer exist on the server. `App.tsx` wraps every `lazy()` in a
  `lazyPage()` helper whose `.catch` rethrows a named `ChunkLoadError` with a
  readable sentence, which the boundary recognises (`isChunkLoadError`) and
  answers with reload-only copy — reloading genuinely *is* the fix, since it
  refetches `index.html` and the current chunk names.

- **An unknown URL.** `AppRoutes` ends with `<Route path="*" element={<NotFound />} />`
  (`pages/NotFound.tsx`), so a stale bookmark or a notification `link` pointing at
  a retired route gets an explicit 404 with a **Go to Home** action and the offending
  path echoed, instead of the header and sidebar wrapped around an empty `<main>`.

`/settings` and its legacy `/configuracion` alias are **intentionally unrouted** and
absent from the sidebar user menu — `pages/Settings.tsx` still exists but its whole
content is "There are no configurable preferences yet", so it was the first thing a new
user found under a menu promising settings. Both paths now fall through to the 404.
Restore the route and the menu entry together when the page has real content.

## Authentication & roles

Real login is wired end to end (backend commit `2ddaae5`):

- **`AuthContext`** (`src/context/AuthContext.tsx`) — replaces the old demo
  `RoleContext`. Exposes `{ user, status, login, logout }` where
  `status` is `loading | authenticated | unauthenticated`. It persists three
  localStorage keys (`ssd_token`, `ssd_refresh_token`, `ssd_user`), hydrates the
  user optimistically on mount, then confirms the token with `GET /auth/me`
  (which does **not** return `email`, so the cached email is kept). `user.role`
  is the real role (`SSD | PM | Buyer | SDE`) — nothing is hardcoded any more.
  Access is closed on the backend: only a pre-registered user with an
  operational role can sign in at all (see the backend README's "Auth flow").
- **`ProtectedRoute`** (`src/components/ProtectedRoute.tsx`) — `loading` → spinner,
  `unauthenticated` → `/login`, role not in `allow` → `/home`. In `App.tsx` the whole
  authenticated layout is wrapped once (any role), and operational route groups
  (`/tracker`, `/suppliers`, `/events`, `/strategy`, `/visuals`, …) are wrapped with
  `allow={['SSD','PM','Buyer','SDE']}`; `/users` is
  `allow={['SSD']}`. `/home`, `/settings`, `/profile` are open to any authenticated
  role. `/login` is the only public route and bounces authenticated users to `/home`.
- **Code splitting** — every routed page except `Login` is loaded via
  `React.lazy()` in `App.tsx` and rendered inside a single `<Suspense>`
  around `<Routes>`, with
  `<LoadingState fill icon={moduleIcons[currentModule]} delayMs={350} />` as
  the fallback. Only the login screen, the app shell (`GlobalHeader`, `Sidebar`,
  `ProtectedRoute`/`Gate`) and `LoadingState` itself are statically imported,
  so the login bundle doesn't pull in the charting library (`Dashboard`) or
  the ~3,000-line `TrackerSupplierDetail`. `npm run build` emits one `.js`
  chunk per lazy page under `dist/assets/`.
  - **One loader per navigation, and only if the navigation is actually slow.**
    The fallback covers the whole perceptible wait — chunk download plus first
    render — so it is the only loader a normal navigation can show. It renders
    nothing until 350ms have passed (`LoadingState`'s `delayMs`, see below), so
    a chunk the browser already cached resolves first and the screen goes
    straight from one page to the next with no flash at all.
  - **The fallback knows which module it is loading.** `App.tsx` resolves the
    destination module from `location.pathname` via `moduleForPath()` and passes
    `moduleIcons[currentModule]`, so a slow navigation shows the *destination's*
    icon rather than `LoadingState`'s generic `faChartLine`. `moduleForPath()`
    walks `navModules` (from `components/moduleIcons.ts`, the same list
    `Sidebar` renders) with the prefix rule `Sidebar`'s `NavLink`s already use —
    longest prefix wins, so `/tracker/supplier/12` → `tracker` and
    `/strategy/mrl` → `strategy`, matching the highlighted sidebar item. A
    short `LEGACY_MODULE_PATHS` list in `App.tsx` covers the redirect-only
    aliases (`/inicio`, `/pipeline/*`, `/dashboard`); anything outside the 7
    modules (`/profile`, `/users`, a 404) falls back to `home`.
  - This threshold used to be `200`, and each page's own initial-fetch
    `LoadingState` used the 400ms default. Because a real chunk download on the
    Test server almost always exceeds 200ms, that combination showed **two**
    loaders in a row on every navigation — the generic chart icon, then the
    module's own. The pages' loaders now sit *above* the Suspense threshold
    (600ms, see `components/loadingDelays.ts`) so the two can no longer stack.
  - **`xlsx` is dynamically imported, not statically bundled.** Both
    `utils/parseProspectWorkbook.ts` and `utils/prospectTemplate.ts` load it via
    `await import('xlsx')` inside the function that actually needs it
    (`parseProspectWorkbook`, `downloadProspectTemplate`), not at module scope.
    `EventDetail` → `TabProspects` → `ProspectImportModal` still statically
    imports both utility modules, but since neither imports `xlsx` at the top
    level, Rollup gives the library its own `xlsx-*.js` chunk (~430 kB), fetched
    only when a user actually opens the import modal or downloads the template —
    a path only the SSD role reaches (`TabProspects.tsx`). Every other event
    visitor's `EventDetail` chunk dropped from 461 kB to ~36 kB as a result.
  - **`exceljs`, `jspdf` and `jspdf-autotable` follow the same rule** (Visuals
    "Export report" and the per-card downloads, see "Report export on Visuals"): `utils/visualsReportExcel.ts`
    and `utils/visualsReportPdf.ts` `await import()` them inside the export
    functions, so they ship as their own chunks and are fetched only on the first
    export. Never import them at module scope.
- **`Sidebar`** reads `useAuth()`: real `displayName` + initials, real role label,
  every operational role sees the full nav, **User Management** shows only for
  `SSD`, and **Sign Out** calls `logout()` then navigates to `/login`.
- **User management** — `pages/UserManagement.tsx` is wired to the real
  `usersService` (`GET/POST/PATCH/DELETE /api/users`). Add takes email + role,
  with **every** `AppRole` offered including `SSD` (name is filled from AD on
  first login). Delete uses `ConfirmDialog`. Backend business errors (403s from
  the Key User guards, 400s from validation) surface as a toast via `showError`.
  The table has a free-text **search** (name / email / role, via the shared
  `SearchBar`), two **filter dropdowns** — **Role** and **Supervisor** — and
  **sortable columns** (Name, Role, Supervisor — via the shared `useTableSort`
  hook, see below), plus a **Supervisor** column (`supervisorName ?? '—'`,
  sourced from LDAP on login — see backend README). The filter options are
  **derived from the loaded users** (never a fixed list), the Supervisor list
  drops nulls/blanks (so today it holds only your own supervisor and grows as
  more of the team signs in and their `SupervisorName` fills from AD), and
  search + both filters combine as a logical **AND** over the already filtered
  data. **Non-operational (legacy) rows are hidden** (the backend `listUsers`
  excludes them); when you "Add" someone whose email already belongs to such a
  row, the backend **reclaims that row** and the toast reads **"Existing user
  promoted"** (via `promotedFromLegacy` on the create response) instead of the
  usual "User added". The Add-user modal has **no default role** — the picker
  starts on a "Select a role" placeholder and Save stays disabled until one is
  chosen.
  - The `FilterDropdown` here is a local copy of the one in `SuppliersList` (that one
    isn't exported), same look & feel.
  - **Name is edited inline, in the table.** A pencil icon next to the display
    name (every row, including SSD's) swaps it for a text input with
    save/cancel icons (`faCheck`/`faXmark`; Enter/Escape work too). Saves via
    `updateUser(id, { displayName })`; empty/whitespace-only and over-100-char
    values are 400'd by the backend (`assertValidDisplayName`) and surface as a
    validation toast. This is **not** gated by the Key User rule below — any
    SSD may rename any row.
  - **SSD rows: role-change and delete are Key-User-gated, not DB-only
    anymore.** Any SSD can still promote a non-SSD row to `SSD` (the Edit
    modal's role picker always offers all four roles — see `EditUserModal`).
    What's gated is the reverse: demoting an *existing* SSD or deleting one.
    `useAuth().user.isKeyUser` (from `/auth/me`, also carried on
    `/auth/login`/`/auth/refresh`) tells the UI whether the signed-in user is
    the backend's configured "Key User". For an SSD row, `canManageRole =
    isKeyUser && row.id !== currentUser.id` — when false, the Edit/Delete
    buttons are replaced with a disabled **"Key User only"** indicator
    (`faUserShield`) whose `title` tooltip explains why (not configured /ask
    the Key User, or "you can't act on your own account"). This is a UI
    convenience only — the backend (`usersService.updateUser`/`deleteUser`,
    see backend README "Roles y control de acceso") re-checks independently on
    every write and is the actual authority.

### Read-only PM/Buyer/SDE — `usePermissions` write gate

**`PM`, `Buyer` and `SDE` are read-only roles.** The backend
enforces this at the route level (`OPERATIONAL_WRITE_ROLES` now blocks all three on every
mutating verb — see the backend README "Roles y control de acceso") except two named
writes each keeps: adding a note, and marking prospect interest. The frontend mirrors the
coarse gate structurally so read-only users don't see write controls the API would reject.

- **`src/hooks/usePermissions.ts`** — `usePermissions()` returns
  `{ canWrite, role }`, where `canWrite` is true only for `SSD` (mirrors the backend's
  `OPERATIONAL_WRITE_ROLES`). **This is the single point to expand** if per-module/per-activity
  permissions are ever needed — call sites already funnel through it. The two named
  exceptions (notes, prospect interest) are **not** routed through this hook — the notes UI
  (`NotesSidePanel.tsx`) always shows its add/edit/delete controls (the backend's
  `NOTE_WRITE_ROLES` already allows every operational role), and prospect-interest controls,
  once built, must check role directly rather than `canWrite`.

Every page-level write control (create / edit / delete / move / blacklist / save) is now
gated. Covered:

| Page | Control gated behind `canWrite` |
|---|---|
| `pages/suppliers/SuppliersList.tsx` | **Add Supplier** button (opens the A/B router modal) |
| `pages/events/EventsList.tsx` | **New Event** button |
| `pages/tracker/MRLList.tsx` | **+ Add requirement** button (and the empty-state's "Add the first requirement" action) |
| `pages/tracker/MRLRequirementDetail.tsx` | **Save changes** and **Delete** (the whole header action group) |
| `pages/strategy/StrategyPage.tsx` (`DrilldownView`) | **Edit** (needs-by-year) button |
| `pages/tracker/TrackerSupplierDetail.tsx` (`SupplierDetailBody`) | the entire write action bar — **Delete supplier**, **Move to / Move stage** (all stages), **Send to Blacklisted** |
| `pages/tracker/TrackerSupplierDetail.tsx` (`FormSaveBar`) | the per-tab **Save** button — every tab form on the supplier detail goes through this one component (except the three Intelex tabs below), so one gate covers all of them |
| `pages/tracker/TrackerSupplierDetail.tsx` (`IntelexSaveBar`) | Intelex Record/Timeline's **Save progress** / **Save & continue** buttons — same `canWrite` gate as `FormSaveBar`, see "Intelex tab checkmarks" |

Read-only / navigation controls (view detail, filters, search, pagination, Notes panel view,
`SuppliersDetail` which already renders `origin='suppliers'` read-only) are left visible —
SDE can **see** everything, including every field of an MRL requirement or a supplier tab;
what disappears is the button that would try to persist a change.

**Deliberately left ungated**, and why:

- **The Notes panel** (`NotesSidePanel.tsx`) add/edit/delete controls. This is not a gap:
  the backend's `NOTE_WRITE_ROLES` allows every operational role, so PM/Buyer/SDE really can
  write notes. Gating these behind `canWrite` would remove a permission they have.
- **Prospect interest** (`TabProspects.tsx`) — same reasoning, via the backend's
  `PROSPECT_INTEREST_ROLES`. It checks `role` directly rather than `canWrite`.

`pages/events/EventDetail.tsx` uses a **narrower** gate than the table above — `role === 'SSD'`
directly via `usePermissions()`, not the coarser `canWrite` (PM/Buyer can view events but not
edit them). Both of that page's write controls use it: the header **Edit** button and the
**event status `<select>`** (Upcoming / Ongoing / Completed, plus Canceled — see below). The
status dropdown was previously rendered unconditionally, so a PM/Buyer/SDE got a fully
interactive control whose every use produced an optimistic change, a 403, a silent revert, and
an error toast. `EventFormModal.tsx` serves both create and edit — pass an `event` prop to open
it pre-filled in edit mode, saving through `eventsService.updateEvent`; it has no status field
(create always starts `Upcoming`, and status is edited only from `EventDetail`'s own dropdown).

**Canceling an event is a one-way, time-gated action**, matching the backend rule
(`eventsService.assertCancelable`): events are historical records and are never deleted, and
`Canceled` can only be reached from `Upcoming`, strictly before the event's own start date. The
dropdown's `canOfferCanceled(status, dateStart)` only renders the `Canceled` `<option>` when
that still holds (compared against the browser's local date) — the backend still decides for
real, so a stale page offering it anyway just gets a 409 with the reason, shown via
`toast.validationError`. Once an event's status is `Canceled`, the dropdown is replaced by a
plain read-only badge (`Canceled` is terminal — the backend 409s any further status change).
Picking `Canceled` opens the shared `ConfirmDialog` ("this cannot be undone … stays in the
events history") before the patch is sent; the optimistic update/rollback on the `<select>`
itself is unchanged for every other status.

A 403 from any of these paths no longer reads as a system failure: `ApiError.isUserFixable`
includes 403, and call sites branch on `ApiError.isPermissionDenied` first to raise
`toast.permissionError()` ("You do not have permission for this") instead of
`toast.systemError()` ("Technical problem — not your data … please try again"), which told a
read-only user the failure was the system's fault and invited them to retry forever. See
"Error handling" below.

**Known follow-ups (out of scope here):**

- **Token is in `localStorage`, not an httpOnly cookie.** Moving to httpOnly cookies
  is the right hardening but is deferred; `localStorage` is XSS-readable.
- Fine-grained gating per module/activity — **PM, Buyer and SDE are operationally
  identical today** (a deliberate, permanent decision: all three are read-only except
  notes and prospect interest), and the write gate is one global boolean. Only
  SSD-vs-everyone-else is enforced.

### The demo datasets live in the backend now, not here

Every page and component reads and writes through `src/services/*.ts`; this
frontend no longer contains a `src/data/` directory at all — the old demo
datasets (`pipeline-demo.ts`, `events-demo.ts`, `strategy-demo.ts`) moved to
`backend/prisma/fixtures/*.ts`, where only `prisma/seed.ts` imports them, and
now **only under `SEED_DEMO=true`**. A plain `backend` `npm run seed` seeds just
catalogs + the 21 real GSM-team users via upsert (no deletes), so it is **safe
to re-run against TEST/production** with real suppliers/events already
captured. The demo suppliers/events/strategy (which wipe and reseed those
tables) load only when you run `SEED_DEMO=true npm run seed` for local dev. The
`notifications` demo array is no longer seeded at all — notifications now come
from real backend domain events.

`TrackerSupplierDetail.tsx` — the supplier detail screen — writes through the API
too: its tab saves go through a `saveSupplier(supplier, apply)` helper that clones
the record, applies the mutation, and `PATCH`es only the changed fields (a
denylist drops `stage`/`entrySource`/`prelim_hasIMMEX`/`immexStatus`, which PATCH
can't accept — `immexStatus` is the catalog name the API *returns*, written back
only through `immexAnswer` from the External Registration form);
stage moves, blacklist, complete and promote-to-B2B call the `tracker` endpoints;
notes call the notes endpoints. After each write the screen adopts the fresh
record the API returns (`applyFresh`) instead of re-reading a local array.

### Advancing a stage requires a note

`trackerService.moveSupplierToStage(id, newStage, note)` now takes a **mandatory
`note`** — the backend 400s on an empty/short/junk one (same shared rule as
supplier notes and blacklist reasons; see [backend/README.md](../backend/README.md)).
Every confirmation modal that advances a supplier collects it through the shared
`components/StageNoteField.tsx` (min-length hint fixed at `STAGE_NOTE_MIN = 10` to
match the backend — one line to change if GSM moves the number). Covered modals:
`ParkingLotPrefillModal`, `PreliminaryPrefillModal`, the three
`StageTransitionModal` variants (Preliminary→Supplier Eval, Supplier Eval→Intelex,
Intelex→Completed, where the note field replaces the old always-advance box on the
advance path) and the generic `MoveStageModal` fallback. **Blacklist** keeps its
own `RejectionReasonField` (unchanged) and **Promote to B2B** is a phase change,
not a transition, so it carries no note. All four transition modals
(`MoveStageModal`, `StageTransitionModal`, `ParkingLotPrefillModal`,
`PreliminaryPrefillModal`) share one disabled-until-valid contract: a
`blockedReason`/`canConfirm` pair renders the missing requirement next to the
button and the confirm button itself is `disabled={!canConfirm}` until the note
(and every other required field) is satisfied.

### Send to Blacklisted — availability by stage

The backend accepts a blacklist from any stage except one already `Blacklisted`
or `Completed` (`trackerService.blacklistSupplier`), but the action bar used to
expose that exit only from Preliminary Evaluation, Supplier Evaluation and
Intelex Handoff. Scouting Event and Parking Lot now have their own **Send to
Blacklisted** button too, so a supplier with nowhere good to go is never stuck
without one:

| Stage | Send to Blacklisted | Move to |
|---|---|---|
| Scouting Event | Always enabled (independent of tab completion, the Attendees tab, or `selectedForParking`) | Gated on all five scouting tabs being complete, as before |
| Parking Lot, `parkingSubStatus === 'No Go'` | Enabled | Disabled — *"The supplier is marked 'No Go'. Send it to Blacklisted."* |
| Parking Lot, `'Go'` | Disabled — *"Mark the supplier as 'No Go' to send it to Blacklisted."* | Enabled once the three parking tabs are complete (`canAdvanceParking`, unchanged) |
| Parking Lot, `'Under Evaluation'`, `'On Hold'`, or `parkingSubStatus` unset (`null`/`undefined`) | Disabled — *"The supplier must be marked 'Go' or 'No Go' before advancing or rejecting."* | Same tooltip, also disabled |
| Preliminary Evaluation / Supplier Evaluation / Intelex Handoff | Always enabled (unchanged) | Gated on that stage's tabs (unchanged) |

Every button still opens the shared `BlacklistConfirmModal`, whose rejection
reason remains mandatory (`REJECTION_REASON_MIN`, unchanged). Parking Lot's two
buttons are now always rendered — the old three-branch conditional render is
gone — with the disabled one carrying the tooltip explaining what to change.

### Parking Lot → Preliminary Evaluation — external form data gate

`PreliminaryPrefillModal` now marks **DUNS number**, **Manufacturing country**
and **Manufacturing address** as required (same disabled-until-valid contract as
the other required fields there — see "Advancing a stage requires a note"
above), but this is UI convenience, not the real gate — the backend enforces it
independently (`hasExternalFormData` in
[backend/README.md](../backend/README.md)), so a direct API call with
incomplete data is rejected too. Because the modal's DUNS/country/address
inputs write to `PreliminaryData`/`ParkingData` while the backend's check reads
`CompanyInfo.dunsNumber` and `ParkingData`/`Supplier`'s manufacturing fields, a
supplier can still have the modal's fields filled in yet get rejected by the
backend if those specific source columns are empty — the modal shows the
backend's `BusinessRuleError` message verbatim in that case (`ApiError`'s
`isUserFixable` already covers 409s), rather than a generic one.

**Suppliers migrated from Excel are exempt from this gate**, on both sides.
They never went through the external form, so those three fields have no source
and are captured by hand over time; the backend lets them through unconditionally
(backend/README.md, same section) and the modal matches it. When
`supplier.isExcelMigrated` is `true`, **DUNS number**, **Manufacturing country**
and **Manufacturing address** lose their asterisk and stop entering the
`blockedReason` list, and "Company essentials" gains a non-blocking amber notice
— *"Supplier migrated from Excel — external form data is captured manually.
Fill it in if you have it."* The fields stay editable, and the
9-digit DUNS format rule still applies to **every** supplier the moment a value
is actually typed; it simply no longer fires on an empty field, which only an
exempt supplier can leave empty. Nothing else is relaxed: **Start date**,
**Priority**, **Commodity**, **Primary driver** and the mandatory move note
remain required for everyone, as do the tab checklists in `MoveStageModal` /
`TrackerSupplierDetail`.

### The stage's two leaders — `SSD Leader` and `SDE Leader`

The same modal captures who will lead the stage, in "Identity" right after
**Company name**. Both are **optional**: neither enters `empty` or
`blockedReason`, so a supplier can be moved without them and have them filled
in later from the Preliminary Evaluation → Overview tab, where both are
editable like any other `prelim_*` field (they are not in that tab's
`validate()` either).

- **SSD Leader** is a `<select>` filled from `getUsers()` filtered to role
  `'SSD'`. `GET /api/users` is SSD-only, which is enough here — only SSD can
  move a supplier between stages, so only SSD ever opens this modal. The
  request follows the same `cancelled`-flag pattern the modal already uses for
  `getScoutingEvents()`, and **if it fails the droplist just stays empty**: it
  must never block the move.
- **SDE Leader** is a free-text `<input>`. Exactly one person holds that role
  today and more are expected, so there is no catalog to select from yet.

What both store is the person's **name**, not a user id — see decision 13 in
[backend/README.md](../backend/README.md) for why. In the Overview tab the
SSD Leader droplist goes through `catalogSelect`, which keeps a stored value
that is no longer in the list as an extra option, so a record led by someone
who has since left the system still shows who led it.

`isExcelMigrated` is a backend-computed boolean on the supplier DTO
(`domain/supplierOrigin.ts`, derived from the folio's `XL-` prefix). The
frontend consumes the flag and **never parses the folio itself** — the prefix
convention is a backend detail that is expected to become a real `T_Supplier`
column later. It also explains `hasExternalFormData`: that field is `true` for
every `XL-` supplier, so `isExcelMigrated` is what tells "the data is complete"
apart from "this supplier was never asked for it".

**`TrackerSupplier.events`** is the supplier's linked scouting events —
`{ id, name }[]`, sorted by name, empty when the supplier has none — returned by
both tracker endpoints (see backend/README.md, "Tracker suppliers carry their
linked scouting events"). It powers the Scouting Event stage's **Event** filter
(see "Tracker stage filters" below) — a supplier matches the selected event if
*any* of its linked events matches by name.

Once the move goes through, the **Preliminary Evaluation tabs arrive
pre-filled**: the backend seeds `PreliminaryData` from the supplier's
`CompanyInfo`/`TechnicalInfo`/`CommercialInfo` at the moment the row is created
(see backend/README.md, "Entering Preliminary Evaluation seeds the satellite
from the supplier's profile"). No frontend change was needed — the same
`prelim_*` fields simply come back populated instead of empty, and GSM confirms
or corrects them rather than retyping. Fields the supplier never answered are
still blank, and every value is GSM's to edit from then on: the seed runs once,
at row creation, and never writes over an edit.

`SupplierTrackerCard` shows a small amber triangle next to the supplier name,
Parking Lot only, when the backend-computed `supplier.hasExternalFormData` is
`false` **and** `supplier.isExcelMigrated` is not `true` — a discreet heads-up
that the supplier can't advance yet. Exempt suppliers never get the triangle:
warning about data that will never block them would be noise. Parking Lot itself
stays fully visible and editable; there's no expiry or auto-blacklist for missing
data (intentional — see backend/README.md).

Excel-migrated suppliers instead carry a neutral-grey `faFileImport` icon next
to the name, **in every stage**, titled *"Migrated from Excel — exempt from
external form data."* Tooltip only — no pill, no visible label: it
states where the row came from, it is not a problem to act on.

### Intelex Handoff — level sequencing

Intelex Handoff has an explicit sub-status, `intelex_currentLevel`
(`Investigate | L0 | L1 | L2 | L3 | L4 | Completed`), derived and persisted by the
backend (see [backend/README.md](../backend/README.md)). Both the editable
`TabIntelexTimeline` and the read-only `TabROIntelexTimeline` show it as a **"Current
level" badge** at the top of the card, so there's finally a visible indicator of where
the supplier is inside the handoff.

**Where the level shows up.** Three places, all reading the same field:

- **`IntelexLevelBadge`** ([src/components/IntelexLevelBadge.tsx](src/components/IntelexLevelBadge.tsx))
  — it moved out of `read-only-tabs.tsx` into `components/` once it gained a third
  consumer; `read-only-tabs.tsx` re-exports it so the two Timeline tabs' imports are
  unchanged. Its `compact` prop is the pill alone (no "Current level" caption, no
  bottom margin) for use inside a card.
- **`SupplierTrackerCard`** shows the compact badge **only when the supplier's stage
  is Intelex Handoff** — the level means nothing anywhere else. It shares the status
  pill row with the sub-status chip.
- **`TrackerStage`** renders Intelex Handoff grouped by sub-level
  ([IntelexLevelSections.tsx](src/pages/tracker/IntelexLevelSections.tsx)): two phase
  blocks — **Development** (Investigate–L1) and **Ready for use – monitoring** (L2–L4) —
  each with its count, and inside them one section per level (with its count) in
  sequence order, rendering the usual 3-per-row cards. A level outside the sequence
  (legacy data) goes in a trailing **Other** section. It receives the already-filtered
  list, so search and the **Level** stage-filter (options `INTELEX_LEVELS` plus
  **Other**, see "Tracker stage filters") keep working; empty levels are hidden.
- **`TrackerSupplierDetail`** shows an **Intelex level progress** strip
  ([IntelexLevelProgress.tsx](src/pages/tracker/IntelexLevelProgress.tsx)) above the
  tabs while the supplier is in Intelex Handoff: Investigate → L4, current level
  highlighted, `MONITORING_START_LEVEL` (L2) marked "Ready" and `STRATEGY_ACHIEVED_LEVEL`
  (L3) marked "KPI" — two independent milestones. From L2 on it adds a notice — available
  to buyers since the L2 Real date, the Strategy KPI date added once L3 is also real, the
  supplier already appears under Completed › Ready for use – monitoring, and the final
  close still needs the L4 Real date. The tabs stay editable.

**Phases and the final close.** [src/constants/intelex-levels.ts](src/constants/intelex-levels.ts)
holds the level order (`INTELEX_LEVELS`, `INTELEX_HANDOFF_LEVELS` without `Completed`,
`INTELEX_LEVEL_COLOR`) and the phase helpers (`intelexPhaseOf`,
`isIntelexMonitoringLevel`, `intelexLevelsOfPhase`, `INTELEX_PHASE_LABELS`), anchored on
`MONITORING_START_LEVEL` (L2) and mirroring the backend's `domain/intelexLevels.ts`. This
is independent of `STRATEGY_ACHIEVED_LEVEL` from `utils/strategy-helpers.ts` (L3), which
drives only the Strategy KPI criterion (Dashboard cards, `StrategyPage`) by reading the
sequence-aware `intelex_currentLevel` — never a raw Real date on its own — so no
phase/monitoring logic reads it. The detail's **Move to** button for Intelex Handoff is
disabled until Record/Timeline/Efficiency are **complete** (derived from the saved data,
not from clicking Save — see "Intelex tab checkmarks" below), which already implies the
L4 Expected and Real dates; its tooltip names exactly which of the three tabs is still
open and is worded to match the backend's `BusinessRuleError` message. The backend
enforces the same rule (409) via `describeIncompleteIntelexTabs` — a direct API call
can't close a supplier the UI would have kept disabled.

### Intelex tab checkmarks — "Save progress" vs. "Save & continue"

A tab's ✓ (`supplier.intelexTabsCompleted`) is **derived by the backend** from the saved
dates/fields (`domain/intelexLevels.deriveIntelexTabFlags`, see
[backend/README.md §2.2d](../backend/README.md)) and comes back on the next fetch —
nothing in `TrackerSupplierDetail.tsx` sets it directly any more. GSM saves Intelex
level by level (to see efficiency and advance L1 → L2), so partial saves have to stay
possible without earning a ✓ they don't support.

Record, Timeline and Efficiency each expose **two actions** through the shared
`IntelexSaveBar` (replacing the single-button `FormSaveBar` these three used before):

- **Save progress** — always allowed on valid data (the tab's `validate()`, unchanged:
  only a business-rule violation on what *was* entered blocks it — e.g. a date earlier
  than the pre-eval start, or than the record creation date). Never advances, never
  implies a ✓.
- **Save & continue** — the same save, but it only moves to the next tab when the
  tab's completion rule is met on what was just saved (checked locally with the
  frontend mirror, `isIntelexRecordComplete`/`isIntelexTimelineComplete` in
  `constants/intelex-levels.ts`); otherwise the progress is still saved, the user stays
  on the tab, and a toast names exactly which fields are still missing.

**Record** dropped its required-field validation (`creationDate`/`recordNumber` used to
block *any* save) — those two fields now gate only the ✓ and the advance, the same as
Timeline already did. **Efficiency** has no fields and no action of its own any more: its
✓ is literally Timeline's (`isIntelexEfficiencyComplete === isIntelexTimelineComplete`),
so `TabIntelexEfficiency` is now pure display — it reads `intelex_efficiencyL0..L4`/
`efficiencyGlobal` straight off the wire, like `TabROIntelexEfficiency`, keeping only the
"derived automatically" banner the read-only version doesn't need.

**Completed has two sections** (`TrackerCompleted`), sharing one search + Commodity/Buyer
filter set: **Ready for use – monitoring (L2–L4)** — ACTIVE Intelex Handoff suppliers at
L2+, loaded with `getIntelexPhaseSuppliers('monitoring')` (`GET /tracker/suppliers?stage=
Intelex Handoff&phase=monitoring`), showing folio, name, commodity, current level badge,
L2 Real and buyer, and opening the **editable** tracker detail; and **Closed** — the
terminal Completed stage, unchanged and read-only. The monitoring section is a view only:
those suppliers still count as Intelex Handoff everywhere (Home, Visuals, Reports), and a
supplier here with no L3 Real does not count toward the Strategy KPI.

The **Timeline** tab mirrors the backend's sequencing rule structurally: a level's
**"Real"** date input is **disabled + greyed (with a tooltip)** until the previous
level's Real date has a value — Investigate is always open, and **"Expected" inputs stay
enabled** for every level. So you can't even type an out-of-sequence Real; if one somehow
reaches the API, the backend rejects it with a 409. Capturing a Real advances the badge on
the next fetch. `intelex_currentLevel` is on the `PATCH_DENYLIST` (server-derived,
read-only) so the tab-save diff never pushes it.

### Intelex Handoff — efficiency comes from the server

Each level's efficiency is **how late its own Real date landed against its own
Expected date**, through the GSM team's stepped penalty (`<= 5` days → 95%, sliding
down to a 50% floor past 25 days), plus a **Global** value averaging the levels that
have one. The formula and all six stored values are the backend's
([backend/README.md §2.2c](../backend/README.md)); it used to be a
planned-vs-actual ratio measured from the record creation date, which in practice
only ever showed 0% or 100%.

**The frontend reads, it does not compute.** `TabROIntelexEfficiency` (read-only) and
`TabIntelexEfficiency` (the editable tab — pure display now, no action of its own; see
"Intelex tab checkmarks" above) both render `supplier.intelex_efficiencyL0..L4` and
`intelex_efficiencyGlobal` straight
from the wire, so the two cards and the database can't disagree. All six fields are on
the `PATCH_DENYLIST` alongside `intelex_currentLevel` — saving the Timeline sends only
the dates, and the backend's response carries the recomputed scores back.

The one exception is the **live preview inside the editable Timeline form**, which has
to score dates the user has typed but not yet saved: `intelexLevelEfficiency(expected,
real)` in [read-only-tabs.tsx](src/pages/tracker/read-only-tabs.tsx) is a **deliberate
duplicate** of the backend's five branches, labelled as such at both ends — retune one,
retune the other. Investigate shows *Not scored* there: it has no efficiency column.

The **Global** row closes both Efficiency cards under a heavier rule, and appears only
once at least one level has a score (it is `null` until then, never 0% — an
uncaptured level is skipped by the average, not counted as a failure).

### Stage tabs — Visit belongs to Supplier Evaluation

GSM moved the **Visit** tab out of Preliminary Evaluation and into Supplier
Evaluation, as the **last** of its three tabs. In
[src/pages/tracker/TrackerSupplierDetail.tsx](src/pages/tracker/TrackerSupplierDetail.tsx):

| Stage | Tabs, in order | Advance gate |
|---|---|---|
| Preliminary Evaluation | Overview → Capabilities | both complete |
| Supplier Evaluation | Competitiveness → Fundamentals → Visit | all three complete |

- The tab id is **`se_visit`** (was `prelim_visit`), and the components are
  `TabSEVisit` / `TabROSEVisit` (was `TabPrelimVisit` / `TabROPrelimVisit`),
  titled *"Supplier Evaluation — Visit …"*.
- **The field bindings/wire names did not change.** Visit still reads and
  writes `prelim_visitDatePlanned`, `prelim_visitDateCompleted`,
  `prelim_visitParticipants`, `prelim_strengths`, `prelim_weaknesses`,
  `prelim_observations`, `prelim_recommendations`. Those columns now live on
  `SupplierEvalData` in the backend (moved from `PreliminaryData` as of
  2026-08-17 — see [backend/README.md](../backend/README.md); the wire rename
  to `eval_*` is still pending, see its "Pending TODOs" section), but the
  `prelim_*` wire contract is unchanged, so this move is invisible from the
  frontend: a supplier whose
  visit was reported before the move shows the same data under the same tab.
  The completion flag is a key of `supplierEvalTabsCompleted`, not of
  `preliminaryTabsCompleted`.
- `utils/tracker-helpers.ts` follows the new grouping in its per-stage field
  lists: the Visit fields count towards **Supplier Evaluation**'s completion
  percentage, not Preliminary's (see "Information completeness" below).
- `CompletedSupplierDetail` (the read-only full-history view) shows Visit as a
  third sub-tab under **Supplier Eval** rather than under **Preliminary**.

### Read-only tabs — shared between Completed and Blacklisted

**All 17** `TabRO*` components (one per stage's read-only card —
`TabROScoutingEvent`, `TabROAttendees`, `TabROAgenda`, `TabRONextStep`,
`TabROParkingOverview`, `TabROSEFundamentals`, `TabROIntelexTimeline`, …),
`TabCompletedOverview` (the consolidated "who is this supplier" summary), the
shared primitives `DisplayCard`/`DisplayField`/`Badge`/`SectionTitle`/`InfoRow`,
`HistoryTimeline`, and the Intelex efficiency helpers (`daysBetween`,
`intelexLevelEfficiency`, `intelexEffColor`, `INTELEX_EFF_LEVELS`, and
`IntelexLevelBadge` — now defined in `components/IntelexLevelBadge.tsx` and
re-exported here, see "Intelex Handoff — level sequencing") live in
[src/pages/tracker/read-only-tabs.tsx](src/pages/tracker/read-only-tabs.tsx),
not in `TrackerSupplierDetail.tsx`.

**The dependency runs one way and must stay that way.** `read-only-tabs.tsx`
imports nothing from `TrackerSupplierDetail.tsx`; all three detail screens
import from it. `TrackerSupplierDetail` imports them for its own read-only
sub-tabs (e.g. the `SupplierDetailBody` write flow shows `TabROParkingOverview`
once Parking Lot is complete) and for the Timeline form's live efficiency
preview — the displayed numbers themselves come from the server (see "Intelex
Handoff — efficiency comes from the server"), so the write and read-only views
can't drift. `CompletedSupplierDetail` and `BlacklistedSupplierDetail` import
the same components directly — there is exactly one implementation of each
stage's read-only card, never a copy per consumer.

Four of these (`TabROAttendees`, `TabROAgenda`, `TabRONextStep`,
`TabCompletedOverview`) used to be *defined* in `TrackerSupplierDetail.tsx` and
imported back out of it, which made the module boundary documentation-only. The
cost was measurable: because the two read-only screens could only reach
`read-only-tabs.tsx` *through* the 3000-line editable page, Rollup had no choice
but to fold the whole module into that page's chunk, so opening a blacklisted or
completed supplier downloaded ~127 KB of an editable detail view that reader
would never use. With the four moved, `read-only-tabs` is its own ~18 KB chunk
and neither read-only screen's bundle references
`TrackerSupplierDetail-*.js` at all.

If a component here needs a helper that currently lives in
`TrackerSupplierDetail.tsx`, **move the helper into this file** — do not add an
import in the other direction.

### Blacklisted supplier detail — stage-scoped tabs

`BlacklistedSupplierDetail` mirrors `CompletedSupplierDetail`'s tab layout
(same `SubTabBar`, same `TabRO*` components), but a blacklisted supplier never
finished the pipeline, so it only ever populated the tabs up to the stage it
was rejected from. The wire `stage` field already carries that stage — the
backend mapper substitutes `stageBeforeExit` into `stage` for blacklisted rows
(see "Information completeness" below) — so the page derives which tabs to
show from `stageIndex(supplier.stage)` (`utils/tracker-helpers.ts`), a small
frontend-only mirror of the backend's stage ordering (the backend's own
`stageIndex` lives in domain code the frontend can't import). A supplier
blacklisted from Parking Lot shows only Overview/Scouting/Parking/Timeline; one
blacklisted from Intelex Handoff shows all 6 stage tabs plus Timeline.
**Timeline** is the one tab Completed doesn't have — a plain read-only render
of `supplier.history` via the shared `HistoryTimeline` component, the same
dot-timeline `TrackerSupplierDetail`'s own History tab shows. The **Rejection
Details** card (rejected by / date / last stage / reason) sits above the tabs
and is not part of any of them, since it should stay visible no matter which
tab is active.

Re-entering a blacklisted supplier into the active pipeline is explicitly out
of scope — `moveSupplierToStage` still rejects any move on a `BLACKLISTED`
supplier — see [backend/README.md](../backend/README.md)'s "Pending TODOs" section.

**Fundamentals gained a "Cost Model" Y/N select**, right after *SDA signed*, using
the same `ynSelect` helper and grid as the other document fields. It maps to
`prelim_costModel` and is **optional** — like TC&Cs / TTC&Cs / NSR / SDA it is not
required to save the tab, and it is **not** part of the gate that sets
`selectedForDevelopment` (still RFQ = Y && NDA = Y). `TabROSEFundamentals` renders
it read-only in the same position.

## Registering a supplier — forms A and B

A supplier enters the system through one of the two forms behind the
**Add Supplier** button (`AddSupplierRouterModal`). Step 1 picks the channel;
step 2 is the form. Both write to the database via the API — there is no
in-memory path any more.

| Channel | Form | `entrySource` | Starting stage |
|---|---|---|---|
| **External Registration** | A — 7 sections (last is *Compliance & manufacturing*) | `Scouting Event` | Scouting Event |
| **Internal Recommendation** | B — 5 sections | `Recommendation` | Parking Lot |

Both open with the **Direct/Indirect filter**. SSD only manages Direct product
suppliers; selecting *Indirect* does not leave the step — pressing **Next** with
Indirect selected shows `IndirectExit` (FormShell.tsx), which asks the supplier
to email `contacto.proveedores@nexteer.com` and creates nothing.

The modal has **no Cancel button and no click-outside-to-close** on any step —
the header **✕** is the only way to close it (GSM, 2026-07-17).

Registration is **two requests**: the first creates the supplier core row, the
second (`PATCH /api/suppliers/:id`) routes the extended profile to its satellite
tables. The first request differs by form:

- **Form A (External Registration)** goes through
  `suppliersService.registerSupplierForEvent` → `POST /api/events/:eventId/suppliers`,
  which creates the supplier **and** its `T_Event_SupplierEntry` link atomically,
  so the supplier shows up under the event's "Registered suppliers". An event is
  mandatory for this form; `entrySource`/`scoutingInput` are **not** sent — the
  backend derives both from the event record.
- **Form B (Internal Recommendation)** goes through
  `suppliersService.registerSupplier` → `POST /api/suppliers` (the fixed 17-field
  schema, which sets `entrySource: 'Recommendation'` → Parking Lot). It has no
  event concept.

Questions the schema cannot store are attached as a **supplier note** (see
[backend/README.md §4.1](../backend/README.md) for the field→column mapping).

> **These two forms are no longer the only door.** Suppliers can also register
> themselves through an external Microsoft Form, which Power Automate posts to
> `POST /api/public/form-intake` — a backend-only route with no UI in this app
> (see backend/README.md §3). It reaches the same `createSupplier` /
> `addSupplierToEvent` logic and applies the same field conversions
> `payload.ts` applies here, mirrored server-side in
> `backend/src/domain/formIntakeMapper.ts`. Anything changed in `payload.ts` —
> especially `EMPLOYEE_RANGES`, which that file duplicates — has to change there
> too.
>
> **The mirror is partial in one direction.** Since 2026-08-24 the external Form
> asks fifteen questions these two in-app forms do not (HQ city/country,
> manufacturing city, general manager, first contact with Nexteer, tooling design,
> raw-material index, applications, footprint, years in Mexico, market, business
> sector, automotive %, export local content % and destination countries), and the
> backend now has a column for each. They are **backend-only**: nothing in this app
> collects or displays them, and `payload.ts` has no counterpart to keep in step.

**Commodity is not defined in Scouting Event.** In Form A the Product section leads
with a free-text **"Type of Products"** field (the primary field — what the supplier
makes), and the **Commodity selector is optional**: leaving it blank sends the
`PENDING_GSM_COMMODITY` placeholder (`'TBD -- Pending GSM'`), because GSM assigns the
real commodity later. `ParkingLotPrefillModal` still makes commodity **required** —
blank fails validation like any other required field — but the placeholder itself no
longer blocks the move: `commodity === PENDING_GSM_COMMODITY` is a valid, non-empty
value now, so a supplier can advance from Scouting Event to Parking Lot still carrying
it. The modal instead shows a non-blocking amber notice under the Commodity selector
— *"This supplier still has the pending "TBD -- Pending GSM" commodity. Assign it a real
commodity soon; the advance is not blocked."* — as a nudge to assign the real
value soon rather than a gate. Form B (Internal Recommendation) goes straight to
Parking Lot, so its commodity is still expected to be a real value from the start,
though it is no longer specially enforced beyond the shared required-field check.

**"Other" free-text.** Every closed question that offers *Other* reveals a
"please specify" input (`SelectWithOther` / `MultiSelectWithOther` in FormShell);
`resolveOther` / `joinListWithOther` (payload.ts) fold the typed text into the
value as `Other: <text>`. **Amount + unit** questions (press capacity → tonnes,
annual revenue → currency) use `QtyUnit` and are joined into their single column
(e.g. `500 T`, `120000000 USD`).

### Catalogs

- [src/constants/catalogs.ts](src/constants/catalogs.ts) — **confirmed** catalogs
  (`COMMODITIES` and the C_* tables) plus form option lists GSM has confirmed,
  including `CONTACT_CHANNELS` (Q7) and `EMPLOYEE_RANGES` (Q25). `PENDING_GSM_COMMODITY`
  (`'TBD -- Pending GSM'`, the backend's 37th commodity value) lives here too but is
  **kept out of `COMMODITIES`** — it is auto-assigned when GSM has not defined a
  commodity, never offered as a pickable option. So any per-commodity view that
  iterates `COMMODITIES` misses those suppliers unless it adds them explicitly, as
  the Visuals strategy chart does with its own "TBD -- Pending GSM" row.
- [src/constants/catalogs-pending-gsm.ts](src/constants/catalogs-pending-gsm.ts) —
  ⚠ **placeholders** still awaiting GSM. Do not merge them into `catalogs.ts`;
  move each one over as GSM confirms it, as was done for Q7/Q25.

### FilterPanel — the shared "Filters" popover

[src/components/FilterPanel.tsx](src/components/FilterPanel.tsx) is the
canonical "Filters" button + popover that sits next to `SearchBar` on every
list page with filters: `UserManagement`, `EventsList`, `SuppliersList`,
`MRLList`, `TrackerBlacklisted`, `TrackerCompleted` and `TrackerStage`. It is
generic — it renders whatever filter controls a caller passes as `children`
(wrapped in [`FilterField`](src/components/FilterField.tsx) for the
label-above-control look, usually a [`CatalogSelect`](src/components/CatalogSelect.tsx)
or a plain `<select>` where the display label differs from the stored value,
e.g. `TrackerStage`'s SLA status) and only tracks `activeCount` (for its
badge/active styling) and `onClearAll`. [`NumberOperatorFilter`](src/components/NumberOperatorFilter.tsx)
extracts the `>`/`<` + number combo from `TrackerStage`'s "Days in stage"
filter into a reusable control with the same `operator: 'gt' | 'lt' | ''` +
string-value shape, and `TrackerStage` now renders it through `FilterPanel`
unchanged.

Each page keeps its own filter state, options-derivation and `onChange`
logic exactly as before — the migration only moved *where* the controls
render, from inline `<select>`s/pills next to the search bar into the
panel. The duplicated local `FilterDropdown` helpers that used to live in
`UserManagement.tsx` and `SuppliersList.tsx` are gone now that both call
sites render `CatalogSelect` inside `FilterPanel` instead.

**`Dashboard.tsx`'s Period control is the one exception, on purpose.** It
(see "Period filter on Visuals" below) is a page-wide date range for the chart
dashboard, not a search-bar-adjacent table filter — there's no `SearchBar` next
to it — so it stays an inline `<select>` (plus two date inputs for a custom
range) rather than a `FilterPanel`. Visuals' **per-card** filters do use
`FilterPanel`, with its `compact` prop: an icon-only trigger (22px tall, the
height of `ChartTypeSelector`, with `label` as its tooltip and accessible name)
that fits in a card header. The badge and the panel are the same as the full-size
trigger's.

### Tracker stage filters — global + per-stage

`TrackerStage.tsx` renders the same **5 global filters, in the same order, on
all 5 working stages** — Commodity, Buyer, Country, SLA status, Days in stage
— with options derived from the suppliers loaded for that stage (same pattern
Commodity always used). Below them, a small divider labelled with the stage
name introduces that stage's own filters, declared in
[src/pages/tracker/stageFilterConfig.ts](src/pages/tracker/stageFilterConfig.ts)
(`STAGE_FILTER_CONFIG`, keyed by stage name) as an array of `{ key, label,
getOptions, matches }` entries — adding a filter to a stage is one array entry,
not a JSX branch. Every entry renders as one more `CatalogSelect` inside the
panel, and `TrackerStage` combines all of them (global + stage-specific) with a
logical AND:

| Stage | Stage-specific filters |
|---|---|
| Scouting Event | Event (matches if *any* linked event matches by name — see `TrackerSupplier.events` above), Scouting phase |
| Parking Lot | Sub-status (`parkingSubStatus`), Entry source |
| Preliminary Evaluation | SSD Leader, SDE Leader, Priority |
| Supplier Evaluation | SSD Leader (same `prelim_ssdLeader` field — it's captured once, in Preliminary Evaluation's Overview tab, and carried forward), Visit status (derived from `prelim_visitDatePlanned`/`prelim_visitDateCompleted`: Not planned / Planned / Completed) |
| Intelex Handoff | Level (`intelex_currentLevel`, options in `INTELEX_LEVELS` order plus a trailing **Other**) |

`NOT_SET` (`stageFilterConfig.ts`) is the literal string `'Not set'`, used as
both the option's value and its label so it renders through the plain
`CatalogSelect` (`options: readonly string[]`) with no separate value/label
plumbing — offered wherever the underlying field is nullable, so a supplier
with no value on that field is never unreachable by filtering.

**Active count, "Clear all" and the header's "X of Y suppliers"** all fold in
both the 5 global filters and however many stage-specific ones are active.
**Everything resets on a stage change** — search text, every global filter and
every stage-specific value — via a `useEffect` keyed on the decoded stage name
(`TrackerStage` stays mounted across `/tracker/stage/:stageName` navigations,
so without this a filter picked on one stage would silently carry into the
next). That same effect re-seeds from the URL, generalizing the old
`?commodity=`-only seeding to every global filter key (`?commodity=`, `?buyer=`,
`?country=`, `?sla=`, `?daysOperator=`/`?daysValue=`) plus each stage-specific
filter's own key (e.g. `?parkingSubStatus=`) — so
`/tracker/stage/Parking%20Lot?buyer=Acme` opens pre-filtered on first load. An
unknown seeded value can't crash the page: `CatalogSelect` already renders any
value outside its options list as an extra selected option (see "Catalogs"
above), so the filter just shows active and yields zero results until the user
clears it.

`TrackerCompleted.tsx` and `TrackerBlacklisted.tsx` seed their own Buyer
dropdown from `?buyer=` the same way, via a `useEffect` keyed on
`searchParams.get('buyer')` — so `/tracker/completed?buyer=Acme` and
`/tracker/blacklisted?buyer=Acme` also open pre-filtered. This is what the
Visuals "Summary by Buyer" accordion (see "Period filter on Visuals" below)
deep-links into.

**Buyer/Country and the blank-value collision.** `CatalogSelect` always renders
its own `<option value="">{placeholder}</option>` first (see "Catalogs" above).
A supplier whose `buyer` (or, on `TrackerStage`, `country`) is blank contributes
a second, indistinguishable `<option value="">` — selecting it used to be a
no-op, identical to clearing the filter, and made those suppliers permanently
unreachable by filtering. The fix lives in
[`utils/tracker-helpers.ts`](src/utils/tracker-helpers.ts): `optionsWithUnassigned`
builds the sorted real values plus a trailing, non-empty `'Unassigned'`
(`UNASSIGNED_LABEL`) entry whenever at least one supplier's field is blank, and
`matchesUnassignable` matches that option by blankness (`isUnassigned`) rather
than by comparing the field to the literal string `'Unassigned'` — so a buyer
whose real name happens to be "Unassigned" still matches on equality, never on
blankness. `buyerLabel` (also shared here, used by `Dashboard.tsx`'s "Summary by
Buyer") is the display-side counterpart: same blank check, same label. Commodity
never hits this — `commodity` is a required, non-blank catalog field on every
supplier (`min(1)` server-side) — so its filter is unaffected.

### Design tokens — the brand palette

[src/constants/designTokens.ts](src/constants/designTokens.ts) is the single
source of truth for the brand/layout palette. Import from here instead of
writing a hex literal in a `style={{}}`:

> `src/tokens/` (colors, typography, spacing, layout, motion, charts, icons) is
> a second, additive token set copied verbatim from the Nexteer UI Kit v7
> standard, along with the components that need it (`Card`, `Button`,
> `useHover`, `InfoHint`, plus the updated `KpiCard`/`EmptyState`). No
> screen currently consumes it directly — the one that did (`PageHeader`) was
> retired, and the now-unused component removed — but
> `KpiCard`/`CardHeader` (both screen-level) render `InfoHint` internally, so
> the kit now reaches every screen through that one door. The kit is kept in
> place as the base for the next screen to adopt it directly. It is **not** a
> replacement for `designTokens.ts`, and the two coexist deliberately; see
> `UI_STANDARD.md`
> (shipped alongside the kit) before extending either one.

| Token | Value | Was |
| --- | --- | --- |
| `BRAND_COLORS.header` | `#AA0202` | header bar |
| `BRAND_COLORS.sidebar` | `#808285` | sidebar + all secondary/muted text |
| `BRAND_COLORS.background` | `#EEEEEE` | page background, dividers |
| `BRAND_COLORS.cards` | `#FFFFFF` | card and panel surfaces |
| `BRAND_COLORS.accentRed` | `#DC0202` | primary action / destructive accent |
| `BRAND_COLORS.userBlock` | `#6B7280` | user block / muted secondary text |
| `NEUTRAL_COLORS.border` | `#D1D3D4` | default input/button border |
| `NEUTRAL_COLORS.borderLight` | `#E0E0E0` | lighter card border |
| `NEUTRAL_COLORS.panelBg` | `#F7F7F7` | inset panel / table header fill |
| `NEUTRAL_COLORS.textDark` | `#333333` | dark body text |
| `ACCENT_COLORS.info` | `#0084C0` | info/link accent, MRL & Strategy headers, B2B badges |
| `ACCENT_COLORS.purple` | `#C026D3` | secondary accent (e.g. the "strategy updated" notification icon) |
| `ACCENT_COLORS.pink` | `#EC4899` | calendar/events accent (Upcoming Events date tiles, KPI card left stripe) |

`ACCENT_COLORS` is a deliberately open set — new accents are added here as UI
needs surface distinct colours, rather than inlined as hex literals. It is
consumed from the token at every call site outside
`stage-config.ts` itself, same as `BRAND_COLORS`/`NEUTRAL_COLORS`. The file
also re-exports `TRACKER_STAGE_CONFIG` / `TERMINAL_STAGE_CONFIG` so a caller
needing both palettes has one import.

**Transparency suffixes** keep the token and append the alpha as a template
string — `` `${BRAND_COLORS.accentRed}26` ``, not `'#DC020226'`.

Three things are deliberately **not** tokenised: `#000000` (~275 uses), which is
generic black body text rather than a brand colour; the stage colours, which
belong to `stage-config.ts` (below) because they are paired with names and icons
there — including the two entries whose values happen to equal `ACCENT_COLORS.info`
(`Intelex Handoff`) and `ACCENT_COLORS.purple` (`Supplier Evaluation`), left as
plain hex in that file by the same rule; and `#6ABF4B` (~68 uses), a repeated
green that has no token yet — a
candidate for a future extension, not something to inline a new name for.

### Stage colours

[src/constants/stage-config.ts](src/constants/stage-config.ts) holds stage
colours/icons as a synchronous constant — `getStageColor()` is called inline all
over the render tree, so a colour must not await a round-trip. The API serves the
same colours for the 5 working stages; Blacklisted and Completed are exits from
the board rather than columns on it, so only this file describes them.

## SLA colours — and the day count — come from the backend

`supplier.sla` and `supplier.globalSla` are **derived and persisted by the backend**
(thresholds and mechanism: [backend/README.md §2.1](../backend/README.md)). The
frontend must never re-derive a colour from a day count — it only maps the state
name to a hex through `slaColors` / `slaLabels` in
[src/utils/tracker-helpers.ts](src/utils/tracker-helpers.ts), which is also where
`slaBarScaleDays` lives (a display-only denominator for the progress bars).

**`supplier.daysInStage` is the single day counter**, and it is derived the same
way: the backend recomputes it from the current stage's anchor date on every read,
for all five active stages, so it advances with the calendar and can never
disagree with the SLA dot next to it. Render it as-is.
[src/pages/tracker/SupplierTrackerCard.tsx](src/pages/tracker/SupplierTrackerCard.tsx)
used to prefer **`supplier.parkingDaysElapsed`** for Parking Lot cards — a second
counter backed by `T_Supplier_ParkingData.DaysElapsed` that nothing in the backend
wrote (null except for a few demo rows with hand-written values). That fallback
went first, the same way the old dual "Timeliness" indicator was retired in favour
of one value; **the column itself is now gone too**, dropped from the Prisma
schema, the production baseline, the mapper and the seed. The API therefore no
longer returns `parkingDaysElapsed` at all, and sending it in a `PATCH` is
rejected as non-patchable. `ParkingLotPrefillModal` already refrains from sending
it. `TrackerSupplier.parkingDaysElapsed` survives in
[src/types/index.ts](src/types/index.ts) only because the backend demo fixtures
import that type and still populate the field; it is inert on both sides.

⚠️ **While the services are still mocks, the rendered colour is only as fresh as
`backend/prisma/fixtures/pipeline-demo.ts`.** The demo rows carry hand-written `sla` values that no
longer match their own dates, so the detail page can show a live day count next to a
stale state — e.g. `ps6` renders "123 days · At risk" because the demo says
`sla: 'yellow'`, while the backend returns `red` for that same supplier. This
resolves itself when the services are switched to `fetch`; it is not a bug in the
rendering.

## Information completeness — counted from fields, not from tabs

The second bar on every tracker card (`SupplierTrackerCard`, via
`getInfoCompletionPercent` in
[src/utils/tracker-helpers.ts](src/utils/tracker-helpers.ts)) answers a different
question from the SLA dot next to it: **how much of this supplier's data is
captured for the stage it is in right now.** SLA is about elapsed time; this is
about filled fields. The card keeps them visually separate on purpose.

It used to count **completed tabs** — which measured a click, not data, so a
supplier could read **100% with almost every field empty**. GSM reported exactly
that: a supplier at 100% with only the NDA filled in. The rule is now:

```
percent = round(filled fields of the current stage / total fields of that stage × 100)
```

- **Only the current stage counts.** That is what makes the number restart when a
  supplier advances — the new stage is simply a different denominator. There is no
  explicit reset anywhere. A stage nothing prefilled starts at **0%**; one entered
  through `ParkingLotPrefillModal` / `PreliminaryPrefillModal` or the registration
  form starts at whatever those populated (a Preliminary supplier arriving through
  the prefill modal shows ~31%, its 10 prefilled fields out of 32).
- **Filled** means not `null`/`undefined`, not a blank or whitespace-only string,
  and not an empty list. **`false` and `0` count as filled** — they are real
  answers. The whole Competitiveness tab is one key, **`prelim_hasParts`**. It
  is the server-side summary of `prelim_parts`, because list items don't carry
  the part list (see "List items vs. full suppliers"). It counts once the
  supplier has at least one part. Here `false` means "no parts", so it is the
  one boolean where `false` counts as missing.
- **Intelex Handoff** is computed the same way; it no longer returns a hardcoded
  100.
- **Terminal suppliers.** A blacklisted row already arrives carrying the stage it
  was rejected from (the backend mapper substitutes `stageBeforeExit` into
  `stage`), so it scores against that stage like any other supplier. A completed
  one reports `stage: 'Completed'` and its pre-exit stage is not on the wire, so
  it returns **0** rather than inventing a denominator.

**The field lists are exported constants**, one per stage —
`SCOUTING_EVENT_FIELDS` (27), `PARKING_LOT_FIELDS` (16),
`PRELIMINARY_EVALUATION_FIELDS` (32), `SUPPLIER_EVALUATION_FIELDS` (15),
`INTELEX_HANDOFF_FIELDS` (14). They are typed `readonly (keyof SupplierListItem)[]`,
so a key that no longer exists on the type is a compile error, and so is a key that
the list endpoints don't send. The card runs on list items, so every field
counted here must be on the list. The backend list DTO keeps `dunsNumber`,
`website`, `phone`, `contactEmail` and `certifications` for exactly this reason. They are transcribed
from the **read-only tab components** in `pages/tracker/read-only-tabs.tsx`
(`TabROParkingOverview`, `TabROPrelimOverview`, `TabROSEFundamentals`, …), which
are the authoritative enumeration of what each stage holds. **Adding a field to a
tab means adding its key to the matching list**, or the denominator silently
under-reports. Deliberately excluded: derived values a tab renders but nobody
types (Intelex Record's "Days from Pre-eval", the entire Intelex **Efficiency**
tab, `intelex_currentLevel`), and the tab-completion booleans themselves.

> These lists are **display** fields, not a validation contract. Listing a field
> does not make it required to save a tab or to advance a stage — those rules are
> unchanged. Whether any field becomes mandatory is a separate, still-open GSM
> decision.

`getDocsBarColor` (≥75 green, ≥50 amber, else red) derives its percentage from
`documents`/field completion, not from a stored column — the dead column it
used to ignore was dropped (see backend/sql/CAMBIOS_ESQUEMA.md).

## Loading, empty and KPI states — Nexteer UI v4 shared components

`components/LoadingState.tsx`, `components/EmptyState.tsx` and `components/KpiCard.tsx`
are the **canonical** implementations of these three building blocks, aligned to the
Nexteer UI component kit (v4). No screen defines its own private spinner or KPI card
any more; `UserManagement`'s zero-data empty text is the one remaining ad-hoc empty
state (out of scope for this pass — see below).

**`LoadingState`** — a 72×72 circular progress ring (`#F3D6D6` track, `#DC0202` arc,
spinning 1.1s linear) around a contextual 22px Font Awesome icon (`icon` prop, defaults
to `faChartLine`), with a bold 15px message below and an optional 13px submessage.
`message` defaults to `"Loading elements…"`; the legacy `entity` prop still works
(`"Loading {entity}…"`) so old call sites compile unchanged. `fullScreen` renders it as
a fixed, full-viewport overlay instead of an inline block; `fill` (see below) fills and
centres it in the `<main>` content area instead.

`LoadingState` renders `null` until `delayMs` (default `400`) has elapsed since it
mounted, so a fetch that resolves quickly (the common case against the Test server)
never flashes the spinner — the screen goes straight from one view to the next. Pass
`delayMs={0}` to skip the delay and show the loader immediately. This threshold is
intentional debouncing, not a bug — don't remove it.

**Three thresholds, deliberately ordered.** A lazy navigation has two waits in a row
(chunk download, then the page's first fetch), so the loaders that cover them are
staggered rather than all sitting on one number:

| Threshold | Who passes it | Covers |
| --- | --- | --- |
| `350` | `App.tsx`'s `<Suspense>` fallback | Chunk download + first render. The only loader a normal navigation shows. |
| `600` — `PAGE_FETCH_DELAY_MS` | A page whose *whole* body is the loader while its initial fetch runs | An abnormally slow backend response, *after* the chunk already arrived. |
| `400` (default) | Section loaders — a table body swapping while the page's header and filters stay on screen | A refetch that doesn't displace anything already on screen. |

`components/loadingDelays.ts` holds `PAGE_FETCH_DELAY_MS` and the reasoning. The point
of it being *above* the Suspense threshold is that a page-level loader on the same
number would simply take over from the fallback, showing two spinners with two
different icons for one navigation — the bug this ordering fixes. It is still a real
safety net: if the fetch itself runs long, the page loader appears at 600ms.

The 11 page-level call sites pass it: `Inicio`, `Dashboard`,
`Reports`, `StrategyPage`, `EventDetail`, `SuppliersDetail`, `TrackerStepperView`,
`TrackerSupplierDetail`, `BlacklistedSupplierDetail`, `CompletedSupplierDetail`,
`MRLRequirementDetail`. The section loaders (`TrackerStage`, `TrackerBlacklisted`,
`TrackerCompleted`, `MRLList`, `SuppliersList`, `EventsList`, `TabProspects`,
`UserManagement`) keep the 400ms default — they never stack with the Suspense
fallback, because by the time they render the page around them is already visible.

```tsx
<LoadingState entity="Suppliers" icon={moduleIcons.suppliers} />
<LoadingState entity="Home" icon={moduleIcons.home} fill delayMs={PAGE_FETCH_DELAY_MS} />
<LoadingState message="Loading report…" icon={moduleIcons.reports} fullScreen />
```

**`components/moduleIcons.ts`** is the single source of truth for "which icon
represents this module" — one `Record<NavModule, IconDefinition>` for the 7 nav
modules (`home | tracker | suppliers | events | strategy | reports | visuals`), keyed
off the icon the sidebar actually renders (the sidebar is the user's visual
reference). It also exports **`navModules`**, the `{ path, module, label }[]` list of
those 7 destinations in sidebar order: `Sidebar` maps over it to render the nav, and
`App.tsx`'s `moduleForPath()` reads it to resolve the Suspense fallback's icon, so the
two can't disagree about which module a URL belongs to (it used to live as a private
`navItems` array inside `Sidebar.tsx`). Every `LoadingState` call site for a nav module
— including its detail sub-screens
(e.g. `TrackerSupplierDetail`, `BlacklistedSupplierDetail`, `MRLList` → `tracker`;
`SuppliersDetail` → `suppliers`) — pulls its icon from the same map, so the sidebar
icon and the loading-spinner icon can no longer drift apart the way `Tracker`
(`faTimeline` vs `faColumns`), `Reports` (`faFileLines` vs `faChartColumn`), `Visuals`
(`faChartBar` vs `faChartLine`) and `Events` (`faCalendar` vs `faCalendarDays`) once
did. `UserManagement` isn't a nav module and keeps its own `faUsers` icon by hand.

The optional `style` merges over the container, for callers that need the block
centred inside a card/table cell rather than filling the page (`UserManagement`,
`TrackerStage`, `MRLList`, `SuppliersList`, `EventsList`,
`TrackerBlacklisted`, `TrackerCompleted` — these render `LoadingState` next to other
already-rendered chrome, so they keep their own padding and never pass `fill`).

**`fill`** is for the other case: a screen whose *entire* content, while loading, is
`return <LoadingState .../>`. Without it the spinner sat at the top of `<main>` with a
flat `64px 0` padding, reading as "stuck near the header" rather than centred in the
grey content area. With `fill`, the container's height is
`calc(100vh - MAIN_PADDING_TOP - MAIN_PADDING_BOTTOM)px` — `MAIN_PADDING_TOP`/
`MAIN_PADDING_BOTTOM` from `components/layoutConstants.ts`, the exact numbers
`App.tsx`'s `<main>` pads itself with — so it fills precisely the visible content area
(excluding the fixed header and the sidebar's row, since `<main>` is already offset
past both) with no added vertical scroll, and centres its contents in it.

## Layout constants — one source of truth for the header/content geometry

`components/layoutConstants.ts` holds `HEADER_HEIGHT` (55, the fixed header's height),
`MAIN_PADDING_TOP/X/BOTTOM` (`<main>`'s own padding in `App.tsx`), and
`NOTIFICATION_PANEL_MAX_WIDTH` (the notification panel's max width, `GlobalHeader.tsx`).
Everything that positions itself relative to the header or needs the real content-area
size reads from here instead of a hand-copied number — `GlobalHeader.tsx` imports
`HEADER_HEIGHT` and **re-exports** it (so `Sidebar.tsx`, `App.tsx` and
`NotesSidePanel.tsx`, which already imported it from `GlobalHeader`, keep working
unchanged); `LoadingState`'s `fill` mode and `ToastContext`'s toast stack both import
straight from `layoutConstants.ts`. This split also lets `ToastContext` (mounted in
`main.tsx` **above** the router, see below) read `HEADER_HEIGHT` without importing the
whole `GlobalHeader` module just for a number.

**Toast stack** (`context/ToastContext.tsx`) is anchored `top: HEADER_HEIGHT + 16,
right: 24` — top-right, below the fixed header, flush against the right edge. It does
**not** reserve space for the notification panel (`NOTIFICATION_PANEL_MAX_WIDTH`,
still used by `GlobalHeader.tsx` for the panel's own width, is unrelated to this
container): an open panel can occasionally sit under a toast, which is accepted — a
toast is transient (auto-dismisses) and dismissible by hand, so it isn't worth
permanently pushing the whole stack toward the screen's centre just to dodge that.
The stack's `zIndex` (`10002`, above the panel's `99`) keeps a toast visible over the
panel on the rare occasion they do overlap. Newest-on-top: the `toasts` array is still
appended-to in creation order, but the render maps over `[...toasts].reverse()` so the
most recent one renders closest to the header — the opposite of the old bottom-right
anchor, where the newest toast was the one closest to the screen edge. The `toast-in`
slide-from-the-right keyframe in `index.css` didn't need to change — it never
referenced the vertical anchor.

**`EmptyState`** — a white card (radius 8, shared shadow) with a 48px grey icon badge,
a bold 15px title and a 13px `#808285` description, plus an optional primary-red
`action` button (`{ label, onClick }`) rendered only when provided.

```tsx
<EmptyState icon={faInbox} title="No notes in this period" description="No comments were written between these dates." />
<EmptyState icon={faSearchMinus} title="No suppliers found" description="Try different filters or search terms" action={{ label: 'Clear filters', onClick: clearFilters }} />
```

Screens that distinguish "no data at all" from "no matches for the current
filter/search" (e.g. `SuppliersList`) render `EmptyState` for both cases, but only the
filtered/searched empty result gets the `action` button — the zero-data case has no
"Clear filters" affordance to offer. `UserManagement` still keeps its own plain,
icon-less "No users yet." text for the zero-data case (out of scope for this pass).

**`KpiCard`** — the label (14px/500 `#808285`) and value (30px/700 `#000000`, optional
11px `#808285` sub) sit on the left; a 48px icon circle (icon colour at ~12% opacity,
20px icon) sits on the right, vertically centred against the whole card via a flex row
(`alignItems: 'center'`, `justifyContent: 'space-between'`) rather than pinned to the
label. A 4px left border in the same `color` prop (no separate prop) marks the card,
with the card's left padding reduced from 20px to 16px so content doesn't shift; the
card's own `borderRadius: 8` already clips the stripe's top/bottom-left corners, so no
extra markup is needed. KPI cards in the same row must use visually distinct `color`
values — a repeated colour defeats the stripe's purpose as a quick identifier. An
optional `hint` (string or string[]) renders an `InfoHint` right after the label, for
the KPI's full methodology — `KpiCard` wraps it in a `stopPropagation` span so clicking
or keyboard-activating the hint never fires the card's own `onClick` (e.g. a stage
navigation) underneath it.

```tsx
<KpiCard icon={faBuilding} color="#02B3E1" label="Total Suppliers" value={totalSuppliers} sub="registered in the system" hint="Every supplier with an onboarding date inside the Period filter above." />
```

**`CardHeader`** — shared title row for Home's info cards, also reused for the
8 section headers on Visuals (`Dashboard.tsx`): an icon (14px, `iconColor`) next
to the `<h2>` title with an 8px gap, and an optional trailing `action` link
(`{ label, onClick }`) for cards that need a "View all →" affordance. Only the header
is shared; each card's body markup stays inline since it differs per card. On
Visuals, every card's header is a `cardHeaderStyle` flex row: `CardHeader`, then a
`cardControlsStyle` group holding that card's `ChartTypeSelector` or inline legend (if
any) and its compact filter trigger. `CardHeader` supplies its own `marginBottom`; the
controls group sets the same one, so both margin boxes centre alike and the controls
line up with the title. The row wraps only as a fallback on a very narrow card. The
controls then drop below the title, still right-aligned. An optional `hint` (string or
string[]) renders an `InfoHint` right after the title text, inside the `<h2>`.

**`InfoHint`** ([src/components/InfoHint.tsx](src/components/InfoHint.tsx)) — a small
Font Awesome "i" (`actionIcons.info`) trigger that opens a popover with a chart/card's
full methodology, so the one-line subtitle under a title never has to carry it. Opens
on click **or** hover, and closes only on an outside click, Escape, or focus leaving the
component (never on mouse-leave, so moving the pointer from the icon down into the
popover doesn't dismiss it). Two interaction details worth knowing before touching it:

- **Click never toggles.** A real click first fires `mouseenter` (the pointer has to
  arrive before it can press), which already opens the popover — a toggling click
  handler would immediately close what hover just opened, reading as a flicker. `onClick`
  always calls `setOpen(true)`; the only ways to close are outside-click, Escape and blur.
- **Escape re-focuses the trigger** (so a keyboard user doesn't lose their place), and
  that `.focus()` call would normally re-open the popover via the component's own
  `onFocus` handler. A one-shot `suppressNextFocusOpen` ref, set right before the
  programmatic focus and cleared by the next `onFocus`, breaks that loop.

It is built on `src/tokens/` (`colors`, `typography`, `spacing`, `useHover`) rather than
`constants/designTokens.ts` — see "Design tokens" above. `KpiCard` and `CardHeader` both
take an optional `hint` prop that renders one inline; most call sites reach it that way
rather than importing `InfoHint` directly.

```tsx
<InfoHint text="Full methodology paragraph(s) — a string, or string[] for several paragraphs." label='About "Card Title"' />
```

```tsx
<CardHeader icon={faGaugeHigh} iconColor={BRAND_COLORS.accentRed} title="SLA Overview" action={{ label: 'View Tracker →', onClick: () => navigate('/tracker') }} />
```

**Two stacked cards, not one.** The 60%-wide slot in the middle row holds a
`flexDirection: column` wrapper with two independent white cards, each with its own
`CardHeader`, rather than one card with two sections: **SLA Overview** (the four
bars + legend, sized to its natural content height) above **Critical Suppliers**
(`faTriangleExclamation`, `BRAND_COLORS.accentRed` — the carousel below, `flex: 1` so
it absorbs whatever height the column has left). The row's default `align-items:
stretch` still makes this column's total height match "Recent Activity" (`flex: 1`,
40%) beside it, the same way the single card used to, so splitting it did not push
the KPI/bottom-row grids down or change their gap.

Below the SLA Overview card's four bars sits a compact legend (2x2 grid of
swatch + one-line blurb per bucket, reusing `slaColors`/`slaLabels`) explaining what
each bucket means — `slaLegendBlurbs` states the actual `globalSla` day thresholds
(within 75 / 75–89 / 90+ days since entering Parking Lot) and carries a comment
tying it back to `GLOBAL_THRESHOLDS` in `backend/src/domain/sla.ts`, the one place
those numbers are computed; a prior pass kept the legend qualitative on purpose to
avoid that duplication, but the concrete counts are what the user wants shown.

The Critical Suppliers card holds a circular, layered stack (`CriticalSupplierLayer`)
that pages through up to 10 "critical" suppliers: `buildHomeData` computes the list
once per page load — every active `globalSla === 'red'` tracker supplier sorted by
`daysSinceParkingLot` descending, then `'yellow'` ones filling any remaining slots
the same way, sliced to 10; green and null are never candidates. The active supplier
renders full-size and centred (`zIndex` highest), with the previous/next suppliers
peeking out uncropped on either side — `CRITICAL_STACK_SIDE_SCALE` (0.85) and
`CRITICAL_STACK_SIDE_OFFSET` (0.945 of the card's width) position them via
`transform: translate(-50%,-50%) translateX(±offset) scale(...)` on a
`position: relative` stack, lower `zIndex` so the center card's edge overlaps them;
every layer — center included — uses the plain opaque `BRAND_COLORS.cards`
background (the `tinted` prop on `CriticalSupplierLayer` exists for a future tinted
variant but no caller passes `tinted={true}` today) so the layering reads as one
opaque card genuinely in front of another, never as transparency. The left/right
chevrons step the index circularly (`% total`, never disabled — "next" past the last
supplier wraps to the first and vice versa); clicking a side card also jumps it to
center, while clicking the center card navigates to `/tracker/supplier/:id` (same
route `SupplierTrackerCard.tsx` uses).

**The side scale/offset pair is chosen so the center and side cards never overlap.**
Both `CRITICAL_STACK_SIDE_SCALE`/`_OFFSET` are dimensionless fractions of
`cardWidth`, so the center card's edge sits at `cardWidth * 0.5` from center and a
side card's inner edge sits at `cardWidth * (OFFSET - SCALE/2)`; the 0.85/0.945 pair
keeps that inner edge about 2% of `cardWidth` (a few px, scaling with card width)
further out than the center edge at every width the responsive sizing can produce,
not just the default. The previous 0.9/0.92 pair put the inner edge *inside* the
center edge (a negative gap), which is what made the center card's border visibly
cross the side card's border — especially noticeable with longer supplier names —
instead of the intended clean peek. The side cards' outer edge (`cardWidth * (OFFSET
+ SCALE/2)`) is unchanged from before, so the container-fit margin against the
`ResizeObserver`-driven width stays the same as previously tuned.

**Card width is measured, not fixed.** A `ResizeObserver` on the stack's `flex: 1`
container (`criticalStackRef`/`criticalStackWidth` in `HomeFullView`) feeds a card
width computed as `criticalStackWidth * CRITICAL_STACK_CARD_WIDTH_FRACTION` (~0.36,
tuned to reproduce the previous fixed 288px at the container size that width was
originally tuned against), clamped between `CRITICAL_STACK_MIN_CARD_WIDTH` (200) and
`CRITICAL_STACK_MAX_CARD_WIDTH` (320); `CRITICAL_STACK_CARD_WIDTH_DEFAULT` (288) is
used only for the one render before the observer's first measurement lands. A fixed
288px card with a fixed `translateX` offset used to overflow the SLA Overview card's
own boundary — becoming visible past the white background and clipped by the browser
viewport instead — whenever the container's real rendered width dropped below the
stack's fixed ~530px span, which ordinary browser zoom-out triggers, not just an
extreme viewport. The container also keeps `overflow: hidden` as a hard backstop for
whatever width the responsive sizing can't cover, but that clip is not the normal
layout mechanism — at typical widths the side cards still peek out fully unclipped.

**Stack height is flexed, not fixed.** The stack container sizes via `flex: 1`
(matching the card's own `flex: 1` one level up) so it grows to fill whatever
vertical space "Critical Suppliers" has left after its header —
`CRITICAL_STACK_HEIGHT` (92) is kept only as a `minHeight` safety net against the
column collapsing too short, not as the container's actual height. There is no
label or position-counter row above the stack any more: the earlier redundant
"Critical suppliers" text label (duplicating the card's own `CardHeader` title) and
the `N / total` counter beside it were both removed per a Figma mockup the enlarged
carousel is now built against, freeing that row's height for the stack. Because
individual `CriticalSupplierLayer` cards were never given a fixed height, a taller
container means longer supplier names or stage/commodity text that wraps to a third
line no longer gets its bottom border clipped by the container's `overflow: hidden`.
The cards themselves were also made intrinsically taller — larger `padding` (18px)
and more spacing between the icon/name/badge row and the two text lines (12px /
6px margins) — while `width`, `CRITICAL_STACK_SIDE_SCALE`, and
`CRITICAL_STACK_SIDE_OFFSET` are untouched, so the cards grew only vertically, not
horizontally, and the horizontal center/side overlap fix still holds unchanged. The
two arrow buttons grew from 24×24px to 34×34px (icon `fontSize` 11 → 15) to match.

**Navigating animates.** Each `CriticalSupplierLayer` transitions `transform` and
`box-shadow` (`0.2s ease-out`, this app's usual 0.12s-0.3s transition language — see
Sidebar/Dashboard/FilterPanel/GlobalHeader). The three layers are keyed by supplier
id (not by slot), so clicking next/previous re-parents the same DOM node from one
slot to another — e.g. the old center card becomes the new "prev" peek, the old
"next" peek becomes the new center — and the transform transition actually animates
the slide/scale instead of the content just popping to new values. `z-index` itself
can't be transitioned, but its instant swap underneath is imperceptible since the
transform motion carries the visible weight. Because only the 3 logically-adjacent
suppliers are ever mounted, a step is always a single-slot swap — including at the
circular wraparound (last → first, first → last), which is arithmetically just
another 1-step move, not a sweep across the underlying list. The one edge case is
exactly 2 critical suppliers, where the "prev" and "next" slots show the same
supplier mirrored on both sides; a `-prev`/`-next` key suffix (only applied when
`prevIndex === nextIndex`) avoids a duplicate-key collision there, at the cost of
that specific pair not sharing a DOM node across a click (an already-degenerate
2-item case with nothing meaningful to animate between).
Every layer is tinted by **stage** colour (`stageStyle`, the same map the Recent
Activity card uses below) via a full `border`, with its two secondary text lines in
`NEUTRAL_COLORS.textDark` — not SLA colour — the SLA severity shows instead as a
small `slaColors`/`slaLabels` badge. Zero candidates renders a plain "all on track"
message instead of an empty stack. No new fetch backs any of this — it is derived
entirely from the `tracker` array `HomeFullView` already loads.

**The "Overdue" badge pulses.** Whichever layer's `slaKey === 'red'` (the "Overdue"
badge specifically — "At risk"/yellow never animates) gets a `ssd-critical-badge-blink`
class, defined in a scoped `<style>` block rendered once inside the Critical
Suppliers card — the same local-`@keyframes` + `@media (prefers-reduced-motion:
reduce)` pattern `LoadingState.tsx`'s spinner ring already uses, not a new animation
library. It's a slow 1.8s `opacity` cycle (1 → 0.6 → 1), gentler and slower than that
component's 1.1s spin, since this sits passively on a dashboard rather than signalling
a transient wait; `prefers-reduced-motion: reduce` disables it entirely, same as the
spinner.

| Screen | `entity` |
|---|---|
| `Inicio` | `Home` |
| `Reports` | `Report` |
| `UserManagement` | `Users` |
| `Dashboard` (Visuals) | `Visuals` |
| `tracker/TrackerStepperView` · `TrackerStage` · `TrackerBlacklisted` · `TrackerCompleted` | `Suppliers` |
| `tracker/TrackerSupplierDetail` · `BlacklistedSupplierDetail` · `CompletedSupplierDetail` · `suppliers/SuppliersDetail` | `Supplier` |
| `suppliers/SuppliersList` | `Suppliers` |
| `events/EventsList` | `Events` · `events/EventDetail` → `Event` |
| `strategy/StrategyPage` | `Strategy` |
| `tracker/MRLList` | `MRL Requirements` · `MRLRequirementDetail` → `MRL Requirement` |

Screens whose **whole** body is derived from several parallel fetches (`Inicio`,
`Dashboard`, `StrategyPage`, `TrackerStepperView`) return the loading state instead of
rendering, rather than briefly painting a dashboard of zeros that then jumps to real
numbers. List screens keep their header/filters visible and swap only the table body,
so the loading state never displaces the controls. `ProtectedRoute` and `Login` keep
their own spinners on purpose — they are auth-status/button states, not data fetches.

## Notifications panel — the icon says what happened

`components/GlobalHeader.tsx` owns the bell and the panel behind it. A notification
carries **two** labels from the backend: `type` (severity — `info`/`warning`/`error`) and
`category` (the domain event). The panel styles rows off the **category**, because nearly
every event is `info` and severity alone drew the same icon for all of them.

### Tracker categories: `TRACKER_STAGE_CONFIG` is the source of truth

The three tracker families are **granular per stage** — `supplier_created_*`,
`supplier_updated_*` and `stage_advanced_*` each name the stage the fact belongs to — and
`categoryStyle` derives their `{icon, color}` **from `TRACKER_STAGE_CONFIG`
(`constants/stage-config.ts`) rather than declaring a palette of its own.** No stage colour
is typed twice anywhere in this file; `stageIconByName` only translates the config's
FontAwesome class names (`'fa-circle-pause'`) into the definitions the component renders,
the same map `TrackerStepperView` keeps for the board.

That is the whole point of the split. A single `stage_advanced` colour could only ever say
*"the tracker"*, which is what the reader already knows; naming the stage means a
notification **looks like the column it is about** — the correspondence is 1:1:

| `category` | stage entry it reads | icon | colour |
|---|---|---|---|
| `supplier_created_scouting` · `supplier_updated_scouting` · `stage_advanced_scouting` | Scouting Event | `faBinoculars` | `#02B3E1` |
| `supplier_created_parking` · `supplier_updated_parking` · `stage_advanced_parking` | Parking Lot | `faCirclePause` | `#D4A017` |
| `supplier_updated_preliminary` · `stage_advanced_preliminary` | Preliminary Evaluation | `faClipboardCheck` | `#E3650B` |
| `supplier_updated_supplier_eval` · `stage_advanced_supplier_eval` | Supplier Evaluation | `faFileContract` | `#C026D3` |
| `supplier_updated_intelex` · `stage_advanced_intelex` | Intelex Handoff | `faHandshake` | `#0084C0` |
| `stage_advanced_completed` | Completed | `faCircleCheck` | `#6ABF4B` |
| `blacklisted` | Blacklisted | `faBan` | `#000000` |

So a supplier registered by internal recommendation arrives yellow with a pause icon, one
registered from an event arrives light blue with binoculars, an edit made while the supplier
sits in Parking Lot is yellow too, and a move to Completed is green with a check — each of
them the exact colour of the place on the board it is talking about. Editing a stage's colour
in `stage-config.ts` repaints its notifications with it, automatically.

### The six non-tracker categories

These keep **one colour per module, one icon per event within it**, because they have no
stage to name:

| `category` | icon | colour | module |
|---|---|---|---|
| `event_created` | `faCalendarPlus` | `#04BF6E` | events |
| `event_updated` | `faCalendarCheck` | `#04BF6E` | events |
| `strategy_updated` | `faBullseye` | `#C026D3` | strategy (the sidebar's own icon) |
| `mrl_created` | `faFileCirclePlus` | `#E3650B` | MRL |
| `mrl_updated` | `faFilePen` | `#E3650B` | MRL |
| `mrl_deleted` | `faFileCircleMinus` | `#E3650B` | MRL |

`#04BF6E` is the green `EventDetail.tsx` already paints its own header and modals with, so a
new-event notification matches the screen it opens; it replaced `#02B3E1`, which is Scouting
Event's colour and now belongs to that stage alone. The three MRL values are **deliberately
not folded into the stage vocabulary**: MRL lives in the Strategy module and only *happens*
to share Preliminary Evaluation's orange.

`styleFor(n)` is the single mapping: category first, **severity as the fallback** when the
category is `null` or unknown — every notification stored before the column existed still
renders, just with the old generic icon. That fallback is also what catches a row whose
`category` predates the per-stage split and was never backfilled, so it must not be removed.
The colour drives both the 3px left bar and the tinted circular badge (`colour + 1F`); a
**read** row is muted to `#9CA3AF` but keeps its category icon, so it stays identifiable
after being read.

**You never see your own saves.** The backend fans each domain event out to every
operational user (SSD/PM/Buyer/SDE) *except* the
one who performed it, and sends **one** notification per save operation — a
supplier edit touching four fields is a single row naming all four (*"Itzel actualizó 4
campos de Aceros del Bajío: DUNS, País, Buyer, Website"*), never four rows. The panel needs
no filtering of its own for either rule; see [backend/README.md](../backend/README.md) →
*Notifications are generated by domain events*.

**Layout** (Nexteer UI kit): `25vw` wide clamped to `300–420`, `75vh` tall, anchored under
the fixed header on the right. `#DC0202` header strip (the fixed global header above it is
the darker `#AA0202`, so the two reds stay visually separated) with a white bold-15px title
and a white close ×; two 13px/600 half-width tabs below it — **Unread (n)** (unread,
regardless of age) first and active by default on open, then **All** (every notification,
read and unread, unfiltered by age) — active in `#DC0202` with a 2px underline, inactive
`#808285`. The list between the tabs and the bottom bar is `flex:1; overflowY:auto;
minHeight:0` — the `minHeight:0` is what makes it scroll instead of stretching the panel past
75vh. An empty list renders a centred message: **"You're all caught up."** on Unread,
**"No notifications here."** on All.

Opening the panel (closed → open) re-fetches the list, so the badge/rows can't go stale for
the length of a session; there is deliberately no interval polling on top of that. Clicking
an unread row (outside multi-select) marks it read — optimistically in local state, plus
`markNotificationRead(id)` to the server, errors swallowed the same way `markAllRead` does —
before closing the panel and navigating to its link.

**Deleting always asks first.** The bottom bar's **Delete** enters a multi-select mode
(checkbox per row, then **Delete (n)** / **Delete all** / **Cancel**); every one of those
paths — one, several or all — opens `ConfirmDialog` before anything is removed, and the
outside-click handler is suspended while the dialog is up so the panel can't close under the
question. The delete runs on the **server first** and only then updates the list; a failure
re-fetches instead of guessing what survived. **Mark all as read** (`#0084C0`) stays
optimistic — it is not destructive. Rows, tabs and bar buttons each own their hover state,
so a hovered row can never override the selected-row tint in multi-select mode.

## Search & filters — one shared bar, standardized per module

`components/SearchBar.tsx` is the **canonical** free-text search input (extracted from
`SuppliersList`): magnifier at left 12, 36px left padding, `#E0E0E0` border, radius 6,
13px, plus an **× clear** button that appears once there is text. Every list module now
uses it instead of a hand-rolled `<input>`. All filtering is **client-side over already
loaded data** (no extra requests); filter option lists (commodity, SLA…) are derived from
the loaded rows.

**`utils/search-filter.ts` is the matching rule**, as `SearchBar` is the input and
`useTableSort` is the ordering. The seven list screens had each written the same
shape by hand — lowercase the query, then OR a chain of `.includes()` — with small
divergences (some trimmed the query, some did not; some coalesced nulls, some would
have thrown on one). `filterBySearch(rows, query, row => [fields…])` normalises the
query once per render, treats null/undefined as empty, and searches numbers by their
string form. **Which fields are searched stays at the call site**, because that is the
part that legitimately differs per screen — see the table below.

**Empty state distinguishes "no data" from "no matches"** (`SuppliersList.tsx`,
`ListView`): when search and every filter dropdown are inactive and the list is still
empty, the system genuinely has zero suppliers, so it shows a plain **"No suppliers
yet."** with no icon and no "Clear filters" button (same text style as the other
list-module empty states, e.g. `UserManagement`'s "No users yet."). Only when a
filter/search *is* active and yields zero rows does it show the fuller "No suppliers
found — Try different filters or search terms" panel with the **Clear filters** button.
The parent computes `hasActiveFilters` (`activeFilterCount > 0 || !!search`) and passes
it down as a prop rather than `ListView` re-deriving it.

**`TrackerStage` accepts a commodity in the URL** — `/tracker/stage/{stage}?commodity={name}`
seeds `commodityFilter` via `useSearchParams()` in the `useState` lazy initializer, so a
link that arrives from elsewhere (today: a Reports matrix cell) lands on the stage already
filtered. It is a *seed*, not a controlled binding: the dropdown and the **Clear** button
keep full ownership of the filter afterwards and the URL is never rewritten.

| Module | Search fields | Filters |
|---|---|---|
| `pages/tracker/TrackerStage` | name, folio, commodity, buyer, country | commodity (seedable from `?commodity=`, see below), **SLA status** (green/yellow/red, from `supplier.sla`), days-in-stage |
| `pages/suppliers/SuppliersList` | name, folio, commodity, productType, buyer, country | stage, **commodity** (new), country, buyer |
| `pages/events/EventsList` | name, location, organizer, topCountry | status (dropdown, unchanged) |
| `pages/tracker/TrackerBlacklisted` | name, folio, commodity, buyer | commodity, buyer |
| `pages/tracker/TrackerCompleted` | name, folio, commodity, buyer | commodity, buyer |
| `pages/tracker/MRLList` | partNumber, partDescription, buyerName, commodity | **commodity** (via shared `CatalogSelect`, options derived from loaded rows) |
| `pages/UserManagement` | name, email, role | **Role** and **Supervisor** (both derived from the loaded users; sortable columns too) |

## Column sorting — one shared hook

**`hooks/useTableSort.ts`** is the single implementation of the three-state sort cycle
used on every sortable table in the app — no screen keeps a private copy of it any
more. `SuppliersList`, `UserManagement`, `StrategyPage` (both the main table and its
drilldown supplier list), `TrackerCompleted`, `TrackerBlacklisted` and `MRLList` all
call it; the Reports "Suppliers per stage" matrix and the Events list (see below) do
too.

`useTableSort(rows, getValue)` takes the already-filtered rows and a
`(row, field) => value` accessor, and returns `{ sortField, sortDir, handleSort,
sortedRows }`:

- **The cycle** is a single arrow icon per column, never two shown/hidden at once:
  unsorted (grey `faArrowUp`) → click → ascending (black `faArrowUp`) → click →
  descending (black `faArrowDown`) → click → back to unsorted. Clicking a different
  column resets the previous one and starts the new one at ascending. The `sortIcon(field,
  sortField, sortDir)` helper returns the `{ icon, color }` pair for a header cell in one
  call, so every table's header renders the arrow the same way.
- **Comparison is type-aware**: strings compare case-insensitively via
  `localeCompare`, numbers compare numerically, and `Date` values (or anything a
  column passes as a `Date`, e.g. `new Date(supplier.completedDate)`) compare
  chronologically — never as strings. `null`/`undefined`/`''` always sort last, in
  **both** directions (this fixed a pre-existing bug in `TrackerCompleted`,
  `TrackerBlacklisted` and `MRLList`'s hand-rolled sorts, where `MRLList`'s missing
  `targetPrice` sorted *first* on ascending).
- **`sortedRows` is `rows` itself** (not a copy) while `sortField`/`sortDir` are
  `null` — the very state produced by three clicks on the same column — so every
  table's **default, unsorted order is preserved exactly** (`SuppliersList`'s API
  order, `EventsList`'s status-then-date grouping, the Reports matrix's alphabetical
  commodity order, etc.).

**Reports matrix** (`SuppliersPerStageMatrix` in `pages/Reports.tsx`) sorts by
clicking the **Commodity** header (alphabetical) or any **stage column header**
(by that stage's current-period count, `cell.to`) or **Total**; the field type is a
plain `string` rather than a fixed union because the stage columns are the runtime
`MATRIX_STAGES` list, not a static set of keys.

**Events list** (`pages/events/EventsList.tsx`) has no table — it is a card list — so
sorting is exposed as a row of **Sort by** chips (Name / Date / Suppliers) above the
cards, using the same hook, the same single-arrow icon, and the same three-state
cycle; the chips sort on top of the existing status-then-date default order rather
than replacing it.

Non-sortable columns (badge-only, e.g. `MRLList`'s Safety Critical; action columns,
e.g. every table's trailing view/edit button) pass `field: null` and render with the
default cursor and no arrow, same as before this hook existed.

## Prospects tab — Excel import, interest, B2B scheduling

SSD receives, from the event organizer, a list of the companies expected to attend
a scouting event (filtered by GSM to Direct suppliers only) and uploads it into the
app per event. These companies are **prospects, not suppliers** — they never touch
`T_Supplier` until they fill the external form on event day. The **Prospects** tab on
`pages/events/EventDetail.tsx` (between General Information and Event Suppliers,
badge-counted from `ScoutingEvent.prospectsRegistered`) is the UI over the backend's
`T_Event_Prospect` endpoints (`services/eventProspectsService.ts`, thin `apiGet`/
`apiPost`/`apiPatch`/`apiDelete` wrappers — see
[backend/README.md §2.0b](../backend/README.md) for the DTO and business rules this
mirrors exactly, `interestedById` included).

- **`pages/events/TabProspects.tsx`** — fetches `GET .../prospects` when the tab is
  first opened (mounted only while `activeTab === 'prospects'`, so it never fires on
  page load), and reports the fresh `meta.total` back to `EventDetail` so the tab
  badge stays live without a reload. Rows are grouped by `importBatchId` (newest
  import first, alphabetical within a batch), each group headed by its source file
  name and import date. A summary strip shows total / interested / unmarked / B2B
  scheduled plus the advisory `meta.interestDeadline`, and — only as a `#DC0202`
  warning label, never a disabled control — whether `meta.deadlinePassed`.
  - **Mark / unmark** follow the optimistic-update-with-rollback pattern
    `EventDetail`'s own `changeStatus` already uses, with one deliberate exception:
    a 409 from `markInterest` (someone else marked it first) or a 403 from
    `unmarkInterest` does **not** roll back silently — it toasts and refetches, so
    the user sees who actually got there first instead of just watching their click
    revert. The unmark control checks `prospect.interestedById === currentUser.id`
    and is **hidden**, not disabled, for everyone else. Marking itself has no role
    gate beyond being logged in (`PROSPECT_INTEREST_ROLES` = SSD/PM/Buyer/SDE).
  - **Import Excel** (opens `ProspectImportModal` below) is gated on
    `usePermissions().canWrite`, i.e. **SSD only** — the backend's `write` route
    guard for `POST .../prospects/import` is `OPERATIONAL_WRITE_ROLES` (also
    SSD-only), so the button can't offer an action the API would 403.
  - **B2B scheduling** (inline `datetime-local` + location text, via `setProspectB2b`)
    and **Remove this import** (`deleteImportBatch`, behind a `ConfirmDialog` naming
    the file and row count) both render only for `role === 'SSD'`, matching the
    backend's `b2bOnly` guard on both routes; every other role sees the read-only
    value or `'—'`.
- **`pages/events/ProspectImportModal.tsx`** — three steps, and nothing is sent
  before the user confirms a preview: **Pick** (template download + file input) →
  **Preview** (mandatory — counts of importable/errored/duplicate rows, a scrollable
  table of the valid rows, a collapsed-by-default rejected-rows list with source row
  + reason, and a note that existing companies are updated in place with their
  interest/B2B decisions preserved; "Import N prospects" is disabled at 0 valid rows)
  → **Result** (created/updated/skipped, then closes and triggers `TabProspects` to
  refetch). A parse-level throw (bad header, >500 rows) is shown inline and keeps the
  user on the Pick step.

The template/parser utilities below are unchanged by this UI — the modal is a thin
caller of both, converted straight to the `POST .../prospects/import` body (`rows:
[{companyName, productType, website}]`, dropping the client-only `sourceRow`).

- **`utils/prospectTemplate.ts`** — `PROSPECT_COLUMNS` (`companyName` required,
  `productType`/`website` optional, each with its header text, `maxLength` and
  alias list) is the **single source of truth**, shared with the parser below so
  the two can never drift. `downloadProspectTemplate(eventName?)` is `async` —
  it `await import('xlsx')`s the library on first call, builds the workbook
  **in memory** with it, and triggers a browser download — the template is
  deliberately **not** a binary file committed to the repo, since a checked-in
  copy would silently go stale. Sheet 1 "Prospects" carries only the three
  headers (no example row, which would otherwise import as a real prospect);
  Sheet 2 "Instructions" carries a marker (`TEMPLATE_MARKER`), plain-text
  guidance and a field reference table.
- **`utils/parseProspectWorkbook.ts`** — a **tolerant** parser: the template above
  is a convenience, not a contract, so a file the organizer builds from scratch
  must still import. Split in two so the core logic is testable without a `File`:
  - `mapProspectRows(cells: unknown[][])` — **pure**, no `xlsx` import at all, not
    even a dynamic one. Scans the
    first 10 rows for the header (tolerates a title/logo row above the table),
    matches columns **by normalized header name** (uppercase, accent/punctuation-
    stripped, whitespace-collapsed) so reordered or renamed-but-aliased columns
    and unknown extra columns don't break the import, coerces every cell to a
    trimmed string (a numeric or date cell never becomes `"[object Object]"` or a
    raw serial number), skips fully blank rows silently, and reports per-row
    problems without throwing: an empty company name or an over-`maxLength` value
    goes to `errors`, an in-file repeat (case/whitespace-insensitive, first
    occurrence wins) goes to `duplicates`. Throws only for a structural problem —
    no header row found, or more than `MAX_PROSPECT_ROWS` (500) data rows.
  - `parseProspectWorkbook(file: File)` — thin wrapper that `await import('xlsx')`s
    the library, reads the file's **first sheet regardless of its name**, and
    hands the raw grid to `mapProspectRows`.
  - No test runner is configured in `frontend/` (no vitest/jest, no `test` script
    in `package.json`), so the spec'd `mapProspectRows` unit tests were not added —
    the pure/impure split above keeps them easy to add once a runner exists.

## Real dates on Home & Visuals

`utils/date-helpers.ts` → **`relativeLabel(dateStr)`** is the frontend twin of the
backend notification helper (own English wording: Today / Yesterday / N days ago / `DD
MMM`, and **`Recently`** when the date is missing/unparseable — it never invents one).
`pages/Inicio.tsx` uses it for the Recent Activity feed, driven by each
`RecentActivityItem`'s real `timestamp` (see the "Reports module" section below); the
header date is now `new Date()` (was hardcoded). `pages/Dashboard.tsx` filters every
figure by a real date range — see "Period filter on Visuals" below. `ManagedUser` gains
`supervisorName: string | null`.

## Charts on Visuals — Chart.js, registered piece by piece

`pages/Dashboard.tsx` is the **only** file in the app that draws charts, and it draws
them with **Chart.js 4** through **`react-chartjs-2`**. It previously used Recharts,
whose v3 core (`CategoricalChart`) loads whole regardless of how many chart families a
page actually renders — the `/visuals` chunk was **427 kB (123 kB gzip)** for four
families. The same six sections on Chart.js built to **205 kB (69 kB gzip)**; after the
period-filter rework dropped the Line/Area charts and the Legend plugin it is **174 kB
(60 kB gzip)**.

That saving only holds if the registration stays explicit. **Never import
`chart.js/auto`** — it registers every controller, scale and plugin and puts the whole
library back in the chunk. The file registers exactly what it draws:

```ts
ChartJS.register(CategoryScale, LinearScale, BarElement, ArcElement, Tooltip);
```

Every chart on the page is a bar (vertical or `indexAxis: 'y'`) or a doughnut, and
legends are HTML, so `PointElement` / `LineElement` / `Filler` / `Legend` are no longer
registered. Adding a chart family means adding *its* element/controller to that list,
nothing more.

Translation notes for anyone editing these charts:

- `<ResponsiveContainer width height>` has no equivalent — each chart sits in a plain
  `<div>` with an explicit height and runs with `responsive: true,
  maintainAspectRatio: false`. The category-list charts (Geographic Distribution,
  commodity-as-Bar, Conversion rate per event, the two Strategy cards) use a
  **grow-then-scroll** pattern: the canvas div gets `rows × rowPx + 32px`
  (`barListHeight`; 24 px per row, 32 for the two-series conversion rows, 28 for
  strategy) and sits inside `ScrollBox` (`max-height: 300px; overflow-y: auto`), so no
  category is ever dropped or auto-skipped (`autoSkip: false` on the category axis)
  and long lists scroll inside their card. The value is appended to each category
  tick (`Mexico · 12`, `Event name · 45%`, `Castings · 4/3 (2026)`) so every number
  is visible without hovering.
- **The two Strategy cards** — **"Strategy - High Potential Suppliers (Preliminary)"**
  and **"Strategy - Suppliers Investigate to L4"** — are each a full-width horizontal
  bar (`indexAxis: 'y'`) with **one progress bar per commodity that has a 2026 need**,
  sharing one `strategyProgressPlugin` and the same row shape/band/Pending-GSM
  conventions, but measuring a different count:
  - **Card 1** (`derivePotentialProgressData`, rows typed `ReportPotentialRow`) measures
    `total`: suppliers currently in **Preliminary Evaluation or Supplier Evaluation**
    for the commodity (`isHighPotentialSupplier`, `utils/strategy-helpers.ts`) —
    potential, before a supplier ever reaches Intelex.
  - **Card 2** (`deriveInvestigateProgressData`, rows typed `ReportInvestigateRow`)
    measures `achieved`: the `isAchievedSupplier` subset of suppliers in **Intelex
    Handoff or Completed** — Completed outright, or Intelex Handoff whose
    sequence-aware `intelex_currentLevel` has reached **L3** or later
    (`STRATEGY_ACHIEVED_LEVEL`, the single point to change if the KPI level moves).
    `currentLevel` stops at the first gap in the Real-date sequence, so an L3 Real
    date captured without the earlier levels' (e.g. imported Excel data) does not
    count. `inIntelex` — every supplier in Intelex Handoff or Completed
    (`isInIntelexPipeline`), whether or not it has reached L3 — is carried alongside as
    context: shown in the tooltip and appended to the on-canvas readout (`N in
    Intelex`), but it never drives the bar, band or Remaining.

  Each row is one of two kinds:
  - `target` (2026 need > 0): a grey 0–100% track (`BRAND_COLORS.background`) with the
    driving count's share (`total ÷ need` for Card 1, `achieved ÷ need` for Card 2)
    drawn over it (two datasets with `grouped: false`; dataset 0 is drawn last, so the
    fill sits on top). The fill is coloured by `needBand(need, count)`
    (`utils/strategy-helpers.ts`): **red** (`accentRed`) under 70% of the need,
    **amber** (`#D4A017`) at 70–99%, **green** (`#6ABF4B`) at 100% or more. The bar
    never passes 100%. The readout to its right says `66% · 1 left`, `100% · met` or
    `133% · +1 over` (`progressPercent`, floored while short, `utils/visualsReport.ts`),
    so a met need never shows a "0 left" — Card 2 appends `· N in Intelex`. "Left" is
    `remainingNeed(need, count)`. The x axis is fixed at 0–100% with gridlines only at
    the band edges (0 / 70 / 100).
  - `pending`: the `PENDING_GSM_COMMODITY` bucket (`'TBD -- Pending GSM'`), i.e.
    suppliers still awaiting a commodity from GSM, restricted to that card's own
    stages (Preliminary/Supplier Evaluation for Card 1, Intelex Handoff/Completed for
    Card 2) — the same filter every other row applies. It is not in `COMMODITIES`, so
    without this row those suppliers would be invisible here. It is drawn as a dashed
    box with a "Pending categorization" note and an italic tick. It shows a plain
    count, never a need, and is pinned **first** as a callout (those suppliers could
    belong to any commodity below). It is omitted when its count is 0.

  Commodities without a 2026 need are not listed at all. Tick format:
  `Castings · 4/3 (2026) · need 5 (2027)` (driving count/need for 2026, plus the 2027
  need only when it is defined), or `TBD -- Pending GSM · 326 suppliers`. Order:
  Pending GSM, then commodities by gap (need − count) descending. The readouts and the
  dashed box are drawn on the canvas by the shared `strategyProgressPlugin`, so the PDF
  image carries them. It is a module-level plugin that reads its rows **and a
  `readout(row)` callback** from `options.plugins.strategyProgress` — the callback is
  how one plugin instance serves both cards' differently-shaped rows — because
  react-chartjs-2 only applies the `plugins` prop when a chart is constructed. Each
  card's header carries an HTML legend of the three bands plus the dashed Pending GSM
  chip. Neither card has a card filter, and both **ignore the Period** (see "Period
  filter on Visuals"). The one-line subtitle under the legend names what's counted vs.
  the 2026 need (`REPORT_SECTIONS.strategyPotential.subtitle` /
  `.strategyInvestigate.subtitle`); the card's measure, the bands, the Pending GSM row
  and the snapshot scope are the full methodology in that header's `InfoHint`
  (`REPORT_SECTIONS.<key>.note`, plus the snapshot-scope sentence appended inline) — see
  "Report export on Visuals" below for why that text is the same string the PDF/Excel
  notes print.
  **Clicking a `target` row's bar** (`onClick`/`onHover` in the chart's `options`,
  resolved from the clicked element's index into that card's own progress-data array,
  the same index Chart.js's `index`-mode hover already tracks, via the shared
  `openStrategyDrilldown(rows, elements)` / `hoverStrategyDrilldown(rows, event,
  elements)`) navigates to `/strategy?commodity=<name>`, opening that commodity's
  drilldown on Strategy directly — the same `navigate(...?commodity=...)` pattern
  "Summary by Buyer" uses for its own rows, applied to a canvas instead of HTML rows
  via Chart.js's own click/hover events (there's no DOM element per bar to attach a
  handler to). `onHover` sets the canvas's CSS cursor to a pointer only over a `target`
  row, so the affordance is discoverable without a visible button. The Pending-GSM row
  (and any future row that isn't `kind === 'target'`) is a no-op — it isn't a
  commodity, so there's no drilldown to send it to.
- A horizontal bar chart is `indexAxis: 'y'`, not a `layout` prop.
- **Per-datum colours** (stage colours, commodity colours) are a `backgroundColor`
  **array** on the dataset — `data.map(d => d.color)` — not one element per slice.
  The derivations still compute those colours (commodity colours once, in
  `buildPeriodData()`); the render only maps them.
  Commodity colours come from `categoricalPalette(n)`, which generates exactly `n`
  distinct colours (golden-angle hue steps, three lightness bands, skipping the banned
  indigo band) instead of cycling a fixed 7-colour list.
- Grid lines are dashed via **`scales.<axis>.border.dash`**, not `grid` — in Chart.js v4
  `grid` carries only their colour. `GRID_LINE` / `GRID_HIDDEN` / `GRID_DASH` at the top
  of the file are the shared pieces.
- The donut's centre total is an **absolutely-positioned HTML overlay**, because the
  chart is a canvas and can't hold text nodes the way an SVG could. It is
  `pointerEvents: none` so the slice tooltips still work.
- Tooltips come from the registered `Tooltip` plugin with default styling. The
  conversion tooltip's title is the full event name (ticks truncate it) and its footer
  shows `Conversion: N% (included/evaluated)`. That chart's two-series legend is HTML in
  the card header, so it stays visible while the bar list scrolls.
- A chart whose dataset is empty for the selected period renders `ChartEmpty` ("No data
  for this period", or "No data matches these filters" when the card has filters of its
  own set) at the chart's height instead of an empty canvas.

**Rendering bugs surfaced in manual verification after the migration, all fixed
in place:**

- **If a Line chart is ever re-added**, don't set `cubicInterpolationMode: 'monotone'`:
  it rounds each peak into a curve that can *read* as exceeding the real value, and
  `tension: 0` next to it is a silent no-op (Chart.js only consults `tension` on the
  other spline branch). Plain straight segments (the v4 default) can't overshoot. The
  same goes for a hardcoded axis `max`: let Chart.js size the ceiling from the data and
  keep `min: 0` on count axes.
- **A chart draws blurry and can spill past its card after a browser zoom**
  (Ctrl +/-). The root cause is *not* the resize trigger — **`chart.resize()` alone
  cannot fix it**, which is worth knowing before touching this code.
  `Chart#_resize` computes its ratio as
  `options.devicePixelRatio || platform.getDevicePixelRatio()`. `devicePixelRatio`
  defaults to a **scriptable** returning the live ratio, but Chart.js resolves
  scriptables once and **caches** the result — so `options.devicePixelRatio` is frozen
  at whatever the ratio was when the chart was *constructed*. Being a truthy number it
  then shadows the live platform getter permanently: `retinaScale()` is handed the
  stale ratio, sees the canvas already matches it, returns `false`, and `_resize`
  bails before re-rendering. The canvas keeps the previous zoom's pixel size.

  So the fix refreshes that cached option *before* resizing — `chart.options
  .devicePixelRatio = window.devicePixelRatio`, then `chart.resize()` (both in
  `syncChartsToDpr`). Assigning a concrete number also makes this the single source of
  truth for DPR: the stale-cache path that caused the bug can no longer be consulted.
  The Dashboard keeps one `ChartLike` ref per chart *position* (`chartRefs`, seven
  slots named by `CHART_SLOTS`: stage / commodity / country / events / conversion /
  strategy-potential progress / strategy-investigate progress — a toggle group's
  alternates, e.g. the commodity Donut vs Bar, never mount at once, so they share a
  slot).

  **The assignment is durable.** Chart.js's options proxy writes *through* to
  `config.options` (the resolver's `set` trap targets `scopes[0]`), and `Chart#update()`
  rebuilds its resolver from those same scopes — so a later data or options update
  cannot restore the scriptable default. This matters because `react-chartjs-2` calls
  `chart.update()` on **every** re-render here (the `options` object literals are rebuilt
  each render, so their identity always changes). Verified against the shipped
  chart.js 4.5.1 by driving `_createResolver`/`_attachContext` directly: an assigned
  `1.25` still reads back as `1.25` after a resolver rebuild whose scriptable would have
  returned `1`.

  **Two triggers, one for each half of the problem — a *changed* ratio and a *wrong
  initial* one.**

  - *Changed.* `matchMedia('(resolution: Ndppx)')`, re-armed after each change, because
    it reports exactly when the ratio leaves N — and, unlike `resize`, it fires
    *because* the ratio already changed, so the new value is guaranteed readable when it
    runs. A `window.resize` listener is kept next to it since a real zoom also relayouts
    the viewport and not every browser fires both. That is **not** a double resize:
    `syncDevicePixelRatio` returns early unless the ratio actually changed (the same
    guard Chart.js uses internally), so whichever trigger arrives second does no work.
  - *Wrong initial.* Change detection alone left a hole big enough to make the charts
    look blurry at **every** zoom level, not just after changing one: the effect above
    runs a single time, on mount, when `chartRefs.current` is still **empty** — the whole
    chart tree sits behind the page's `loading` gate — so nothing ever asserted the ratio
    a chart was actually *born* with. A chart that resolved a stale ratio at construction
    (page opened with the zoom already at 110%, canvas measured before layout settled)
    stayed blurry forever, because there was no change left to detect, only a wrong
    initial state. The missing assertion now lives in the **`chartRef(idx)` callback**:
    `react-chartjs-2` invokes the forwarded ref from inside its own `renderChart`,
    immediately after `new Chart(…)` returns, so it fires on every path that constructs
    an instance (first mount, a type toggle rebuilding a slot, a chart returning from its
    empty state after a period change) and
    on no other render — it is a manual call, not a React-managed DOM ref, so a fresh
    closure per render causes no spurious re-attachment.

  The two paths share **`appliedDpr`** (a ref), which records the ratio the charts are
  currently pinned to. Don't replace it with a local captured inside the effect: a mount
  that happened at a different ratio would leave the guard's baseline behind, and zooming
  *back* to that stale baseline would then be dismissed as "no change". For the same
  reason the ref callback re-pins **all** slots, not just the one that mounted.

  Verified by driving a real Chromium through `deviceScaleFactor` 1→2→1→3→1 with the
  shipped handler: plain `resize()` leaves `canvas.width` at the old value every time,
  the option-refresh variant tracks the ratio on all three chart families, and three
  extra handler calls at an unchanged ratio perform zero additional resizes. Note that
  CDP's `deviceScaleFactor` override is *not* a faithful zoom simulation (it changes
  the value without reliably updating it before the events fire), so the trigger
  itself still wants a human on Ctrl +/-.

- **Cards spilling past the right edge of the screen** ("Distribution by Commodity",
  "Geographic Distribution", "Conversion rate per event"), while the rest of the page
  compressed normally. A flex item — and a `1fr` grid track, which is `minmax(auto, 1fr)`
  — defaults to **`min-width: auto`**: it refuses to shrink below its content's
  min-content width. A Chart.js canvas contributes its *current* pixel width to that
  figure (Chart.js writes an explicit `style.width` in px in `retinaScale`), so a card
  holding one can never give width back once it has grown, and neither can a legend
  column whose min-content width is its longest commodity name.

  **Every card and every inner column in `Dashboard.tsx` therefore carries
  `minWidth: 0`** (it is part of the shared `cardStyle`) — not only the three that were
  reported, since the pattern repeats across every section. Removing the floor lets the card follow its flex basis, and
  Chart.js's own `ResizeObserver` shrinks the canvas immediately after. Note that
  `minWidth: 0` is also what *activates* the existing ellipsis on the commodity legend
  (`whiteSpace: nowrap; overflow: hidden; textOverflow: ellipsis` on the name span): that
  truncation was already written, but could never take effect while the column's parent
  was pinned to its content width (the legend is now a 2-column grid whose tracks are
  `minmax(0, 1fr)` for the same reason). **Adding a new card here means spreading
  `cardStyle` into it.** The KPI row is the one exception that doesn't need it — its
  cards hold short text, no canvas.

## Report export on Visuals

`pages/Dashboard.tsx` has two kinds of export control, both the same `ExportMenu`
component with an **Excel (.xlsx)** / **PDF (.pdf)** menu:

- The header **"Export report"** button downloads the full report. It is disabled, with
  a "No data to export for this period" tooltip on its wrapper, when every dataset is
  empty for the selected period or the custom range is invalid.
- **Every card** (all eight, both Strategy cards included) has a small icon-only
  download trigger (`ExportMenu compact`, rendered by `cardExport(section)`) next to
  its filter trigger. It downloads just that card's current data. The top of its menu
  shows the card's filter sentence, so the user sees what the file will state before
  picking a format. It is disabled when that card has no data (e.g. its filters leave
  nothing).

Only one export runs at a time. The one being built shows a spinner, and every other
trigger ignores clicks until it finishes (`exporting` holds `{ target, format }`). A
menu closes on a pick, an outside click or Escape.

Every format is built from **one `VisualsReport` object** (`utils/visualsReport.ts`),
assembled by `buildReport()` from the arrays the render already derived (KPIs, stage,
commodity, geography, the two strategy cards, events, conversion, buyer groups,
supplier list, and the undated-records note). A single-card download uses that same
object and picks one `ReportSectionKey` out of it, so it can never disagree with the
full report. Neither
writer recomputes a figure, so every file matches the screen. That includes each
card's own filters (see "Per-card filters"): a filtered card exports its filtered
data. Total Suppliers, In Process and the Suppliers sheet are Period-only, as on
screen; `kpis.stageSnapshot` — the seven per-stage counts — is a current snapshot and
ignores the Period, also as on screen (see "KPI row on Visuals"). The commodity and
country "% of total" columns use each section's own total, which equals Total Suppliers
unless that card is filtered.

**Every export states its filters.** Each card's `derive*` function returns
`{ rows, scope }`. `scope` is a `SectionScope`: the card's active filters as data
(`{ label, value }[]`, in Stage · Commodity · Buyer order) plus the sentence built by
`describeScope`:

> Period: This year (1 Jan 2026 – 25 Sep 2026) · Stage: Parking Lot · Buyer: Itzel Campos

With no card filters it reads `Period: … · No filters applied`. The report carries all of
them in `report.scopes`, and both writers print the sentence at the head of each section.
A report whose cards carry different filters is therefore unambiguous sheet by sheet and
page by page. **Every card's scope carries a `note`** — its full methodology — and every
`derive*` function passes it as `cardSection(p, f, rows, REPORT_SECTIONS.<key>.note)`
(the two Strategy cards build their `scope` by hand instead of via `cardSection`, since
their summary sentence has no Period, but they read the same `REPORT_SECTIONS.<key>.note`
constant). Geographic Distribution's note is still the short
"Preliminary Evaluation onward" caveat it always was — naming the stage restriction
described in "Geographic Distribution's stage restriction" below — its one-line subtitle
now carries the fuller "what/compared" framing instead. The report-level Period and
generation date stay on the Summary sheet / cover page as before.

`utils/visualsReport.ts` has no library imports (it does import the plain
`PENDING_GSM_COMMODITY` string constant from `constants/catalogs.ts`). It holds the
shared types, `describeScope`, `REPORT_SECTIONS` (per section: card title, which is also
the PDF heading; Excel sheet name; filename slug; **`subtitle`**, the one-line "what's
counted vs. what it's compared against" shown under the title on screen; **`note`**, the
full methodology — shown in that card's `InfoHint` popover *and* passed as its
`SectionScope.note`, so the on-screen text and the exported one are the same string and
can't drift apart), the filenames, the "Generated" stamp and
`downloadBlob`. The card headers read their titles from `REPORT_SECTIONS` too, so a
title can't drift between the screen and the files.

- **Filenames**: full report `ssd-visuals-report-<period-slug>-<YYYY-MM-DD>.xlsx|pdf`.
  Single card `ssd-visuals-<section-slug>-<period-slug>-<filters-slug>-<YYYY-MM-DD>.xlsx|pdf`,
  e.g. `ssd-visuals-geographic-distribution-this-year-stage-parking-lot-buyer-itzel-campos-2026-09-28.pdf`.
  The period slug is the period label (`this-year`, `last-30-days`, `previous-year`, …);
  a custom range uses its own dates (`custom-2026-01-01-to-2026-03-31`). The filters slug
  is each `label value` pair, lowercased and with accents dropped. It is `no-filters`
  when the card has none, and it is capped at 80 characters, cut at a word boundary.
- **Toasts** go through the shared `ToastContext`: `success('Report downloaded' |
  'Chart downloaded', filename)`, or `systemError(...)` if generation fails. A PDF's
  chart capture runs inside the same try, so a capture failure also reaches the toast.

**Excel** — `utils/visualsReportExcel.ts`, using **`exceljs`**. SheetJS community
(`xlsx`, used for the prospect import) cannot style cells.

- *Summary* sheet: title, generated stamp, period label, From/To (real dates), the
  undated-records note when shown on screen, the two period KPIs (Total Suppliers, In
  Process) and the seven current per-stage counts (see "KPI row on Visuals" below).
- One sheet per dataset: *Suppliers by Stage*, *Distribution by Commodity* and
  *Geographic Distribution* (both with % of total),
  *Strategy High Potential* (Commodity, Need 2026, Need 2027, High potential
  suppliers, % of 2026 need, Remaining 2026, Status — "High potential suppliers" is
  `isHighPotentialSupplier`: Preliminary Evaluation + Supplier Evaluation, and it
  drives the bar/%/Remaining),
  *Strategy Investigate L4* (Commodity, Need 2026, Need 2027, In Intelex, Achieved L3,
  % of 2026 need, Remaining, Status — "Achieved L3" is `isAchievedSupplier`
  (Completed, or Intelex Handoff whose sequence-aware level has reached L3) and
  drives the bar/%/Remaining;
  "In Intelex" is the wider `isInIntelexPipeline` count, context only. Cells that
  don't apply on either sheet, such as Remaining once a need is met, are blank),
  *Events by Status*,
  *Conversion per Event* (Evaluated, Included, Conversion %), *Buyer by Stage* (Stage,
  Buyer, Suppliers), and *Suppliers* (Folio, Name, Stage, Commodity, Country, Buyer,
  Onboarding date). The Suppliers sheet is the in-period list behind "Total
  Suppliers", so its row count always equals the KPI.
- Each data sheet opens with its **filter sentence** in row 1 (plus either Strategy
  card's own scope note, or Geographic Distribution's — see "Geographic Distribution's
  stage restriction"), then a blank row, then the table. The text is unwrapped and
  unmerged, so it overflows across the empty cells to its right. The sheet writers
  (`SHEET_WRITERS`, one per section) are shared with the **single-card workbook**. That
  workbook has one sheet, with the card title, the filter sentence, `Generated: …` and
  a blank row above the same table.
- Header rows use a brand red fill (`#AA0202`) with white bold text. The sheet is frozen
  down to the header row, so the filter sentence stays visible while scrolling. The
  autofilter starts at the header and stops **above** the totals row, so sorting never
  moves it. Column widths follow the content (clamped), and cells use the Inter font.
- Percentages are real numbers with a `0%` format (they display with the same
  rounding as the screen). Dates are real Excel dates, written at UTC midnight so no
  timezone can move them to the neighbouring day.
- Totals rows are `SUM` formulas that carry their computed result. The conversion
  total is overall included ÷ evaluated, not the average of the per-event rates.

**PDF** — `utils/visualsReportPdf.ts`, using **`jspdf` + `jspdf-autotable`**. The page
is A4 landscape in points. The brand header band (with period), the footer
(generated stamp, "Page X of Y") and the page numbers are drawn in a last pass, once
the page count is known.

- Page 1 has the two period KPI cards, a small table of the seven current per-stage
  counts (see "KPI row on Visuals"), and Suppliers by Stage (chart next to its table). Each
  later section starts on a new page: Commodity, Geography, **Strategy - High
  Potential Suppliers (Preliminary)**, then **Strategy - Suppliers Investigate to
  L4** (each: colour-band legend, chart, then a table with the same columns as its
  Excel sheet and a band swatch per row, via the shared `drawPotential` /
  `drawInvestigate`), Events by Status plus Conversion, then
  **Summary by Buyer** as one table per stage (with a coloured stage heading and totals).
- Every section heading is followed by its **filter sentence** (`PdfWriter.scope`,
  wrapped to the page width). The section drawers (`SECTION_DRAWERS`) never start a
  page themselves: `exportVisualsPdf` decides the page breaks for the full report.
  `exportVisualsSectionPdf` draws one section alone for a card download, under the same
  header band and footer. There the sentence sits in a tinted panel with a red accent
  bar, in larger bold type (`prominentScope`), because it is the point of the file.
  An empty section reads "No data matches these filters" when the card has filters,
  as on screen.
- **Charts are the live Chart.js instances**, taken from the existing `chartRefs`
  slots by `captureChart()` in `Dashboard.tsx` (via `captureSection`; a card download
  captures only its own slot, and Summary by Buyer, a table on screen, gets none).
  Each chart is stopped mid-animation,
  pinned to `EXPORT_DPR` (3), re-rendered with `update('none')`, and copied onto an
  opaque white canvas, so it keeps its exact on-screen colours at print resolution.
  Afterwards `syncChartsToDpr` re-pins every chart to the live ratio (see the zoom
  fix above). A slot that isn't mounted (empty dataset, or Geography in *Table*
  mode) gets no image; its table is still exported. The commodity donut's centre
  total and the HTML legends aren't on the canvas, so the PDF redraws them (centre
  label, colour chips in the tables, conversion legend).
- **Nothing is clipped.** Every chart is followed by its full data table, which
  paginates with the header repeated. A bar list taller than the page (countries,
  commodities as bars, conversion) is split across pages at the midpoints between
  categories (`ChartSnapshot.cuts`, from the y scale), never through a bar.
- **Font**: Inter is only loaded from Google Fonts (there's no local TTF to embed), so
  the PDF uses jsPDF's built-in Helvetica. That font encodes WinAnsi only (Latin-1
  plus a few symbols). `pdfSafe()` reduces any other character to its base letter
  (`Česko` → `Cesko`) or `?`, so text never comes out garbled. The chart images are
  unaffected, because the canvas draws the real text.

Bundle impact, measured with `npm run build`: the main `index` chunk is unchanged
(337 kB). `Dashboard` grew from 176 kB to 194 kB (60.5 → 66.8 kB gzip) with the two
writers. The per-card downloads and filter sentences took it from 198.7 kB to
205.7 kB (68.2 → 70.2 kB gzip) and added no dependency or eager library code; `index`
stayed at 338.4 kB. The libraries are lazy chunks: `exceljs.min` 939 kB (271 kB gzip),
`jspdf.es.min` 416 kB (137 kB gzip) and `jspdf.plugin.autotable` 31 kB (10 kB gzip).
Vite also emits jsPDF's optional `html2canvas`, `purify` and `index.es` (canvg)
chunks. Those only back `doc.html()` / SVG, which this export never calls, so they
are never fetched. The `exceljs` chunk trips Vite's 500 kB size warning, which is
expected for a lazy chunk.

## Period filter on Visuals

`pages/Dashboard.tsx` has **one** page-wide filter, **Period** (each card also has
its own filters layered on top — see "Per-card filters" below). The former
page-level Commodity and Stage dropdowns only re-triggered a fade-in and never
filtered anything, so they were removed. Options: **This year** (default: 1 Jan of the current year → today), Last 30
days, Last 3 months, Last 6 months, Previous year, and **Custom range** (from/to date
inputs, seeded with the range that was on screen). The active range is shown next to
the control, e.g. `1 Jan 2026 – 25 Sep 2026`.

Data flow:

1. The four period-scoped fetches (`getTrackerSuppliers`, `getBlacklistedSuppliers`,
   `getCompletedSuppliers`, `getScoutingEvents`) run once and are stored raw in
   `source`. A fifth, `getStrategyEntries`, runs alongside them but is kept in its
   own `strategyEntries` state rather than `source`: it backs the two Strategy cards
   below, and its 2026 needs are never period-filtered.
2. On **every render**, `resolvePeriod(period, customFrom, customTo, new Date())` turns
   the selection into an inclusive `{ from, to }` pair of `'YYYY-MM-DD'` keys — so "This
   year" rolls over on 1 Jan without a reload. "Last 30 days" starts 30 days back; "Last
   N months" starts on the same calendar day N months back (clamped to month end). An
   incomplete or inverted custom range resolves to `null`, shows a red hint, and yields
   empty data rather than the previous period's numbers.
3. `buildPeriodData(source, range)` filters **first** — suppliers (tracker,
   blacklisted and completed alike) by `onboardingDate`, events by `dateStart`. The
   Total Suppliers / In Process KPIs, the undated note and the report's Suppliers
   list read this in-period data directly. The seven per-stage KPI cards below them
   do not: `buildStageSnapshot(source)` reads the raw, unfiltered `source` instead —
   see "KPI row on Visuals" below.
4. Each card then has its own `derive*` function (`deriveStageData`,
   `deriveCommodityData`, `deriveCountryData`, `deriveEventStatusData`,
   `deriveConversionData`, `deriveBuyerStageGroups`) that takes the in-period data
   **plus that card's own filter state** and narrows it further. It returns
   `{ rows, scope }`: the render uses `rows`, and the exports print `scope` (see "Report
   export on Visuals"). `buildPeriodData` carries the period's label and range only
   so each card can describe itself. Nothing is cached per period or per filter.
   **`deriveCountryData` additionally narrows to a fixed base set before applying
   the card's filters** — see "Geographic Distribution's stage restriction" below.
5. `derivePotentialProgressData(source, strategyEntries)` and
   `deriveInvestigateProgressData(source, strategyEntries)` are the one exception:
   both **ignore the Period entirely**. They read the raw `source.tracker` +
   `source.completed` lists (every current supplier, at any onboarding date) — the
   same lists StrategyPage counts — rather than `buildPeriodData`'s in-period set:
   each card's own count is a current stock (every Preliminary/Supplier Evaluation
   supplier right now, or every achieved-L3 supplier right now), and narrowing it by
   onboarding date would make Visuals and Strategy disagree the way the single
   pre-split card once did. Their export scope sentence therefore reads "All current
   suppliers (not narrowed by the Period filter)" instead of naming the Period. Every
   figure comes from `utils/strategy-helpers.ts` (`strategyNeed2026`,
   `strategyNeed2027`, `remainingNeed(need, count)`, `needBand(need, count)`,
   `isHighPotentialSupplier`, `isInIntelexPipeline`, and `isAchievedSupplier` — the
   last of these is also what `pages/strategy/StrategyPage.tsx`'s own Achieved column
   uses, so that one figure agrees everywhere). **Neither
   card's Remaining equals StrategyPage's Remaining column** any more — Strategy's own
   Remaining is still measured against the *whole* pipeline at any stage (`total`),
   while Card 1 only counts two stages and Card 2 only counts the achieved subset;
   only the underlying `isAchievedSupplier`/`needBand`/`remainingNeed` *rules* are
   shared, not the count they're applied to. Both cards render a remaining of 0 (need
   met or exceeded, or no need at all) as **blank**, same as `RemainingBadge` on
   Strategy: the chart's readout and the exports' Remaining column omit it rather than
   showing "0". Each card's own caption states what its bar measures and that
   Remaining = 2026 need − that count.
6. Clicking a `target` row's bar deep-links the two pages together:
   `/strategy?commodity=<name>` (see the chart's own bullet above). `StrategyPage`
   reads `?commodity=` once on mount — the same seeding pattern `TrackerStage` uses
   for `?commodity=`/`?buyer=`/… — and, when it names a real `COMMODITIES` value,
   opens straight into that commodity's drilldown instead of the full table. An
   unknown or stale value (typed by hand, or a stale bookmark) is checked against
   `COMMODITIES` and just falls back to the table rather than crashing. Leaving the
   drilldown (`DrilldownView`'s Back) also drops `?commodity=` from the URL via
   `setSearchParams(..., { replace: true })`, so the browser's own Back button can't
   bounce between the drilldown and the table.

### KPI row on Visuals

Two rows sit above the charts. The top row is the Period-scoped pair: **Total
Suppliers** (every supplier onboarded in the period, any status — sub "all statuses ·
onboarded in period") and **In Process** (`periodData.activeTracker.length`: ACTIVE
suppliers, Scouting Event through Intelex Handoff, excluding Completed and
Blacklisted — sub "active, excludes Completed and Blacklisted"). `activeTracker` is
already the right set without extra filtering, because `source.tracker`
(`getTrackerSuppliers`) only ever holds suppliers in those five working stages;
Completed and Blacklisted suppliers live in their own `source.completed` /
`source.blacklisted` arrays and never reach it. Both cards also carry a `hint` (their
full methodology, an `InfoHint` popover next to the label — see "Design tokens" above).

The second row has one `KpiCard` per `TRACKER_STAGE_CONFIG` entry (Scouting Event,
Parking Lot, Preliminary Evaluation, Supplier Evaluation, Intelex Handoff, Completed,
Blacklisted), labelled "Current suppliers by stage (not affected by the period
filter)" — that caption carries its own `InfoHint` (click behaviour, snapshot scope)
rather than one on each of the seven small cards. `buildStageSnapshot(source)` (`pages/Dashboard.tsx`) counts each stage
straight off the raw, unfiltered fetch — a current snapshot, the same convention the
two Strategy cards use (see point 5 above) — so changing the Period never changes this
row, and the seven counts always add up to every current supplier
(`source.tracker.length + source.blacklisted.length + source.completed.length`). Each
card reuses that stage's `color`/`icon` from `TRACKER_STAGE_CONFIG` (`STAGE_ICON_BY_NAME`
maps its FontAwesome class to the icon definition, the same pattern `pages/Inicio.tsx`'s
`stageStyle` uses) and navigates on click (`stageRoute`): the five working stages to
`/tracker/stage/:stageName` (`encodeURIComponent`-escaped), Completed to
`/tracker/completed`, Blacklisted to `/tracker/blacklisted`. The grid
(`repeat(auto-fit, minmax(180px, 1fr))`) wraps the seven cards without a horizontal
scroll at any width. The export's `kpis.stageSnapshot` carries the same seven numbers
onto the Summary sheet and the PDF cover (see "Report export on Visuals").

### Per-card filters

Every chart/table card has its own filter trigger in its header row: a `FilterPanel`
in its `compact` (icon-only, `ChartTypeSelector`-height) form, holding
`FilterField`-wrapped `CatalogSelect`s via the local `CardFilterPanel` wrapper. The
badge counts that card's active filters and **Clear all** resets only that card. Each
card's value is separate React state (`CardFilters`, only the keys the card offers),
so filtering one card never changes another card's numbers. Card filters always apply
on top of the Period range, never instead of it. Next to the filter trigger, each card
also has its own download control (Excel/PDF of just that card). Both that download and
the full "Export report" state the card's active filters in plain text (see "Report
export on Visuals").

| Card | Filters |
| --- | --- |
| Suppliers by Stage | Commodity |
| Distribution by Commodity | Stage, Buyer |
| Geographic Distribution | Stage (own field, 4 options — see below), Commodity, Buyer |
| Events by Status | Commodity (of the event's linked suppliers) |
| Conversion rate per event | Commodity (of the event's linked suppliers) |
| Strategy - High Potential Suppliers (Preliminary) | none (and the Period does not apply) |
| Strategy - Suppliers Investigate to L4 | none (and the Period does not apply) |
| Summary by Buyer | Commodity |

The top KPI cards (Total Suppliers, In Process) have no card filter: they describe the
whole system for the period. The seven per-stage KPI cards below them have no filter
either, and are not affected by the Period control at all — see "KPI row on Visuals".

### Geographic Distribution's stage restriction

Unlike every other card, Geographic Distribution does not count all in-period
suppliers — a prospect still in Scouting Event or Parking Lot has no settled
manufacturing geography yet, and Blacklisted is an exit, not a location worth
reporting. `deriveCountryData` (`pages/Dashboard.tsx`) first narrows the
in-period suppliers to `GEO_ALLOWED_STAGES` — **Preliminary Evaluation,
Supplier Evaluation, Intelex Handoff, Completed** — derived by filtering
`TRACKER_STAGE_CONFIG` down to those four names, then applies the card's own
filters on top of that base set.

- **Its Stage filter is its own field**, not the shared `stageField` the other
  cards use: `countryStageField`'s options are exactly those 4 stages, and its
  placeholder reads "All from Preliminary" instead of "All stages". With no
  stage picked, the card shows the union of the 4; with one picked, only that
  stage's suppliers, grouped by country — the rest of `CardFilterPanel`
  (Commodity, Buyer) is unchanged.
- **A blank `country`** displays as **"Not specified"** (`NOT_SPECIFIED_COUNTRY`)
  instead of an empty bar/table label — checked with the shared `isUnassigned`
  (trims, so whitespace-only counts as blank too). This only changes the
  display grouping key inside `deriveCountryData`; `s.country` itself is never
  rewritten.
- **The export scope carries a note** — `cardSection(..., REPORT_SECTIONS.countries.note)`
  (`'Preliminary Evaluation onward'`) — so the Excel/PDF filter sentence for this card's
  sheet prints that restriction the same way either Strategy sheet prints its own
  Period-independence note (see "Report export on Visuals"); the card's `InfoHint`
  (via its `CardHeader`) shows the same string on screen, and its one-line subtitle
  ("Suppliers from Preliminary Evaluation onward, per country") states the restriction
  up front.
- Cross-check: with no filters, the card's total equals "Suppliers by Stage"'s
  Preliminary + Supplier Evaluation + Intelex Handoff + Completed counts for the
  same period.

- **Options** are built by `buildFilterOptions` from the in-period sets (not from a
  card's filtered view), using the tracker pages' conventions: sorted distinct
  commodities, `optionsWithUnassigned` for buyers (matched with
  `matchesUnassignable`, so "Unassigned" selects blank buyers), and stages in
  `TRACKER_STAGE_CONFIG` order. A selected value that leaves the options after a
  period change stays selected (`CatalogSelect` keeps it as an extra option).
- **Events and commodity.** `EventSupplierEntry.supplierId` is the supplier's id (FK to
  `T_Supplier`), so `buildPeriodData` builds a supplier id → commodity lookup from
  **all** fetched suppliers (a supplier's commodity doesn't depend on when it was
  onboarded). *Events by Status* counts an event when at least one of its linked
  suppliers has the commodity. *Conversion rate per event* counts only that
  commodity's entries in each event's funnel, and an event with none drops out. An
  entry whose supplier isn't in the fetched lists has no known commodity and matches
  no commodity filter. The event cards' Commodity options are the commodities that
  actually appear among in-period events' linked suppliers.
- **Shares follow the card.** The commodity donut's centre total, its legend
  percentages and the Geographic table's "% of total" use that card's own filtered
  total. Unfiltered, this equals Total Suppliers.
- Commodity colours are assigned once from the unfiltered in-period ranking, so a
  commodity keeps its colour while the commodity card is filtered.
- A card whose filters leave nothing shows "No data matches these filters" instead of
  "No data for this period". A Summary by Buyer stage that a filter empties collapses.

**Summary by Buyer** (bottom card) is a 7-row accordion, one collapsible row per
`TRACKER_STAGE_CONFIG` entry (the 5 working stages + Completed + Blacklisted, same
order and, while both cards carry the same card filters, the same per-stage counts as
"Suppliers by Stage" above — a stage's count here is computed from the exact same
in-period supplier set, just bucketed by buyer instead of collapsed to a total). Rows for a stage with 0 suppliers are shown muted
and are not expandable; all rows start collapsed. Expanding a stage lists its buyers
sorted by count desc then name, plus a total row; a supplier with no buyer is grouped
under **Unassigned** (`buyerLabel`, shared with the tracker pages' Buyer filter —
see "Tracker stage filters" below). Clicking a buyer row navigates to that buyer,
pre-filtered, on the matching tracker page — `/tracker/stage/<stage>?buyer=<buyer>`
for a working stage, `/tracker/completed?buyer=<buyer>` or
`/tracker/blacklisted?buyer=<buyer>` for the other two — including "Unassigned":
`?buyer=Unassigned` lands on the same Buyer filter's dedicated Unassigned option,
so the link is filtered like any other buyer. Rows are keyboard-accessible (`role="button"`, `tabIndex`,
Enter). In the report export, this summary becomes the Excel *Buyer by Stage* sheet
(flattened `{ stage, buyer, count }` rows across all 7 stages) and the PDF's grouped
per-stage tables. "Suppliers by Stage" and this summary read the same
`stageBuckets` from `buildPeriodData`.

Dates are free-text `NVARCHAR(30)` columns, so `parseDateKey` reads them defensively: a
leading ISO date (`2026-03-04`, or the date part of an ISO timestamp, so no timezone
shift) is used as-is and rejected if it rolls over (`2026-02-31`); anything else must
contain a four-digit year before `Date.parse` is trusted with it (`TBC`, `1`, blanks →
no date). Suppliers/events without a usable date are excluded from **every** period,
and a muted note under the filter says how many (hidden when 0).

"Conversion rate per event" lists every in-period event with at least one supplier
entry whose status isn't `Canceled` (Ongoing events included, not only Completed) —
with a card Commodity filter, at least one entry of that commodity.

## Reports module

`pages/Reports.tsx` (route `/reports`, nav entry between **Strategy** and
**Visuals**) is the weekly pipeline report GSM asked for: how many suppliers were in
each stage a week ago vs now, per commodity, plus the movements and notes that
explain the change. It is **read-only** (no write controls; SDE can view it, so it is
mounted under the same `OPERATIONAL` gate as the other modules), and it has **no
charts** — visualizations live in the Visuals module, not here.

- **`services/reportsService.ts`** — `getWeeklyReport(from, to, commodityId?)` and
  `getLatestWeeklyReport(commodityId?)`, with types mirroring
  [backend/README.md §2.2](../backend/README.md) exactly. `StageSnapshotRow`
  also carries **`levelCounts`** (the Intelex Handoff sub-level breakdown, `null` for
  other stages), which the matrix now renders under the Intelex Handoff counts — the
  backend derives those levels **as of the snapshot date**, so a past report shows
  where suppliers were then, not their level today. The `commodityId` parameter is still
  part of the service and the API, but **the Reports screen no longer calls it** (see
  below) — the report is always fetched for all commodities. The backend
  `GET /reports/commodities` endpoint (and its `getReportCommodities()` frontend
  wrapper) is no longer used by any screen; the endpoint is left in place, the frontend
  wrapper has been removed.
  - `getRecentActivity(limit?)` calls `GET /reports/recent-activity`, returning
    `RecentActivityItem[]` (`src/types/index.ts` — a `stage_move` | `event_created`
    union, structured data only). Wired into `Inicio.tsx`'s "Recent Activity" card:
    `HomeFullView` fetches it (`RECENT_ACTIVITY_LIMIT` = 8) alongside the tracker/
    blacklisted/completed/events calls, and a local `stageStyle` map (the same
    `TRACKER_STAGE_CONFIG`-derived pattern `GlobalHeader.tsx` uses) turns each
    `stage_move`/`event_created` row into the card's `{icon, color, text, time}`
    shape — replacing the previous client-side approximation built from whichever
    suppliers happened to be first per stage in the loaded tracker list.
- **Date range** — two native `<input type="date">` pickers (the repo's established
  date-input pattern — used by `EventFormModal` and the prefill modals; **react-day-picker
  is not a dependency of this project**) plus a **Last 7 days** button that calls
  `getLatestWeeklyReport()`. `from > to` is rejected client-side (toast) and by the
  backend (400). There is **no commodity dropdown**: commodities are the rows of the
  matrix, so filtering the whole report down to one of them is no longer how the screen
  is used.
- **Tabs** — the three sections are tabs, not a stacked page, and only the active one
  renders: **Suppliers per stage** (default), **Stage movements**, **Notes written**.
  Tab styling is 13px/600, `#808285` inactive → `#DC0202` with a 2px `#DC0202` bottom
  border when active (transparent border otherwise), on a `#E0E0E0` baseline.

**Suppliers per stage — the commodity × stage matrix.** The tab's one-line subtitle
("Active suppliers per commodity and stage, vs. &lt;from date&gt;") carries an `InfoHint`
with the full explanation — the delta convention, the Intelex sub-level breakdown and the
click-to-filter behaviour below — rather than stating all of that inline. This mirrors the Excel matrix
the GSM team already keeps: one **row per commodity** (every commodity present in either
snapshot, sorted alphabetically), one **column per working stage** in the canonical
`TRACKER_STAGE_CONFIG` order (Scouting Event → Intelex Handoff; `TERMINAL_STAGE_CONFIG`
— Completed and Blacklisted — is excluded, they are exits from the board rather than
columns on it), plus a **Total** column and a bold **Total** row separated by a top
border.

- Each cell shows the count as of the report's **to** date (`snapshotTo`) with the change
  versus the **from** date (`snapshotFrom`) beside it: `+n` in `#6ABF4B`, `-n` in
  `#DC0202`, and **nothing at all** when the delta is zero. Both snapshots are folded
  into one `commodity::stage → { from, to, levelCounts }` map, so every cell carries its
  own delta.
- **Intelex Handoff cells additionally show the sub-level split** under the count, as a
  compact `Inv 3 · L0 2 · L4 1` line in the stage colour (`INTELEX_LEVEL_COLOR`), in
  sequence order and skipping empty levels so the column stays narrow (the full list is
  the cell's `title`). The Intelex **column total** sums the same breakdown across
  commodities; row totals and the grand total mix five stages, so they carry none. Every
  other stage's `levelCounts` is `null` and the line is simply not rendered — nothing in
  the matrix branches on the stage name beyond that.
- A cell with a **count > 0** is clickable (pointer cursor, `#EFEFEF` hover) and
  navigates to `/tracker/stage/{stage}?commodity={commodity}` — that stage's tracker view
  already filtered to the row's commodity. Zero-count cells are inert.
- A cell with a **non-zero delta** shows a hover panel listing the movements behind it
  (every `report.movements` entry for that commodity where the stage is the origin *or*
  the destination), each line naming the supplier, the date and the `From → To` badges.
  It is a real positioned panel, not a `title` attribute: `position: fixed` (so the
  table's `overflow-x` wrapper cannot clip it), clamped horizontally to the viewport and
  flipped above the cell when there is no room below, white/radius 8/`0 8px 24px
  rgba(0,0,0,0.20)`/12px padding, max 240px tall with internal scroll. A ~140ms hide
  delay lets the pointer travel onto the panel to scroll it.

**Stage movements and Notes written — day-grouped rows.** Both were a flat stack of one
card per entry; they are now **grouped by day** (`groupByDay`, preserving the ascending
order the API returns) with a 12px/700 `#808285` uppercase day heading over **one white
card per day**. Inside the card each entry is a compact row — supplier 14px/700,
commodity 12px `#808285`, the `From → To` badges (movements) or the single stage badge
(notes), the author right-aligned, and the **full untruncated** text below in 13px
`pre-wrap` — separated by a 1px `#E0E0E0` rule with a `#FAFAFA` row hover. Notes also show
the exact time (`"2:45 PM"`, from `createdAt`); movements do not, because the wire only
carries a day for them. Each tab keeps its own `EmptyState`, and a `LoadingState` covers
the initial/loading fetch.
