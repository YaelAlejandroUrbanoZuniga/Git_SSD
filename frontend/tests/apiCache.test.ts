import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiGetCached, apiPatch, clearApiCache } from '../src/services/api.config';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('apiGetCached / clearApiCache', () => {
  beforeEach(() => {
    clearApiCache();
    vi.stubGlobal('fetch', vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('serves a cache hit without calling fetch again', async () => {
    const fetchMock = fetch as unknown as ReturnType<typeof vi.fn>;
    fetchMock.mockResolvedValue(jsonResponse([{ id: '1' }]));

    const first = await apiGetCached('/suppliers');
    const second = await apiGetCached('/suppliers');

    expect(first).toEqual([{ id: '1' }]);
    expect(second).toBe(first);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('refetches once the 60s TTL has expired', async () => {
    vi.useFakeTimers();
    const fetchMock = fetch as unknown as ReturnType<typeof vi.fn>;
    fetchMock
      .mockResolvedValueOnce(jsonResponse([{ id: 'stale' }]))
      .mockResolvedValueOnce(jsonResponse([{ id: 'fresh' }]));

    const first = await apiGetCached('/suppliers');
    vi.advanceTimersByTime(60_001);
    const second = await apiGetCached('/suppliers');

    expect(first).toEqual([{ id: 'stale' }]);
    expect(second).toEqual([{ id: 'fresh' }]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('folds concurrent identical requests into one in-flight fetch', async () => {
    const fetchMock = fetch as unknown as ReturnType<typeof vi.fn>;
    let resolveFetch!: (res: Response) => void;
    fetchMock.mockReturnValue(new Promise(resolve => { resolveFetch = resolve; }));

    const call1 = apiGetCached('/suppliers/tracker');
    const call2 = apiGetCached('/suppliers/tracker');
    resolveFetch(jsonResponse([{ id: 'only-one-fetch' }]));

    const [result1, result2] = await Promise.all([call1, call2]);

    expect(result1).toEqual([{ id: 'only-one-fetch' }]);
    expect(result2).toEqual(result1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('clears the whole cache on a successful mutation', async () => {
    const fetchMock = fetch as unknown as ReturnType<typeof vi.fn>;
    fetchMock
      .mockResolvedValueOnce(jsonResponse([{ id: 'before-edit' }])) // initial GET
      .mockResolvedValueOnce(jsonResponse({ id: '1', name: 'updated' })) // the PATCH
      .mockResolvedValueOnce(jsonResponse([{ id: 'after-edit' }])); // re-fetched GET

    await apiGetCached('/suppliers');
    await apiPatch('/suppliers/1', { name: 'updated' });
    const afterMutation = await apiGetCached('/suppliers');

    expect(afterMutation).toEqual([{ id: 'after-edit' }]);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('does not let a GET in flight during a cache clear repopulate the cache', async () => {
    const fetchMock = fetch as unknown as ReturnType<typeof vi.fn>;
    let resolveFirstFetch!: (res: Response) => void;
    fetchMock.mockReturnValueOnce(new Promise(resolve => { resolveFirstFetch = resolve; }));
    fetchMock.mockResolvedValueOnce(jsonResponse([{ id: 'fresh-after-clear' }]));

    const inFlight = apiGetCached('/suppliers');
    // A mutation elsewhere clears the cache while the GET above is still in flight.
    clearApiCache();
    // The in-flight GET's (pre-mutation) response now arrives.
    resolveFirstFetch(jsonResponse([{ id: 'stale-pre-mutation' }]));
    const staleResult = await inFlight;
    // The caller that started the request still gets its answer...
    expect(staleResult).toEqual([{ id: 'stale-pre-mutation' }]);

    // ...but that stale response must not have been written into the cache:
    // the next call has to hit the network again instead of serving it back.
    const afterClear = await apiGetCached('/suppliers');
    expect(afterClear).toEqual([{ id: 'fresh-after-clear' }]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not cache a failed request', async () => {
    const fetchMock = fetch as unknown as ReturnType<typeof vi.fn>;
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ error: 'boom' }, 500))
      .mockResolvedValueOnce(jsonResponse([{ id: 'ok-now' }]));

    await expect(apiGetCached('/suppliers')).rejects.toThrow();
    const result = await apiGetCached('/suppliers');

    expect(result).toEqual([{ id: 'ok-now' }]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
