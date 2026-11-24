import type { Prisma, PrismaClient } from '@prisma/client';
import { slaSyncSelect, syncSuppliersSla } from '../services/slaService';

const WHERE_ACTIVE = { status: { is: { name: 'ACTIVE' } } } satisfies Prisma.SupplierWhereInput;

/**
 * Bulk SLA persistence, run once a day (see `startSlaSyncJob` below) instead
 * of inside every list GET: reads every ACTIVE supplier with the narrow
 * `slaSyncSelect` (no need for the full list/detail include here) and writes
 * back whichever rows' FK_Sla / FK_GlobalSla / DaysInStage / DaysSinceParkingLot
 * disagree with today's derived value.
 */
export async function runSlaSyncJob(
  prisma: PrismaClient,
  now: Date = new Date(),
): Promise<{ updated: number; ms: number }> {
  const startedAt = Date.now();
  const rows = await prisma.supplier.findMany({ where: WHERE_ACTIVE, select: slaSyncSelect });
  // syncSuppliersSla mutates each row's scalar FKs/counters in place when it
  // writes, so a before/after snapshot on those four fields is exactly "rows
  // the catalog lookup actually changed" — no second query needed to count it.
  const before = rows.map(r => [r.slaId, r.globalSlaId, r.daysInStage, r.daysSinceParkingLot]);
  await syncSuppliersSla(prisma, rows, now);
  const updated = rows.filter((r, i) => (
    r.slaId !== before[i][0]
    || r.globalSlaId !== before[i][1]
    || r.daysInStage !== before[i][2]
    || r.daysSinceParkingLot !== before[i][3]
  )).length;
  const ms = Date.now() - startedAt;
  console.log(`[sla-sync-job] updated=${updated} rows=${rows.length} ms=${ms}`);
  return { updated, ms };
}

/**
 * Wraps `runSlaSyncJob` with overlap protection: if a run is still in flight
 * (a slow DB, or the startup run and the first daily tick landing close
 * together), a new call is skipped rather than starting a second run — PM2
 * must therefore run this process as a single instance, since cluster mode
 * would start one runner (and one overlap guard) per instance (see README).
 */
export function createSlaSyncRunner(prisma: PrismaClient) {
  let running = false;
  return async function runSlaSyncOnce(now: Date = new Date()): Promise<{ updated: number; ms: number } | null> {
    if (running) {
      console.log('[sla-sync-job] skipped — previous run still in progress');
      return null;
    }
    running = true;
    try {
      return await runSlaSyncJob(prisma, now);
    } catch (err) {
      console.error('[sla-sync-job] run failed:', err);
      return null;
    } finally {
      running = false;
    }
  };
}

const DAILY_HOUR = 0;
const DAILY_MINUTE = 15;
/** Shortly after startup — real work, but far enough back it doesn't compete with the first requests. */
const STARTUP_DELAY_MS = 5_000;

/** Milliseconds until the next 00:15 server-local time (today's if still ahead, else tomorrow's). */
function msUntilNextRun(now: Date): number {
  const next = new Date(now);
  next.setHours(DAILY_HOUR, DAILY_MINUTE, 0, 0);
  if (next <= now) next.setDate(next.getDate() + 1);
  return next.getTime() - now.getTime();
}

/**
 * Starts the single in-process daily job: once shortly after server start,
 * then every day at 00:15 server local time. Call once per process — a PM2
 * cluster would call it once per instance, each with its own overlap guard,
 * and run the job N times a day instead of once (see README §2.1).
 */
export function startSlaSyncJob(prisma: PrismaClient): void {
  const runOnce = createSlaSyncRunner(prisma);

  setTimeout(() => void runOnce(), STARTUP_DELAY_MS);

  function scheduleNext() {
    setTimeout(() => {
      void runOnce().finally(scheduleNext);
    }, msUntilNextRun(new Date()));
  }
  scheduleNext();
}
