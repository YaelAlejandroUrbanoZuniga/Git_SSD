/**
 * Debug-only timing for the supplier list reads. Off unless the backend is
 * started with DEBUG_LIST_TIMING=1; then each list read logs one line:
 *
 *   [list] tracker.listByStage stage=all rows=445 1873ms json=812.4KB
 *
 * The time covers the Prisma read, the SLA sync and the DTO mapping (the whole
 * service call). `json` is the uncompressed response body size; computing it
 * costs a stringify, which is why it only runs when the flag is on.
 */
export function startListTimer(label: string): (result: unknown[]) => void {
  if (process.env.DEBUG_LIST_TIMING !== '1') return () => {};
  const startedAt = performance.now();
  return result => {
    const ms = Math.round(performance.now() - startedAt);
    const kb = (Buffer.byteLength(JSON.stringify(result)) / 1024).toFixed(1);
    console.debug(`[list] ${label} rows=${result.length} ${ms}ms json=${kb}KB`);
  };
}
