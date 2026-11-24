import type { PrismaClient } from '@prisma/client';
import { resolveSla } from '../domain/sla';

/**
 * The columns/relations the SLA logic reads and writes, kept independent of
 * any particular Prisma `include`/`select` shape (structural typing): a row
 * loaded with the full list/detail include satisfies this, and so does the
 * narrow `select` the daily job (below) uses to avoid loading everything else
 * on the Supplier model for ~500 rows it only recolours.
 */
export interface SlaSyncRow {
  id: string;
  status: { name: string };
  stage: { name: string };
  sla: { name: string };
  slaId: number;
  globalSla: { name: string } | null;
  globalSlaId: number | null;
  parkingData: { onboardingDate: string | null } | null;
  preliminaryData: { startDate: string | null } | null;
  intelexData: { recordCreationDate: string | null } | null;
  stageEnteredAt: Date | null;
  onboardingDate: string | null;
  daysInStage: number;
  daysSinceParkingLot: number | null;
}

/** The narrow `select` shape matching `SlaSyncRow` — for callers that don't
 *  already have a richer include (the daily job) and don't need one. */
export const slaSyncSelect = {
  id: true,
  status: { select: { name: true } },
  stage: { select: { name: true } },
  sla: { select: { name: true } },
  slaId: true,
  globalSla: { select: { name: true } },
  globalSlaId: true,
  parkingData: { select: { onboardingDate: true } },
  preliminaryData: { select: { startDate: true } },
  intelexData: { select: { recordCreationDate: true } },
  stageEnteredAt: true,
  onboardingDate: true,
  daysInStage: true,
  daysSinceParkingLot: true,
} as const;

function toSlaSource(row: SlaSyncRow) {
  return {
    stage: row.stage.name,
    parkingOnboardingDate: row.parkingData?.onboardingDate,
    preliminaryStartDate: row.preliminaryData?.startDate,
    stageEnteredAt: row.stageEnteredAt ? row.stageEnteredAt.toISOString() : null,
    intelexRecordCreationDate: row.intelexData?.recordCreationDate ?? null,
    onboardingDate: row.onboardingDate,
    daysInStage: row.daysInStage,
    daysSinceParkingLot: row.daysSinceParkingLot,
  };
}

/**
 * Derives the SLA/colour fields a row's stored values disagree with, or
 * `null` when nothing needs to change (non-ACTIVE rows, or an already-correct
 * row). Shared by the in-memory resolver and the two persisting paths below,
 * so the "what changed" rule can't drift between them.
 */
function diffSla(row: SlaSyncRow, now: Date) {
  if (row.status.name !== 'ACTIVE') return null;

  const resolved = resolveSla(toSlaSource(row), now);
  // A null resolution means "no confirmed threshold" — keep what's there.
  const sla = resolved.sla ?? row.sla.name;
  const globalSla = resolved.globalSla ?? row.globalSla?.name ?? null;

  const changed =
    sla !== row.sla.name ||
    globalSla !== (row.globalSla?.name ?? null) ||
    resolved.daysInStage !== row.daysInStage ||
    resolved.daysSinceParkingLot !== row.daysSinceParkingLot;

  return changed
    ? { sla, globalSla, daysInStage: resolved.daysInStage, daysSinceParkingLot: resolved.daysSinceParkingLot }
    : null;
}

/**
 * In-memory recomputation only — never touches the database. Used by every
 * GET read path (list and detail): the response always carries the live
 * SLA/daysInStage/daysSinceParkingLot values without waiting on a write.
 * Persistence happens elsewhere — see `syncSuppliersSla` below and
 * `jobs/slaSyncJob.ts`.
 */
export function resolveSuppliersSla<T extends SlaSyncRow>(rows: T[], now: Date = new Date()): T[] {
  for (const row of rows) {
    const diff = diffSla(row, now);
    if (!diff) continue;
    if (diff.sla !== row.sla.name) row.sla = { ...row.sla, name: diff.sla };
    const currentGlobalName = row.globalSla?.name ?? null;
    if (diff.globalSla !== currentGlobalName) {
      row.globalSla = diff.globalSla === null ? null : { ...(row.globalSla ?? row.sla), name: diff.globalSla };
    }
    row.daysInStage = diff.daysInStage;
    row.daysSinceParkingLot = diff.daysSinceParkingLot;
  }
  return rows;
}

/** Convenience wrapper for the single-row read paths. */
export function resolveSupplierSla<T extends SlaSyncRow>(row: T, now: Date = new Date()): T {
  const [resolved] = resolveSuppliersSla([row], now);
  return resolved;
}

/**
 * Reconciles the persisted SLA (FK_Sla / FK_GlobalSla) and the two day counters
 * (DaysInStage / DaysSinceParkingLot) of supplier rows that have just been read,
 * and returns those rows with the fresh values applied, persisting whatever
 * disagreed with what was stored.
 *
 * This is a write — callers on the request path use it only where a write is
 * already happening (`moveSupplierToStage`, `updateSupplier`): the SLA of the
 * supplier they just changed the stage/dates of is kept correct as of today.
 * Plain reads use `resolveSuppliersSla` instead (no write), and the daily job
 * (`jobs/slaSyncJob.ts`) is what keeps every other ACTIVE supplier's stored
 * value from drifting away from the calendar.
 *
 * Writes only happen for rows whose stored value actually disagrees with the
 * derived one, so an already-correct row costs zero extra queries. Terminal
 * suppliers (blacklisted / completed) are skipped: their clock stopped when
 * they left the tracker, and the colour at exit is part of the record.
 */
export async function syncSuppliersSla<T extends SlaSyncRow>(
  prisma: PrismaClient,
  rows: T[],
  now: Date = new Date(),
): Promise<T[]> {
  const pending = rows.flatMap(row => {
    const diff = diffSla(row, now);
    return diff ? [{ row, ...diff }] : [];
  });

  if (pending.length === 0) return rows;

  const catalog = new Map((await prisma.sla.findMany()).map(s => [s.name, s]));
  const writes = [];

  for (const { row, sla, globalSla, daysInStage, daysSinceParkingLot } of pending) {
    const slaRef = catalog.get(sla);
    const globalRef = globalSla === null ? null : catalog.get(globalSla);
    // Catalog miss (C_Sla unseeded) — skip rather than write a dangling FK.
    if (!slaRef || (globalSla !== null && !globalRef)) continue;

    writes.push(
      prisma.supplier.update({
        where: { id: row.id },
        data: { slaId: slaRef.id, globalSlaId: globalRef?.id ?? null, daysInStage, daysSinceParkingLot },
      }),
    );
    // Apply to the loaded row so the mapper emits the new values without a re-read.
    row.slaId = slaRef.id;
    row.sla = slaRef;
    row.globalSlaId = globalRef?.id ?? null;
    row.globalSla = globalRef ?? null;
    row.daysInStage = daysInStage;
    row.daysSinceParkingLot = daysSinceParkingLot;
  }

  if (writes.length > 0) await prisma.$transaction(writes);
  return rows;
}

/** Convenience wrapper for the single-row write paths. */
export async function syncSupplierSla<T extends SlaSyncRow>(
  prisma: PrismaClient,
  row: T,
  now: Date = new Date(),
): Promise<T> {
  const [synced] = await syncSuppliersSla(prisma, [row], now);
  return synced;
}
