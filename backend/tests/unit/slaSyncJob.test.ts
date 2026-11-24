import { describe, expect, it } from 'vitest';
import { createSlaSyncRunner, runSlaSyncJob } from '../../src/jobs/slaSyncJob';
import { asPrisma, createMockPrisma, fakeSlaCatalog, fakeSupplierRow, type MockPrisma } from '../helpers/mockPrisma';

function stubCatalog(mock: MockPrisma) {
  mock.sla.findMany.mockResolvedValue(fakeSlaCatalog);
}

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

describe('runSlaSyncJob', () => {
  it('persists only the rows whose derived SLA disagrees with what is stored', async () => {
    const mock = createMockPrisma();
    stubCatalog(mock);
    const stale = fakeSupplierRow({
      id: 'stale', stage: 'Parking Lot', parkingOnboardingDate: daysAgo(30), sla: 'green', globalSla: 'green',
    });
    const current = fakeSupplierRow({
      id: 'current', stage: 'Parking Lot', parkingOnboardingDate: daysAgo(10), sla: 'green', globalSla: 'green',
      daysInStage: 10, daysSinceParkingLot: 10,
    });
    mock.supplier.findMany.mockResolvedValue([stale, current]);

    const result = await runSlaSyncJob(asPrisma(mock) as never);

    expect(mock.supplier.update).toHaveBeenCalledTimes(1);
    expect(mock.supplier.update).toHaveBeenCalledWith({
      where: { id: 'stale' },
      data: { slaId: 3, globalSlaId: 1, daysInStage: 30, daysSinceParkingLot: 30 },
    });
    expect(result.updated).toBe(1);
    expect(result.ms).toBeGreaterThanOrEqual(0);
  });

  it('queries only ACTIVE suppliers and never touches a non-ACTIVE row that slips through', async () => {
    const mock = createMockPrisma();
    stubCatalog(mock);
    const blacklisted = fakeSupplierRow({
      id: 'bl', status: 'BLACKLISTED', stage: 'Blacklisted', stageBeforeExit: 'Parking Lot',
      parkingOnboardingDate: daysAgo(300), sla: 'yellow',
    });
    mock.supplier.findMany.mockResolvedValue([blacklisted]);

    const result = await runSlaSyncJob(asPrisma(mock) as never);

    expect(mock.supplier.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { status: { is: { name: 'ACTIVE' } } } }),
    );
    expect(mock.supplier.update).not.toHaveBeenCalled();
    expect(result.updated).toBe(0);
  });

  it('writes nothing and makes no catalog lookup when every row already agrees', async () => {
    const mock = createMockPrisma();
    stubCatalog(mock);
    mock.supplier.findMany.mockResolvedValue([
      fakeSupplierRow({
        stage: 'Parking Lot', parkingOnboardingDate: daysAgo(5), daysInStage: 5, daysSinceParkingLot: 5,
        sla: 'green', globalSla: 'green',
      }),
    ]);

    const result = await runSlaSyncJob(asPrisma(mock) as never);

    expect(mock.sla.findMany).not.toHaveBeenCalled();
    expect(mock.supplier.update).not.toHaveBeenCalled();
    expect(result.updated).toBe(0);
  });
});

describe('createSlaSyncRunner — overlap protection', () => {
  it('skips a run started while a previous one is still in flight', async () => {
    const mock = createMockPrisma();
    stubCatalog(mock);
    let releaseFirstQuery: () => void = () => {};
    const firstQueryGate = new Promise<void>(resolve => { releaseFirstQuery = resolve; });
    let findManyCalls = 0;
    mock.supplier.findMany.mockImplementation(async () => {
      findManyCalls += 1;
      if (findManyCalls === 1) await firstQueryGate;
      return [];
    });

    const runOnce = createSlaSyncRunner(asPrisma(mock) as never);

    const first = runOnce();
    const second = runOnce(); // started while the first is still awaiting its query

    await expect(second).resolves.toBeNull();
    releaseFirstQuery();
    await expect(first).resolves.toMatchObject({ updated: 0 });

    // Only the first run ever reached the DB; the overlapping call was a no-op.
    expect(findManyCalls).toBe(1);
  });

  it('allows a new run once the previous one has finished', async () => {
    const mock = createMockPrisma();
    stubCatalog(mock);
    mock.supplier.findMany.mockResolvedValue([]);
    const runOnce = createSlaSyncRunner(asPrisma(mock) as never);

    await expect(runOnce()).resolves.toMatchObject({ updated: 0 });
    await expect(runOnce()).resolves.toMatchObject({ updated: 0 });
  });
});
