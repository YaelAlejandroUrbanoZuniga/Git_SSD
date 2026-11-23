import { beforeEach, describe, expect, it } from 'vitest';
import {
  blacklistSupplier,
  moveSupplierToStage,
  promoteToB2B,
  setParkingSubStatus,
} from '../../src/services/trackerService';
import { deleteSupplier } from '../../src/services/suppliersService';
import { BusinessRuleError, NotFoundError, ValidationError } from '../../src/domain/errors';
import type { AuthUser } from '../../src/middleware/auth';
import { hasExternalFormData } from '../../src/domain/externalFormGate';
import { categoryForStageAdvance } from '../../src/services/notificationsService';
import { asPrisma, createMockPrisma, fakeSupplierRow, type MockPrisma } from '../helpers/mockPrisma';

const actor: AuthUser = { id: 'u1', username: 'ana.garcia', displayName: 'Ana García', role: 'Buyer' };

// A valid stage-change note (passes assertMeaningfulText: ≥10 chars, not junk).
const NOTE = 'Advancing after completing the required checklist';

// A fully-complete Intelex Handoff: Record + every level's Expected/Real — the
// only shape that now passes the Completed-close gate (deriveIntelexTabFlags
// all true, domain/intelexLevels.ts).
const COMPLETE_INTELEX_DATA = {
  recordCreationDate: '2026-01-01', investigateRecordNumber: 'REC-123',
  investigateExpected: '2026-01-01', investigateReal: '2026-01-02',
  l0Expected: '2026-01-10', l0Real: '2026-01-12',
  l1Expected: '2026-02-01', l1Real: '2026-02-03',
  l2Expected: '2026-03-01', l2Real: '2026-03-03',
  l3Expected: '2026-04-01', l3Real: '2026-04-03',
  l4Expected: '2026-05-01', l4Real: '2026-05-03',
};

describe('stage transition rules', () => {
  let mock: MockPrisma;

  beforeEach(() => {
    mock = createMockPrisma();
  });

  it('rejects a missing or junk stage-change note before any DB access', async () => {
    for (const bad of [undefined, '', '   ', 'na', 'ok', 'short']) {
      mock = createMockPrisma();
      await expect(
        moveSupplierToStage(asPrisma(mock), 'ps1', 'Parking Lot', bad as unknown as string, actor),
      ).rejects.toBeInstanceOf(ValidationError);
      expect(mock.supplier.findUnique).not.toHaveBeenCalled();
    }
  });

  it('rejects an unknown target stage', async () => {
    await expect(
      moveSupplierToStage(asPrisma(mock), 'ps1', 'Limbo', NOTE, actor),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it('404s when the supplier does not exist', async () => {
    mock.supplier.findUnique.mockResolvedValue(null);
    await expect(
      moveSupplierToStage(asPrisma(mock), 'nope', 'Parking Lot', NOTE, actor),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it('refuses to move a blacklisted supplier', async () => {
    mock.supplier.findUnique.mockResolvedValue(fakeSupplierRow({ status: 'BLACKLISTED' }));
    await expect(
      moveSupplierToStage(asPrisma(mock), 'ps1', 'Parking Lot', NOTE, actor),
    ).rejects.toBeInstanceOf(BusinessRuleError);
  });

  it('Completed is terminal — refuses to move a completed supplier back', async () => {
    mock.supplier.findUnique.mockResolvedValue(
      fakeSupplierRow({ status: 'COMPLETED', stage: 'Completed' }),
    );
    await expect(
      moveSupplierToStage(asPrisma(mock), 'ps1', 'Supplier Evaluation', NOTE, actor),
    ).rejects.toBeInstanceOf(BusinessRuleError);
  });

  it('only allows completing from Intelex Handoff', async () => {
    mock.supplier.findUnique.mockResolvedValue(fakeSupplierRow({ stage: 'Parking Lot' }));
    await expect(
      moveSupplierToStage(asPrisma(mock), 'ps1', 'Completed', NOTE, actor),
    ).rejects.toBeInstanceOf(BusinessRuleError);
  });

  it('refuses the final close to Completed without the L4 Real date (L3 closed = monitoring)', async () => {
    const row = fakeSupplierRow({ stage: 'Intelex Handoff' });
    (row as unknown as { intelexData: unknown }).intelexData = { ...COMPLETE_INTELEX_DATA, l4Real: null };
    mock.supplier.findUnique.mockResolvedValue(row);
    const attempt = moveSupplierToStage(asPrisma(mock), 'ps1', 'Completed', NOTE, actor);
    await expect(attempt).rejects.toBeInstanceOf(BusinessRuleError);
    await expect(attempt).rejects.toThrow(/L4 \(Real date missing\)/);
    expect(mock.supplier.update).not.toHaveBeenCalled();
    expect(mock.completionEntry.create).not.toHaveBeenCalled();
  });

  it('refuses the final close when L4 Real is present but its Expected date is missing, naming the level', async () => {
    const row = fakeSupplierRow({ stage: 'Intelex Handoff' });
    (row as unknown as { intelexData: unknown }).intelexData = { ...COMPLETE_INTELEX_DATA, l4Expected: null };
    mock.supplier.findUnique.mockResolvedValue(row);
    const attempt = moveSupplierToStage(asPrisma(mock), 'ps1', 'Completed', NOTE, actor);
    await expect(attempt).rejects.toBeInstanceOf(BusinessRuleError);
    await expect(attempt).rejects.toThrow(/L4 \(Expected date missing\)/);
    expect(mock.supplier.update).not.toHaveBeenCalled();
  });

  it('refuses the final close when the Record tab is incomplete, even with a full Timeline', async () => {
    const row = fakeSupplierRow({ stage: 'Intelex Handoff' });
    (row as unknown as { intelexData: unknown }).intelexData = {
      ...COMPLETE_INTELEX_DATA, investigateRecordNumber: null,
    };
    mock.supplier.findUnique.mockResolvedValue(row);
    const attempt = moveSupplierToStage(asPrisma(mock), 'ps1', 'Completed', NOTE, actor);
    await expect(attempt).rejects.toBeInstanceOf(BusinessRuleError);
    await expect(attempt).rejects.toThrow(/Record \(creation date and\/or Investigate record number missing\)/);
    expect(mock.supplier.update).not.toHaveBeenCalled();
  });

  it('refuses the final close when the supplier has no Intelex data at all', async () => {
    mock.supplier.findUnique.mockResolvedValue(fakeSupplierRow({ stage: 'Intelex Handoff' }));
    await expect(
      moveSupplierToStage(asPrisma(mock), 'ps1', 'Completed', NOTE, actor),
    ).rejects.toBeInstanceOf(BusinessRuleError);
    expect(mock.supplier.update).not.toHaveBeenCalled();
  });

  it('completes a supplier from Intelex Handoff (status + completion entry + history)', async () => {
    const row = fakeSupplierRow({ stage: 'Intelex Handoff' });
    (row as unknown as { intelexData: unknown }).intelexData = { ...COMPLETE_INTELEX_DATA };
    mock.supplier.findUnique.mockResolvedValue(row);
    mock.stage.findUniqueOrThrow.mockResolvedValue({ id: 7, name: 'Completed' });
    mock.supplier.update.mockResolvedValue(row);
    mock.completionEntry.create.mockResolvedValue({});
    mock.supplierHistoryEntry.create.mockResolvedValue({});
    mock.supplierNote.create.mockResolvedValue({});

    await moveSupplierToStage(asPrisma(mock), 'ps1', 'Completed', NOTE, actor);

    expect(mock.supplier.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          stage: { connect: { name: 'Completed' } },
          status: { connect: { name: 'COMPLETED' } },
          stageEnteredAt: expect.any(Date),
        }),
      }),
    );
    expect(mock.completionEntry.create).toHaveBeenCalledOnce();
    expect(mock.supplierHistoryEntry.create).toHaveBeenCalledOnce();
  });

  it('rejects a backward move (Preliminary Evaluation -> Parking Lot)', async () => {
    mock.supplier.findUnique.mockResolvedValue(fakeSupplierRow({ stage: 'Preliminary Evaluation' }));
    await expect(
      moveSupplierToStage(asPrisma(mock), 'ps1', 'Parking Lot', NOTE, actor),
    ).rejects.toBeInstanceOf(BusinessRuleError);
    expect(mock.supplier.update).not.toHaveBeenCalled();
  });

  it('moves between working stages: satellite, structured history and a real note', async () => {
    const row = fakeSupplierRow({ stage: 'Scouting Event' }); // stageId = 1
    mock.supplier.findUnique.mockResolvedValue(row);
    mock.stage.findUniqueOrThrow.mockResolvedValue({ id: 2, name: 'Parking Lot' });
    mock.supplier.update.mockResolvedValue(row);
    mock.parkingData.upsert.mockResolvedValue({});
    mock.supplierHistoryEntry.create.mockResolvedValue({});
    mock.supplierNote.create.mockResolvedValue({});

    await moveSupplierToStage(asPrisma(mock), 'ps1', 'Parking Lot', NOTE, actor);

    expect(mock.parkingData.upsert).toHaveBeenCalledOnce();
    // stageEnteredAt stamped on the supplier
    expect(mock.supplier.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ stageEnteredAt: expect.any(Date) }) }),
    );
    // history carries the structured from/to stage ids + the note
    expect(mock.supplierHistoryEntry.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: 'Moved from Scouting Event to Parking Lot',
          fromStageId: 1,
          toStageId: 2,
          note: NOTE,
        }),
      }),
    );
    // a real SupplierNote tagged to the DESTINATION stage
    expect(mock.supplierNote.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ text: NOTE, stage: { connect: { name: 'Parking Lot' } } }),
      }),
    );
  });

  it('blocks Parking Lot -> Preliminary Evaluation when the supplier has no DUNS number', async () => {
    // companyInfo stays null (fakeSupplierRow default) — country/manufacturingAddress
    // are populated by the fixture, so DUNS is the only thing missing here. The
    // folio is the native 'SSD-2026-001' default, i.e. NOT exempt: this case is
    // what proves the XL- exemption below didn't relax the gate for everyone.
    mock.supplier.findUnique.mockResolvedValue(fakeSupplierRow({ stage: 'Parking Lot' }));
    await expect(
      moveSupplierToStage(asPrisma(mock), 'ps1', 'Preliminary Evaluation', NOTE, actor),
    ).rejects.toBeInstanceOf(BusinessRuleError);
    expect(mock.supplier.update).not.toHaveBeenCalled();
  });

  it('allows Parking Lot -> Preliminary Evaluation once the external form data is complete', async () => {
    const row = fakeSupplierRow({
      stage: 'Parking Lot',
      companyInfo: { dunsNumber: '123456789' } as never,
    });
    mock.supplier.findUnique.mockResolvedValue(row);
    mock.stage.findUniqueOrThrow.mockResolvedValue({ id: 3, name: 'Preliminary Evaluation' });
    mock.supplier.update.mockResolvedValue(row);
    mock.preliminaryData.upsert.mockResolvedValue({});
    mock.supplierHistoryEntry.create.mockResolvedValue({});
    mock.supplierNote.create.mockResolvedValue({});

    await moveSupplierToStage(asPrisma(mock), 'ps1', 'Preliminary Evaluation', NOTE, actor);

    expect(mock.preliminaryData.upsert).toHaveBeenCalledOnce();
  });

  it('exempts an Excel-migrated (XL-) supplier from the external form data gate', async () => {
    // Same shape as the blocked case above — no companyInfo, so no DUNS — but on
    // an XL- folio. These rows never went through the external form, so the data
    // is captured manually and the gate must not hold them in Parking Lot
    // (domain/supplierOrigin.ts).
    const row = fakeSupplierRow({ stage: 'Parking Lot', folio: 'XL-SSD-2026-0042' });
    mock.supplier.findUnique.mockResolvedValue(row);
    mock.stage.findUniqueOrThrow.mockResolvedValue({ id: 3, name: 'Preliminary Evaluation' });
    mock.supplier.update.mockResolvedValue(row);
    mock.preliminaryData.upsert.mockResolvedValue({});
    mock.supplierHistoryEntry.create.mockResolvedValue({});
    mock.supplierNote.create.mockResolvedValue({});

    await moveSupplierToStage(asPrisma(mock), 'ps1', 'Preliminary Evaluation', NOTE, actor);

    expect(mock.preliminaryData.upsert).toHaveBeenCalledOnce();
  });

  it('seeds the new PreliminaryData row from the profile the external form filled', async () => {
    const row = fakeSupplierRow({
      stage: 'Parking Lot',
      companyInfo: {
        fullName: 'ACME MANUFACTURING S.A. DE C.V.',
        dunsNumber: '123456789',
        companyType: 'Tier 1',
        foundedYear: 1998,
        headquarters: 'Av. Reforma 100, CDMX',
        hqCity: 'Ciudad de México',
        hqCountry: 'Mexico',
        manufacturingCity: 'Celaya',
        generalManager: 'Luis Ramírez',
      } as never,
      technicalInfo: {
        technology: 'CNC Machining',
        machineryType: 'Multi-axis lathes',
        processMethod: 'Turning + milling',
        pressCapacity: '400 ton',
        materials: 'Aluminium, steel',
        complementaryOperations: 'Heat treatment',
        certifications: 'IATF 16949',
        toolingDesign: 'In-house',
        rawMaterialIndex: 'LME Aluminium',
        applications: 'Steering columns',
      } as never,
      commercialInfo: {
        annualRevenue: '120000000 USD',
        productionVolume: '2M pieces/year',
        employees: 450,
        facilities: 3,
        topCustomers: 'GM, Ford',
        footprint: 'North America',
        yearsInMexico: 26,
        market: 'Automotive',
        exportLocalContentPercent: 70,
        exportDestinationCountries: 'USA, Canada',
      } as never,
    });
    mock.supplier.findUnique.mockResolvedValue(row);
    mock.stage.findUniqueOrThrow.mockResolvedValue({ id: 3, name: 'Preliminary Evaluation' });
    mock.supplier.update.mockResolvedValue(row);
    mock.preliminaryData.upsert.mockResolvedValue({});
    mock.supplierHistoryEntry.create.mockResolvedValue({});
    mock.supplierNote.create.mockResolvedValue({});

    await moveSupplierToStage(asPrisma(mock), 'ps1', 'Preliminary Evaluation', NOTE, actor);

    const { create } = mock.preliminaryData.upsert.mock.calls[0][0];
    expect(create).toEqual({
      supplierId: 'ps1',
      startDate: expect.any(String), // todayISO() — untouched by the seed
      companyName: 'ACME MANUFACTURING S.A. DE C.V.',
      dunsNumber: '123456789',
      companyType: 'Tier 1',
      foundedYear: 1998,
      hqAddress: 'Av. Reforma 100, CDMX',
      hqCity: 'Ciudad de México',
      hqCountry: 'Mexico',
      generalManager: 'Luis Ramírez',
      manufacturingCity: 'Celaya',
      // From the Supplier row itself, per fakeSupplierRow's fixture values.
      manufacturingAddress: 'Celaya, GTO',
      manufacturingCountry: 'Mexico',
      commodity: 'Machining',
      buyer: 'Ana García',
      footprint: 'North America',
      yearsInMexico: 26,
      facilities: 3,
      employees: 450,
      annualRevenue: '120000000 USD',
      productionVolume: '2M pieces/year',
      mainTechnology: 'CNC Machining',
      pressCapacity: '400 ton',
      market: 'Automotive',
      topCustomers: 'GM, Ford',
      // Human-readable, not the derived boolean CommercialInfo stores.
      exportCapability: '70% local content, exports to: USA, Canada',
      certifications: 'IATF 16949',
      machineryType: 'Multi-axis lathes',
      processingMethod: 'Turning + milling',
      complementaryOps: 'Heat treatment',
      toolingDesign: 'In-house',
      materials: 'Aluminium, steel',
      rawMaterialIndex: 'LME Aluminium',
      applications: 'Steering columns',
    });
  });

  it('seeds fewer columns from an incomplete profile, and still moves', async () => {
    // Only CompanyInfo exists (the minimum the stage gate demands) — no
    // TechnicalInfo, no CommercialInfo.
    const row = fakeSupplierRow({
      stage: 'Parking Lot',
      companyInfo: { fullName: 'ACME', dunsNumber: '123456789', foundedYear: 0 } as never,
    });
    mock.supplier.findUnique.mockResolvedValue(row);
    mock.stage.findUniqueOrThrow.mockResolvedValue({ id: 3, name: 'Preliminary Evaluation' });
    mock.supplier.update.mockResolvedValue(row);
    mock.preliminaryData.upsert.mockResolvedValue({});
    mock.supplierHistoryEntry.create.mockResolvedValue({});
    mock.supplierNote.create.mockResolvedValue({});

    await moveSupplierToStage(asPrisma(mock), 'ps1', 'Preliminary Evaluation', NOTE, actor);

    expect(mock.supplier.update).toHaveBeenCalledOnce(); // the move still happened
    const { create } = mock.preliminaryData.upsert.mock.calls[0][0];
    expect(create).toEqual({
      supplierId: 'ps1',
      startDate: expect.any(String),
      companyName: 'ACME',
      dunsNumber: '123456789',
      manufacturingAddress: 'Celaya, GTO',
      manufacturingCountry: 'Mexico',
      commodity: 'Machining',
      buyer: 'Ana García',
    });
    // foundedYear: 0 is a placeholder, not an answer — and the columns the two
    // missing profile tables would have filled are absent, not null.
    for (const key of ['foundedYear', 'mainTechnology', 'employees', 'exportCapability']) {
      expect(create).not.toHaveProperty(key);
    }
  });

  it('never re-seeds an existing PreliminaryData row — the update branch stays empty', async () => {
    const row = fakeSupplierRow({
      stage: 'Parking Lot',
      companyInfo: { fullName: 'ACME', dunsNumber: '123456789' } as never,
      commercialInfo: { market: 'Automotive', employees: 450 } as never,
      // GSM already edited this satellite by hand.
      preliminaryStartDate: '2026-01-15',
    });
    mock.supplier.findUnique.mockResolvedValue(row);
    mock.stage.findUniqueOrThrow.mockResolvedValue({ id: 3, name: 'Preliminary Evaluation' });
    mock.supplier.update.mockResolvedValue(row);
    mock.preliminaryData.upsert.mockResolvedValue({});
    mock.supplierHistoryEntry.create.mockResolvedValue({});
    mock.supplierNote.create.mockResolvedValue({});

    await moveSupplierToStage(asPrisma(mock), 'ps1', 'Preliminary Evaluation', NOTE, actor);

    const call = mock.preliminaryData.upsert.mock.calls[0][0];
    // The seed rides on `create` only: an existing row takes the empty `update`,
    // so a hand-typed value can never be written over.
    expect(call.update).toEqual({});
    expect(call.where).toEqual({ supplierId: 'ps1' });
    expect(mock.preliminaryData.update).not.toHaveBeenCalled();
  });

  it('leaves the other stage satellites unseeded', async () => {
    const row = fakeSupplierRow({
      stage: 'Scouting Event',
      companyInfo: { fullName: 'ACME', dunsNumber: '123456789' } as never,
    });
    mock.supplier.findUnique.mockResolvedValue(row);
    mock.stage.findUniqueOrThrow.mockResolvedValue({ id: 2, name: 'Parking Lot' });
    mock.supplier.update.mockResolvedValue(row);
    mock.parkingData.upsert.mockResolvedValue({});
    mock.supplierHistoryEntry.create.mockResolvedValue({});
    mock.supplierNote.create.mockResolvedValue({});

    await moveSupplierToStage(asPrisma(mock), 'ps1', 'Parking Lot', NOTE, actor);

    expect(mock.parkingData.upsert.mock.calls[0][0].create).toEqual({
      supplierId: 'ps1',
      onboardingDate: expect.any(String),
    });
  });
});

describe('blacklist rules', () => {
  let mock: MockPrisma;

  beforeEach(() => {
    mock = createMockPrisma();
  });

  it('rejects blacklisting without a reason', async () => {
    await expect(
      blacklistSupplier(asPrisma(mock), 'ps1', undefined, actor),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      blacklistSupplier(asPrisma(mock), 'ps1', '   ', actor),
    ).rejects.toBeInstanceOf(ValidationError);
    expect(mock.supplier.findUnique).not.toHaveBeenCalled();
  });

  it('rejects a junk reason that used to pass the non-empty check ("na")', async () => {
    await expect(
      blacklistSupplier(asPrisma(mock), 'ps1', 'na', actor),
    ).rejects.toBeInstanceOf(ValidationError);
    expect(mock.supplier.findUnique).not.toHaveBeenCalled();
  });

  it('rejects double-blacklisting', async () => {
    mock.supplier.findUnique.mockResolvedValue(fakeSupplierRow({ status: 'BLACKLISTED' }));
    await expect(
      blacklistSupplier(asPrisma(mock), 'ps1', 'quality issues', actor),
    ).rejects.toBeInstanceOf(BusinessRuleError);
  });

  it('rejects blacklisting a completed supplier', async () => {
    mock.supplier.findUnique.mockResolvedValue(
      fakeSupplierRow({ status: 'COMPLETED', stage: 'Completed' }),
    );
    await expect(
      blacklistSupplier(asPrisma(mock), 'ps1', 'Terminal completed record', actor),
    ).rejects.toBeInstanceOf(BusinessRuleError);
  });

  it('blacklists with reason (entry + status + history)', async () => {
    const row = fakeSupplierRow({ stage: 'Preliminary Evaluation' }); // stageId = 1
    mock.supplier.findUnique.mockResolvedValue(row);
    mock.stage.findUniqueOrThrow.mockResolvedValue({ id: 6, name: 'Blacklisted' });
    mock.supplier.update.mockResolvedValue(row);
    mock.blacklistEntry.create.mockResolvedValue({});
    mock.supplierHistoryEntry.create.mockResolvedValue({});

    await blacklistSupplier(asPrisma(mock), 'ps1', 'Failed the on-site audit', actor);

    expect(mock.supplier.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: { connect: { name: 'BLACKLISTED' } },
          stageEnteredAt: expect.any(Date),
        }),
      }),
    );
    expect(mock.blacklistEntry.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ rejectionReason: 'Failed the on-site audit', rejectedBy: 'Ana García' }),
      }),
    );
    expect(mock.supplierHistoryEntry.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ fromStageId: 1, toStageId: 6 }),
      }),
    );
  });
});

describe('B2B promotion rules (Scouting Event)', () => {
  let mock: MockPrisma;

  beforeEach(() => {
    mock = createMockPrisma();
  });

  it('404s when the supplier does not exist', async () => {
    mock.supplier.findUnique.mockResolvedValue(null);
    await expect(
      promoteToB2B(asPrisma(mock), 'nope', actor),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it('rejects promotion of a non-active supplier', async () => {
    mock.supplier.findUnique.mockResolvedValue(
      fakeSupplierRow({ status: 'BLACKLISTED', stage: 'Scouting Event' }),
    );
    await expect(
      promoteToB2B(asPrisma(mock), 'ps1', actor),
    ).rejects.toBeInstanceOf(BusinessRuleError);
    expect(mock.supplier.update).not.toHaveBeenCalled();
  });

  it('rejects promotion outside Scouting Event', async () => {
    mock.supplier.findUnique.mockResolvedValue(fakeSupplierRow({ stage: 'Parking Lot' }));
    await expect(
      promoteToB2B(asPrisma(mock), 'ps1', actor),
    ).rejects.toBeInstanceOf(BusinessRuleError);
    expect(mock.supplier.update).not.toHaveBeenCalled();
  });

  it('rejects promotion when already in B2B phase', async () => {
    mock.supplier.findUnique.mockResolvedValue(
      fakeSupplierRow({ stage: 'Scouting Event', scoutingPhase: 'B2B' }),
    );
    await expect(
      promoteToB2B(asPrisma(mock), 'ps1', actor),
    ).rejects.toBeInstanceOf(BusinessRuleError);
    expect(mock.supplier.update).not.toHaveBeenCalled();
  });

  it('rejects promotion when scoutingPhase is null', async () => {
    mock.supplier.findUnique.mockResolvedValue(
      fakeSupplierRow({ stage: 'Scouting Event', scoutingPhase: null }),
    );
    await expect(
      promoteToB2B(asPrisma(mock), 'ps1', actor),
    ).rejects.toBeInstanceOf(BusinessRuleError);
    expect(mock.supplier.update).not.toHaveBeenCalled();
  });

  it('promotes an Identified supplier to B2B (update + history, no stage change)', async () => {
    const row = fakeSupplierRow({ stage: 'Scouting Event', scoutingPhase: 'Identified' });
    mock.supplier.findUnique.mockResolvedValue(row);
    mock.supplier.update.mockResolvedValue(row);
    mock.supplierHistoryEntry.create.mockResolvedValue({});

    await promoteToB2B(asPrisma(mock), 'ps1', actor);

    expect(mock.supplier.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ scoutingPhase: 'B2B' }) }),
    );
    // no stage connect — phase change only, stays in Scouting Event
    const updateArg = mock.supplier.update.mock.calls[0][0];
    expect(updateArg.data).not.toHaveProperty('stage');
    expect(mock.supplierHistoryEntry.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ action: 'Promoted to B2B phase within Scouting Event' }),
      }),
    );
  });
});

describe('parking lot sub-status rules', () => {
  let mock: MockPrisma;

  beforeEach(() => {
    mock = createMockPrisma();
  });

  it('rejects an unknown sub-status', async () => {
    await expect(
      setParkingSubStatus(asPrisma(mock), 'ps1', 'Maybe', actor),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it('"No Go" without a reason is rejected before any write', async () => {
    await expect(
      setParkingSubStatus(asPrisma(mock), 'ps1', 'No Go', actor),
    ).rejects.toBeInstanceOf(ValidationError);
    expect(mock.supplier.update).not.toHaveBeenCalled();
  });

  it('sub-status only applies in Parking Lot', async () => {
    mock.supplier.findUnique.mockResolvedValue(fakeSupplierRow({ stage: 'Scouting Event' }));
    await expect(
      setParkingSubStatus(asPrisma(mock), 'ps1', 'On Hold', actor),
    ).rejects.toBeInstanceOf(BusinessRuleError);
  });

  it('"No Go" with reason auto-blacklists the supplier', async () => {
    const row = fakeSupplierRow({ stage: 'Parking Lot' });
    mock.supplier.findUnique.mockResolvedValue(row);
    mock.stage.findUniqueOrThrow.mockResolvedValue({ id: 6, name: 'Blacklisted' });
    mock.supplier.update.mockResolvedValue(row);
    mock.parkingData.upsert.mockResolvedValue({});
    mock.supplierHistoryEntry.create.mockResolvedValue({});
    mock.blacklistEntry.create.mockResolvedValue({});

    await setParkingSubStatus(asPrisma(mock), 'ps1', 'No Go', actor, 'Not competitive enough');

    expect(mock.blacklistEntry.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ rejectionReason: 'Not competitive enough' }),
      }),
    );
    expect(mock.supplier.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: { connect: { name: 'BLACKLISTED' } } }),
      }),
    );
  });

  it('"Go" does not blacklist', async () => {
    const row = fakeSupplierRow({ stage: 'Parking Lot' });
    mock.supplier.findUnique.mockResolvedValue(row);
    mock.supplier.update.mockResolvedValue(row);
    mock.parkingData.upsert.mockResolvedValue({});
    mock.supplierHistoryEntry.create.mockResolvedValue({});

    await setParkingSubStatus(asPrisma(mock), 'ps1', 'Go', actor);

    expect(mock.blacklistEntry.create).not.toHaveBeenCalled();
  });
});

describe('delete rules', () => {
  let mock: MockPrisma;

  beforeEach(() => {
    mock = createMockPrisma();
  });

  it('allows hard delete only in Scouting Event', async () => {
    mock.supplier.findUnique.mockResolvedValue(fakeSupplierRow({ stage: 'Scouting Event' }));
    mock.supplier.delete.mockResolvedValue({});
    await deleteSupplier(asPrisma(mock), 'ps1');
    expect(mock.supplier.delete).toHaveBeenCalledOnce();
  });

  it('rejects delete in any later stage', async () => {
    for (const stage of ['Parking Lot', 'Preliminary Evaluation', 'Supplier Evaluation', 'Intelex Handoff']) {
      mock = createMockPrisma();
      mock.supplier.findUnique.mockResolvedValue(fakeSupplierRow({ stage }));
      await expect(deleteSupplier(asPrisma(mock), 'ps1')).rejects.toBeInstanceOf(BusinessRuleError);
      expect(mock.supplier.delete).not.toHaveBeenCalled();
    }
  });

  it('rejects delete of blacklisted suppliers (even at Scouting Event stage)', async () => {
    mock.supplier.findUnique.mockResolvedValue(
      fakeSupplierRow({ stage: 'Scouting Event', status: 'BLACKLISTED' }),
    );
    await expect(deleteSupplier(asPrisma(mock), 'ps1')).rejects.toBeInstanceOf(BusinessRuleError);
  });
});

describe('external form data gate', () => {
  // The check itself, with no service around it: an XL- folio is complete by
  // exemption even with every field it would normally read left empty, and says
  // so through `exempt` rather than by pretending the data is there.
  it('exempts an XL- folio outright, without reading a single field', () => {
    expect(
      hasExternalFormData({
        folio: 'XL-SSD-2026-0042',
        companyInfo: null,
        parkingData: null,
        country: '',
        manufacturingAddress: '',
      }),
    ).toEqual({ complete: true, missing: [], exempt: true });
  });

  it('still names every missing field on a native SSD- folio', () => {
    expect(
      hasExternalFormData({
        folio: 'SSD-2026-001',
        companyInfo: null,
        parkingData: null,
        country: '   ',
        manufacturingAddress: null,
      }),
    ).toEqual({
      complete: false,
      missing: ['DUNS number', 'Manufacturing country', 'Manufacturing address'],
      exempt: false,
    });
  });
});

// ── The stage-advance notification names its DESTINATION ────────────────────
// The panel paints each notification with its stage's own colour/icon (the
// frontend's TRACKER_STAGE_CONFIG), so a move has to report WHERE the supplier
// landed, not merely that it moved: one generic 'stage_advanced' could only ever
// say "the tracker", which is the one thing the reader already knows.
describe('stage-advance notification category', () => {
  let mock: MockPrisma;

  beforeEach(() => {
    mock = createMockPrisma();
    // notifyTeam returns before writing anything when the audience is empty.
    mock.user.findMany.mockResolvedValue([{ id: 'u-other' }]);
  });

  /** The category on the single fan-out the move is allowed to issue. */
  function notifiedCategory(): string {
    expect(mock.notification.createMany).toHaveBeenCalledTimes(1);
    const rows = mock.notification.createMany.mock.calls[0][0].data as Array<{ category: string }>;
    return rows[0].category;
  }

  // Every destination `moveSupplierToStage` can actually reach. Backward moves
  // are rejected and a supplier is never "already in" its own stage, so
  // 'Scouting Event' — index 0 — is unreachable as a destination; it is covered
  // by the direct helper case below instead.
  const destinations: Array<[string, string, string]> = [
    ['Scouting Event', 'Parking Lot', 'stage_advanced_parking'],
    ['Parking Lot', 'Preliminary Evaluation', 'stage_advanced_preliminary'],
    ['Preliminary Evaluation', 'Supplier Evaluation', 'stage_advanced_supplier_eval'],
    ['Supplier Evaluation', 'Intelex Handoff', 'stage_advanced_intelex'],
    ['Intelex Handoff', 'Completed', 'stage_advanced_completed'],
  ];

  for (const [from, to, category] of destinations) {
    it(`${from} -> ${to} notifies as ${category}`, async () => {
      // The DUNS number is only needed by the Preliminary Evaluation gate; it is
      // harmless on the other four.
      const row = fakeSupplierRow({
        stage: from,
        companyInfo: { dunsNumber: '123456789' } as never,
      });
      // A fully-complete Intelex Handoff is only needed by the final close to Completed.
      (row as unknown as { intelexData: unknown }).intelexData = { ...COMPLETE_INTELEX_DATA };
      mock.supplier.findUnique.mockResolvedValue(row);
      mock.stage.findUniqueOrThrow.mockResolvedValue({ id: 9, name: to });
      mock.supplier.update.mockResolvedValue(row);
      mock.parkingData.upsert.mockResolvedValue({});
      mock.preliminaryData.upsert.mockResolvedValue({});
      mock.supplierEvalData.upsert.mockResolvedValue({});
      mock.intelexData.upsert.mockResolvedValue({});
      mock.completionEntry.create.mockResolvedValue({});
      mock.supplierHistoryEntry.create.mockResolvedValue({});
      mock.supplierNote.create.mockResolvedValue({});

      await moveSupplierToStage(asPrisma(mock), 'ps1', to, NOTE, actor);

      expect(notifiedCategory()).toBe(category);
    });
  }

  it('maps the sixth destination, Scouting Event, even though no move reaches it', () => {
    // Kept mapped so the board's first column is never the one stage without a
    // category — and so a future backward/re-entry move cannot silently land on
    // the fallback.
    expect(categoryForStageAdvance('Scouting Event')).toBe('stage_advanced_scouting');
  });

  it('blacklisting is not a stage advance — it keeps its own flat category', async () => {
    const row = fakeSupplierRow({ stage: 'Parking Lot' });
    mock.supplier.findUnique.mockResolvedValue(row);
    mock.stage.findUniqueOrThrow.mockResolvedValue({ id: 6, name: 'Blacklisted' });
    mock.supplier.update.mockResolvedValue(row);
    mock.blacklistEntry.create.mockResolvedValue({});
    mock.supplierHistoryEntry.create.mockResolvedValue({});
    mock.supplierNote.create.mockResolvedValue({});

    await blacklistSupplier(asPrisma(mock), 'ps1', 'Duplicated with an existing supplier', actor);

    expect(notifiedCategory()).toBe('blacklisted');
  });
});
