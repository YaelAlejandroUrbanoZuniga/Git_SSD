// Single source for the API base URL and the HTTP plumbing every service uses.

// Vite resolves `import.meta.env.*` at BUILD time and inlines the result, so a
// production bundle built without VITE_API_URL has no way to recover the value
// afterwards. It used to fall back to localhost in silence, which ships a build
// that looks fine and isn't: every user's browser calls its own machine and
// every screen reports "Could not reach the server". Refusing to load is the
// point — the failure names the missing variable instead of being diagnosed
// screen by screen. An empty string is rejected with the absent case: `??`
// alone would let it through and send every request to the app's own origin.
// Development (PROD false) keeps the localhost fallback unchanged.
const configuredApiUrl = import.meta.env.VITE_API_URL;

if (import.meta.env.PROD && !configuredApiUrl) {
  throw new Error(
    'VITE_API_URL is missing. A production build cannot continue without it: '
    + 'Vite inlines this value at build time, so this bundle has no API base URL '
    + 'and every request would fail. Set VITE_API_URL to the deployed API base '
    + 'URL including the /api suffix (e.g. https://ssd.nexteer.com/api, or /api '
    + 'when the API is reverse-proxied under the same origin) and rebuild.',
  );
}

export const API_BASE_URL = configuredApiUrl ?? 'http://localhost:3000/api';

export const defaultHeaders = {
  'Content-Type': 'application/json',
};

// ── Module-level token store ─────────────────────────────────────────────
// Kept outside React so plain services (suppliersService, etc.) read it without
// importing React. AuthContext feeds it via setToken/setRefreshToken on login,
// logout and initial hydration; the refresh flow below keeps it current.
// The single source of truth for the three session entries. `AuthContext`
// imports these rather than redeclaring them, so the two modules that write and
// clear the session can never drift apart and half-clear it.
export const TOKEN_KEY = 'ssd_token';
export const REFRESH_KEY = 'ssd_refresh_token';
export const USER_KEY = 'ssd_user';

let accessToken: string | null = null;
let refreshTokenValue: string | null = null;

export function setToken(t: string | null) { accessToken = t; }
export function setRefreshToken(t: string | null) { refreshTokenValue = t; }

/**
 * A failed API call. `message` is the backend's user-readable `{ error }`
 * sentence; `status === 0` means the request never reached the server.
 * Services throw it; callers pick toast.systemError vs toast.validationError.
 */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
    /**
     * Backend correlation id. Sent on 500s only (see the backend errorHandler);
     * the same code appears on the server's `[req]`/`[unhandled]` log lines and
     * in T_Audit_Log, so a user who reports it pins down the exact request.
     */
    readonly requestId?: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }

  /**
   * True when the backend *refused* the request rather than failing internally —
   * i.e. the toast should say what is wrong, not "technical problem, try again".
   *
   * 403 belongs here even though the user cannot literally fix their own role:
   * what they can act on is that the system did exactly what it meant to. It was
   * previously excluded, so every permission rejection across the app was routed
   * to `toast.systemError`, telling a read-only user that the failure was the
   * system's fault and inviting them to retry something that will always fail.
   * Call sites branch on `isPermissionDenied` first so a 403 gets the dedicated
   * `toast.permissionError` copy — the backend's own 403 sentence is
   * `Requires role: SSD`, which is not something to show a user.
   */
  get isUserFixable(): boolean {
    return (
      this.status === 400 || this.status === 403 || this.status === 409 || this.status === 422
    );
  }

  /** A refusal on grounds of role, not payload — see `PERMISSION_DENIED_MESSAGE`. */
  get isPermissionDenied(): boolean {
    return this.status === 403;
  }
}

// ── Automatic refresh on 401 ─────────────────────────────────────────────
// A single in-flight refresh is shared across concurrent 401s (so a burst of
// failing requests triggers only one POST /auth/refresh).
let refreshPromise: Promise<boolean> | null = null;

/** Auth endpoints that legitimately answer 401 and must NOT trigger a refresh. */
function isAuthEndpoint(path: string): boolean {
  return path === '/auth/login' || path === '/auth/refresh' || path === '/auth/logout';
}

/** Direct fetch (not apiFetch) so refreshing never recurses through this logic. */
async function doRefresh(): Promise<boolean> {
  if (!refreshTokenValue) return false;
  try {
    const res = await fetch(`${API_BASE_URL}/auth/refresh`, {
      method: 'POST',
      headers: { ...defaultHeaders },
      body: JSON.stringify({ refreshToken: refreshTokenValue }),
    });
    if (!res.ok) return false;
    const body = await res.json().catch(() => null);
    if (!body || typeof body !== 'object' || !('token' in body) || !('refreshToken' in body)) {
      return false;
    }
    const token = String((body as { token: unknown }).token);
    const refresh = String((body as { refreshToken: unknown }).refreshToken);
    accessToken = token;
    refreshTokenValue = refresh;
    // Persist so a reload survives on the rotated tokens.
    localStorage.setItem(TOKEN_KEY, token);
    localStorage.setItem(REFRESH_KEY, refresh);
    return true;
  } catch {
    return false;
  }
}

function tryRefresh(): Promise<boolean> {
  if (!refreshPromise) {
    refreshPromise = doRefresh().finally(() => { refreshPromise = null; });
  }
  return refreshPromise;
}

/** Clears the stored token pair; AuthContext clears the user via the event below. */
function clearStoredTokens() {
  accessToken = null;
  refreshTokenValue = null;
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(REFRESH_KEY);
  localStorage.removeItem(USER_KEY);
}

/**
 * `fetch` with JSON in/out and errors normalised to `ApiError`. Injects the
 * Bearer token when present, and on a 401 (only) tries a single token refresh +
 * one retry before giving up. The Bearer header lives here and nowhere else.
 */
export async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  return runFetch<T>(path, init, false);
}

async function runFetch<T>(path: string, init: RequestInit | undefined, retried: boolean): Promise<T> {
  const authHeader: Record<string, string> = accessToken
    ? { Authorization: `Bearer ${accessToken}` }
    : {};

  let res: Response;
  try {
    res = await fetch(`${API_BASE_URL}${path}`, {
      ...init,
      headers: { ...defaultHeaders, ...authHeader, ...init?.headers },
    });
  } catch {
    throw new ApiError(
      `Could not reach the server at ${API_BASE_URL}. Check that the backend is running.`,
      0,
    );
  }

  // A 401 (and ONLY a 401 — a 403 is legitimate RBAC and is never retried) gets
  // one refresh attempt when a refresh token exists. Auth endpoints answer 401
  // on their own terms. A session with NO refresh token at all can't be
  // renewed, so an expired token in that state must still tear the session
  // down here instead of just throwing: without this branch a dead session got
  // stuck re-showing the same error on every request instead of bouncing back
  // to /login.
  if (res.status === 401 && !retried && !isAuthEndpoint(path)) {
    if (refreshTokenValue) {
      const refreshed = await tryRefresh();
      if (refreshed) {
        return runFetch<T>(path, init, true);
      }
    }
    // Refresh failed, or there was no refresh token to attempt — the session
    // is dead. Clear tokens and let the app react.
    clearStoredTokens();
    window.dispatchEvent(new Event('ssd:session-expired'));
    // Fall through so the original 401 ApiError still propagates (not silenced).
  }

  // A successful mutation may have changed any cached list, so the cache is
  // cleared wholesale rather than guessing which entries it touched.
  const isMutation = init?.method != null && init.method !== 'GET';

  if (res.status === 204) {
    if (isMutation) clearApiCache();
    return undefined as T;
  }

  const body = await res.json().catch(() => null);

  if (!res.ok) {
    const message = body && typeof body === 'object' && 'error' in body
      ? String((body as { error: unknown }).error)
      : `Request failed (HTTP ${res.status}).`;
    const code = body && typeof body === 'object' && 'code' in body
      ? String((body as { code: unknown }).code)
      : undefined;
    const requestId = body && typeof body === 'object' && 'requestId' in body
      ? String((body as { requestId: unknown }).requestId)
      : undefined;
    // On a 500 the backend's own sentence is just "Internal server error", which
    // tells the user nothing. Folding the reference into the message is what makes
    // it visible in every `toast.systemError(err.message)` call site (all 50+ of
    // them) without touching any of them — the GSM tester reads the code straight
    // off the toast and sends it over, and it matches the server logs verbatim.
    const finalMessage = res.status === 500 && requestId
      ? `${message.replace(/\.$/, '')}. Reference: ${requestId}`
      : message;
    throw new ApiError(finalMessage, res.status, code, requestId);
  }

  if (isMutation) clearApiCache();
  return body as T;
}

export const apiGet = <T>(path: string): Promise<T> => apiFetch<T>(path);

export const apiPost = <T>(path: string, body?: unknown): Promise<T> =>
  apiFetch<T>(path, { method: 'POST', body: JSON.stringify(body ?? {}) });

export const apiPatch = <T>(path: string, body?: unknown): Promise<T> =>
  apiFetch<T>(path, { method: 'PATCH', body: JSON.stringify(body ?? {}) });

export const apiDelete = <T>(path: string): Promise<T> =>
  apiFetch<T>(path, { method: 'DELETE' });

// ── GET response cache ───────────────────────────────────────────────────
// Switching modules (Visuals ↔ Tracker ↔ Pipeline, …) re-mounts pages that all
// read the same list/catalog endpoints, so without this every switch re-fetches
// data that is almost certainly unchanged. Entries are keyed by the exact
// request path (including querystring) and live for 60s; a concurrent request
// for a path already in flight gets the same promise instead of firing twice.
// Any non-GET request that succeeds (see `runFetch` below) clears the whole
// cache rather than tracking which entries it could have affected — the app's
// GET volume is small enough that a blunt clear is cheap and can't go stale.
// AuthContext also clears it on login/logout, since a cached list must never
// leak from one session into the next.
//
// What is cached: list/catalog reads called through `apiGetCached` — see each
// service file for which functions that is (suppliers, tracker board, events,
// strategy, reports, users, MRL). What is NOT cached: single-entity detail
// reads (`getSupplierById`, `getTrackerSupplier`, `getEventById`), `/auth/me`
// (session identity must always be current), and notifications (GlobalHeader
// deliberately re-queries on every panel open so the badge can reflect another
// user's action, which a 60s cache would mask).
const GET_CACHE_TTL_MS = 60_000;
const getCache = new Map<string, { data: unknown; expiresAt: number }>();
const getCacheInFlight = new Map<string, Promise<unknown>>();

// Bumped by every `clearApiCache()` call. A GET already in flight when a
// mutation clears the cache captures the generation it started with; if that
// generation has moved on by the time the response arrives, the (now stale,
// pre-mutation) data is never written back into the cache — closing the race
// where such a response would otherwise repopulate an entry right after it
// was cleared.
let cacheGeneration = 0;

/** Drops every cached GET and any in-flight dedupe entry. */
export function clearApiCache(): void {
  cacheGeneration += 1;
  getCache.clear();
  getCacheInFlight.clear();
}

/**
 * Cached counterpart to `apiGet` for list/catalog endpoints: serves a fresh
 * (<60s old) cached value with no network call, and folds concurrent requests
 * for the same path into one in-flight fetch. A failed request is never
 * cached. Do not use this for single-entity detail reads or anything that
 * must always be current — use `apiGet` for those.
 */
export function apiGetCached<T>(path: string): Promise<T> {
  const cached = getCache.get(path);
  if (cached && cached.expiresAt > Date.now()) return Promise.resolve(cached.data as T);

  const inFlight = getCacheInFlight.get(path);
  if (inFlight) return inFlight as Promise<T>;

  const generation = cacheGeneration;
  const promise = apiFetch<T>(path)
    .then(data => {
      if (generation === cacheGeneration) {
        getCache.set(path, { data, expiresAt: Date.now() + GET_CACHE_TTL_MS });
      }
      return data;
    })
    .finally(() => { getCacheInFlight.delete(path); });

  getCacheInFlight.set(path, promise);
  return promise;
}
