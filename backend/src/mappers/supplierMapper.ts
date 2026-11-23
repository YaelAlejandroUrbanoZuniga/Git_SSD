import { Prisma } from '@prisma/client';
import { hasExternalFormData } from '../domain/externalFormGate';
import { isExcelMigrated } from '../domain/supplierOrigin';
import { deriveIntelexTabFlags } from '../domain/intelexLevels';

// Relations every supplier read loads in full: catalogs, the 1:1 stage
// satellites and the event links. Shared so the list and detail includes can't
// drift apart.
const supplierCoreInclude = {
  commodity: true,
  status: true,
  stage: true,
  productCategory: true,
  sla: true,
  globalSla: true,
  subStatus: true,
  scoutingData: true,
  parkingData: { include: { subStatus: true } },
  preliminaryData: { include: { immexStatus: true } },
  supplierEvalData: true,
  intelexData: true,
  blacklistEntry: true,
  completionEntry: true,
  eventEntries: { include: { event: { select: { id: true, name: true } } } },
} satisfies Prisma.SupplierInclude;

/**
 * Include for LIST reads (tracker boards, Suppliers list, Completed/Blacklisted,
 * Visuals, Home, Strategy, Strategy drilldown).
 *
 * Only what the list screens read (field audit: backend/README.md):
 *  - no documents, notes, history, parts, nor CommercialInfo (+ its two
 *    catalogs) — no list screen reads them;
 *  - prelimParts narrowed to the first part number (tracker card "PN:" line and
 *    the completion %);
 *  - CompanyInfo / TechnicalInfo narrowed to the fields the completion % reads.
 * Prisma issues one sequential query per relation (plus one per nested
 * catalog), so each relation dropped is a round trip to the remote SQL Server
 * saved. Omitted fields are absent from the list DTO — never defaulted or sent
 * as empty arrays, which would read as "no notes" — and screens that need them
 * load the detail.
 */
export const supplierListInclude = {
  ...supplierCoreInclude,
  companyInfo: { select: { dunsNumber: true, website: true, phone: true, contactEmail: true } },
  technicalInfo: { select: { certifications: true } },
  prelimParts: { select: { partNumber: true }, orderBy: { id: 'asc' }, take: 1 },
} satisfies Prisma.SupplierInclude;

/**
 * Full include for single-supplier reads (findUnique paths and every write that
 * returns the supplier): rebuilds the complete flat TrackerSupplier.
 */
export const supplierInclude = {
  ...supplierCoreInclude,
  companyInfo: true,
  technicalInfo: true,
  commercialInfo: { include: { immexStatus: true, confidenceLevel: true } },
  documents: true,
  notes: { include: { stage: true }, orderBy: { createdAt: 'asc' } },
  history: { orderBy: { id: 'asc' } },
  parts: { include: { confidenceLevel: true } },
  // Same order as the list include, so "first part" is the same row on the
  // tracker card and in the detail.
  prelimParts: { include: { confidenceLevel: true }, orderBy: { id: 'asc' } },
} satisfies Prisma.SupplierInclude;

export type SupplierWithRelations = Prisma.SupplierGetPayload<{
  include: typeof supplierInclude;
}>;

/** A list row. Every `SupplierWithRelations` is also a valid `SupplierListRow`. */
export type SupplierListRow = Prisma.SupplierGetPayload<{
  include: typeof supplierListInclude;
}>;

/** Wire fields on the detail DTO that the list DTO omits (frontend `SupplierListItem`). */
export const LIST_OMITTED_FIELDS = [
  // 1:N relations
  'documents', 'parts', 'history', 'notes', 'prelim_parts',
  // CompanyInfo, beyond dunsNumber/website/phone/contactEmail
  'fullName', 'taxIdNumber', 'recommendedBy', 'recommenderDept', 'companyType', 'foundedYear',
  'headquarters', 'contactName', 'hqCity', 'hqCountry', 'manufacturingCity', 'generalManager',
  'firstContactWithNexteer',
  // TechnicalInfo, beyond certifications
  'technology', 'machineryType', 'processMethod', 'pressCapacity', 'materials',
  'complementaryOperations', 'safetyCritical', 'safetyExperience', 'knowsCQIs', 'toolingDesign',
  'rawMaterialIndex', 'applications',
  // CommercialInfo (all of it)
  'annualRevenue', 'productionVolume', 'employees', 'facilities', 'topCustomers', 'immexStatus',
  'exportCapability', 'footprint', 'yearsInMexico', 'market', 'businessSector', 'automotivePercent',
  'exportLocalContentPercent', 'exportDestinationCountries', 'strengths', 'weaknesses',
  'observations', 'recommendations', 'priority', 'primaryDriver', 'confidenceLevel',
] as const;

/**
 * List wire shape: the detail DTO minus LIST_OMITTED_FIELDS. Every other field
 * is computed exactly as on the detail, so a list item and the detail agree.
 */
export function toSupplierListDTO(s: SupplierListRow): Record<string, unknown> {
  const sc = s.scoutingData;
  const pk = s.parkingData;
  const pre = s.preliminaryData;
  const se = s.supplierEvalData;
  const ix = s.intelexData;

  const dto: Record<string, unknown> = {
    id: s.id,
    folio: s.folio,
    name: s.name,
    // Blacklisted rows surface their origin stage (stageBeforeExit).
    stage: s.stage.name === 'Blacklisted' ? (s.stageBeforeExit ?? s.stage.name) : s.stage.name,
    scoutingPhase: s.scoutingPhase,
    entrySource: s.entrySource,
    commodity: s.commodity.name,
    productCategory: s.productCategory.name,
    productType: s.productType,
    country: s.country,
    manufacturingAddress: s.manufacturingAddress,
    buyer: s.buyer,
    scoutingInput: s.scoutingInput,
    daysInStage: s.daysInStage,
    daysSinceParkingLot: s.daysSinceParkingLot,
    docsPercent: s.docsPercent,
    sla: s.sla.name,
    globalSla: s.globalSla?.name ?? null,
    subStatus: s.subStatus?.name ?? null,
    // Computed, not stored: same rule trackerService.moveSupplierToStage gates
    // Parking Lot → Preliminary Evaluation with (domain/externalFormGate.ts).
    // Exposed here — rather than duplicated as frontend field-emptiness checks —
    // so the Parking Lot board's "missing form data" indicator can't drift from
    // the actual gate. It is `true` by exemption too, not only when the three
    // fields are filled: `isExcelMigrated` below is what tells "the data is
    // complete" apart from "this supplier was never asked for it".
    hasExternalFormData: hasExternalFormData(s).complete,
    // Origin flag, derived from the folio prefix (domain/supplierOrigin.ts) so
    // the frontend never parses the folio itself.
    isExcelMigrated: isExcelMigrated(s.folio),
    // Scouting events this supplier is linked to (T_Event_SupplierEntry), so the
    // Tracker's Scouting Event stage can filter by event. Sorted by name.
    events: s.eventEntries
      .map(e => ({ id: e.event.id, name: e.event.name }))
      .sort((a, b) => a.name.localeCompare(b.name)),

    // Only the CompanyInfo/TechnicalInfo fields the list include selects — the
    // ones the Scouting Event completion % reads (dunsNumber also feeds
    // hasExternalFormData above). The rest of the profile, and all of
    // CommercialInfo, is detail-only: see toSupplierDTO.
    dunsNumber: s.companyInfo?.dunsNumber ?? '',
    website: s.companyInfo?.website ?? '',
    phone: s.companyInfo?.phone ?? '',
    contactEmail: s.companyInfo?.contactEmail ?? '',
    certifications: s.technicalInfo?.certifications ?? '',

    preEvalStartDate: s.preEvalStartDate,
    initialQuoteSubmitted: s.initialQuoteSubmitted,
    qadPrice: s.qadPrice,
    savingExpected: s.savingExpected,
    tooling: s.tooling,
    selectedForDevelopment: s.selectedForDevelopment,
    investigateRecordNumber: s.investigateRecordNumber,
    intelexDate: s.intelexDate,

    scoutingTabsCompleted: {
      scoutingEvent: sc?.tabScoutingEvent ?? false,
      supplierInfo: sc?.tabSupplierInfo ?? false,
      attendees: sc?.tabAttendees ?? false,
      agenda: sc?.tabAgenda ?? false,
      nextStep: sc?.tabNextStep ?? false,
    },
    b2bStatus: sc?.b2bStatus ?? null,
    b2bWhoAttends: sc?.b2bWhoAttends ?? null,
    b2bManager: sc?.b2bManager ?? null,
    b2bBuyer: sc?.b2bBuyer ?? null,
    b2bComments: sc?.b2bComments ?? null,
    agendaStatus: sc?.agendaStatus ?? null,
    agendaTeamsLink: sc?.agendaTeamsLink ?? null,
    agendaScheduledDate: sc?.agendaScheduledDate ?? null,
    agendaTimezone: sc?.agendaTimezone ?? null,
    agendaStand: sc?.agendaStand ?? null,
    agendaStartTime: sc?.agendaStartTime ?? null,
    agendaEndTime: sc?.agendaEndTime ?? null,
    agendaDuration: sc?.agendaDuration ?? null,
    selectedForParking: sc?.selectedForParking ?? null,
    selectionReason: sc?.selectionReason ?? null,

    parkingOnboardingDate: pk?.onboardingDate ?? null,
    parkingTimeless: pk?.timeless ?? false,
    parkingDateToMovePreliminary: pk?.dateToMovePreliminary ?? null,
    parkingScoutingInput: pk?.scoutingInput ?? null,
    parkingSubStatus: pk?.subStatus?.name ?? null,
    parkingIsRecommendation: pk?.isRecommendation ?? false,
    parkingBuyer: pk?.buyer ?? null,
    parkingCompanyName: pk?.companyName ?? null,
    parkingB2BMeeting: pk?.b2bMeeting ?? null,
    parkingName1: pk?.name1 ?? null,
    parkingWebsite: pk?.website ?? null,
    parkingEmail1: pk?.email1 ?? null,
    parkingPhone: pk?.phone ?? null,
    parkingCommodity: pk?.commodity ?? null,
    parkingProductType: pk?.productType ?? null,
    parkingManufacturingCountry: pk?.manufacturingCountry ?? null,
    parkingManufacturingAddress: pk?.manufacturingAddress ?? null,
    parkingAdditionalComments: pk?.additionalComments ?? null,
    parkingTabsCompleted:
      pk?.hasTabs
        ? { overview: pk.tabOverview, contact: pk.tabContact, details: pk.tabDetails }
        : null,

    preliminaryTabsCompleted:
      pre?.hasTabs
        ? { overview: pre.tabOverview, capabilities: pre.tabCapabilities }
        : null,

    // Visit is a Supplier Evaluation tab; its flag and its prelim_visit*/
    // strengths/… data columns both live on SupplierEvalData.
    supplierEvalTabsCompleted:
      se?.hasTabs
        ? { competitiveness: se.tabCompetitiveness, fundamentals: se.tabFundamentals, visit: se.tabVisit }
        : null,

    // Derived from the stored dates (domain/intelexLevels.deriveIntelexTabFlags),
    // never read straight off TabRecord/TabTimeline/TabEfficiency — those columns
    // can lag (a client write, imported data) and would show a ✓ the data does
    // not support. `hasTabs` only gates null (never touched) vs. an object.
    intelexTabsCompleted: ix?.hasTabs ? deriveIntelexTabFlags(ix) : null,
    intelexSaved: ix?.saved ?? false,
    // Explicit Intelex sub-status (Investigate…L4/Completed). Derived and
    // persisted by the backend from the captured "Real" dates; read-only wire
    // field. Defaults to 'Investigate' when the satellite doesn't exist yet.
    intelex_currentLevel: ix?.currentLevel ?? 'Investigate',
    intelex_recordCreationDate: ix?.recordCreationDate ?? null,
    intelex_investigateRecordNumber: ix?.investigateRecordNumber ?? null,
    intelex_investigateExpected: ix?.investigateExpected ?? null,
    intelex_investigateReal: ix?.investigateReal ?? null,
    intelex_l0Expected: ix?.l0Expected ?? null,
    intelex_l0Real: ix?.l0Real ?? null,
    intelex_l1Expected: ix?.l1Expected ?? null,
    intelex_l1Real: ix?.l1Real ?? null,
    intelex_l2Expected: ix?.l2Expected ?? null,
    intelex_l2Real: ix?.l2Real ?? null,
    intelex_l3Expected: ix?.l3Expected ?? null,
    intelex_l3Real: ix?.l3Real ?? null,
    intelex_l4Expected: ix?.l4Expected ?? null,
    intelex_l4Real: ix?.l4Real ?? null,
    // Punctuality per level plus their average, all derived and persisted by the
    // backend from the Expected/Real pairs (domain/intelexEfficiency.ts) —
    // read-only wire fields, like intelex_currentLevel above.
    intelex_efficiencyL0: ix?.efficiencyL0 ?? null,
    intelex_efficiencyL1: ix?.efficiencyL1 ?? null,
    intelex_efficiencyL2: ix?.efficiencyL2 ?? null,
    intelex_efficiencyL3: ix?.efficiencyL3 ?? null,
    intelex_efficiencyL4: ix?.efficiencyL4 ?? null,
    intelex_efficiencyGlobal: ix?.efficiencyGlobal ?? null,

    prelim_startDate: pre?.startDate ?? null,
    prelim_priority: pre?.priority ?? null,
    prelim_scoutingInput: pre?.scoutingInput ?? null,
    prelim_buyer: pre?.buyer ?? null,
    prelim_commodity: pre?.commodity ?? null,
    prelim_primaryDriver: pre?.primaryDriver ?? null,
    prelim_ssdLeader: pre?.ssdLeader ?? null,
    prelim_sdeLeader: pre?.sdeLeader ?? null,
    prelim_companyName: pre?.companyName ?? null,
    prelim_dunsNumber: pre?.dunsNumber ?? null,
    prelim_hqAddress: pre?.hqAddress ?? null,
    prelim_hqCity: pre?.hqCity ?? null,
    prelim_hqCountry: pre?.hqCountry ?? null,
    prelim_manufacturingAddress: pre?.manufacturingAddress ?? null,
    prelim_manufacturingCity: pre?.manufacturingCity ?? null,
    prelim_manufacturingCountry: pre?.manufacturingCountry ?? null,
    prelim_companyType: pre?.companyType ?? null,
    prelim_foundedYear: pre?.foundedYear ?? null,
    prelim_footprint: pre?.footprint ?? null,
    prelim_yearsInMexico: pre?.yearsInMexico ?? null,
    prelim_facilities: pre?.facilities ?? null,
    prelim_employees: pre?.employees ?? null,
    prelim_annualRevenue: pre?.annualRevenue ?? null,
    prelim_productionVolume: pre?.productionVolume ?? null,
    prelim_mainTechnology: pre?.mainTechnology ?? null,
    prelim_pressCapacity: pre?.pressCapacity ?? null,
    prelim_generalManager: pre?.generalManager ?? null,
    prelim_market: pre?.market ?? null,
    prelim_topCustomers: pre?.topCustomers ?? null,
    prelim_exportCapability: pre?.exportCapability ?? null,
    prelim_certifications: pre?.certifications ?? null,
    prelim_hasIMMEX: pre?.immexStatus?.name ?? null,
    prelim_planToGetIMMEX: pre?.planToGetIMMEX ?? null,
    prelim_machineryType: pre?.machineryType ?? null,
    prelim_processingMethod: pre?.processingMethod ?? null,
    prelim_complementaryOps: pre?.complementaryOps ?? null,
    prelim_toolingDesign: pre?.toolingDesign ?? null,
    prelim_materials: pre?.materials ?? null,
    prelim_rawMaterialIndex: pre?.rawMaterialIndex ?? null,
    prelim_applications: pre?.applications ?? null,

    // Competitiveness summary, on both DTOs: the one source for the tracker
    // card's "PN:" line and the Supplier Evaluation completion %, so neither
    // needs the full part list. `prelim_firstPartNumber` is null iff no parts.
    prelim_hasParts: s.prelimParts.length > 0,
    prelim_firstPartNumber: s.prelimParts[0]?.partNumber ?? null,
    prelim_rfqReceived: se?.rfqReceived ?? null,
    prelim_ndaSigned: se?.ndaSigned ?? null,
    prelim_tcsSigned: se?.tcsSigned ?? null,
    prelim_ttcsSigned: se?.ttcsSigned ?? null,
    prelim_nsrSigned: se?.nsrSigned ?? null,
    prelim_sdaSigned: se?.sdaSigned ?? null,
    prelim_costModel: se?.costModel ?? null,
    prelim_visitDatePlanned: se?.visitDatePlanned ?? null,
    prelim_visitDateCompleted: se?.visitDateCompleted ?? null,
    prelim_visitParticipants: se?.visitParticipants ?? null,
    prelim_strengths: se?.strengths ?? null,
    prelim_weaknesses: se?.weaknesses ?? null,
    prelim_observations: se?.observations ?? null,
    prelim_recommendations: se?.recommendations ?? null,

    onboardingDate: s.onboardingDate,
    // Real "entered current stage" instant (set on create/move/blacklist for all
    // 5 active stages). Nullable: seeded demo rows past Parking Lot may lack it.
    stageEnteredAt: s.stageEnteredAt ? s.stageEnteredAt.toISOString() : null,
  };

  if (s.blacklistEntry) {
    dto.rejectedBy = s.blacklistEntry.rejectedBy;
    dto.rejectionDate = s.blacklistEntry.rejectionDate;
    dto.rejectionReason = s.blacklistEntry.rejectionReason;
  }
  if (s.completionEntry) {
    dto.completedDate = s.completionEntry.completedDate;
    dto.completedBy = s.completionEntry.completedBy;
  }
  return dto;
}

/** Full flat TrackerSupplier wire shape (mirrors frontend types): list DTO + the heavy relations. */
export function toSupplierDTO(s: SupplierWithRelations): Record<string, unknown> {
  return {
    ...toSupplierListDTO(s),

    // Full company / technical / commercial profile (the list DTO carries only
    // the five fields the completion % needs).
    fullName: s.companyInfo?.fullName ?? s.name,
    dunsNumber: s.companyInfo?.dunsNumber ?? '',
    taxIdNumber: s.companyInfo?.taxIdNumber ?? null,
    recommendedBy: s.companyInfo?.recommendedBy ?? null,
    recommenderDept: s.companyInfo?.recommenderDept ?? null,
    companyType: s.companyInfo?.companyType ?? '',
    foundedYear: s.companyInfo?.foundedYear ?? 0,
    headquarters: s.companyInfo?.headquarters ?? '',
    website: s.companyInfo?.website ?? '',
    phone: s.companyInfo?.phone ?? '',
    contactEmail: s.companyInfo?.contactEmail ?? '',
    contactName: s.companyInfo?.contactName ?? '',
    // The external-Form answers added 2026-08-24. Null, not '', on every one of
    // them: these columns are nullable and never backfilled, so "never asked" is
    // a real state and has to stay distinguishable from an empty answer.
    hqCity: s.companyInfo?.hqCity ?? null,
    hqCountry: s.companyInfo?.hqCountry ?? null,
    manufacturingCity: s.companyInfo?.manufacturingCity ?? null,
    generalManager: s.companyInfo?.generalManager ?? null,
    firstContactWithNexteer: s.companyInfo?.firstContactWithNexteer ?? null,

    technology: s.technicalInfo?.technology ?? '',
    machineryType: s.technicalInfo?.machineryType ?? '',
    processMethod: s.technicalInfo?.processMethod ?? '',
    pressCapacity: s.technicalInfo?.pressCapacity ?? '',
    materials: s.technicalInfo?.materials ?? '',
    complementaryOperations: s.technicalInfo?.complementaryOperations ?? null,
    safetyCritical: s.technicalInfo?.safetyCritical ?? false,
    safetyExperience: s.technicalInfo?.safetyExperience ?? false,
    certifications: s.technicalInfo?.certifications ?? '',
    knowsCQIs: s.technicalInfo?.knowsCQIs ?? false,
    toolingDesign: s.technicalInfo?.toolingDesign ?? null,
    rawMaterialIndex: s.technicalInfo?.rawMaterialIndex ?? null,
    applications: s.technicalInfo?.applications ?? null,

    annualRevenue: s.commercialInfo?.annualRevenue ?? '',
    productionVolume: s.commercialInfo?.productionVolume ?? '',
    employees: s.commercialInfo?.employees ?? 0,
    facilities: s.commercialInfo?.facilities ?? 0,
    topCustomers: s.commercialInfo?.topCustomers ?? '',
    // The ImmexStatus catalog name as stored ('Yes' | 'No' | 'In Plan'), not a
    // reconstructed flag pair: Q34 is one question and travels as one value in
    // both directions. `null` when the supplier has no CommercialInfo row yet.
    immexStatus: s.commercialInfo?.immexStatus?.name ?? null,
    // exportCapability stored as 'true'/'false' string; frontend contract is boolean.
    // Unchanged on the wire on purpose: the two granular export answers below are
    // additive, and the frontend still reads this boolean.
    exportCapability: s.commercialInfo?.exportCapability === 'true',
    footprint: s.commercialInfo?.footprint ?? null,
    yearsInMexico: s.commercialInfo?.yearsInMexico ?? null,
    market: s.commercialInfo?.market ?? null,
    businessSector: s.commercialInfo?.businessSector ?? null,
    automotivePercent: s.commercialInfo?.automotivePercent ?? null,
    exportLocalContentPercent: s.commercialInfo?.exportLocalContentPercent ?? null,
    exportDestinationCountries: s.commercialInfo?.exportDestinationCountries ?? null,

    strengths: s.commercialInfo?.strengths ?? '',
    weaknesses: s.commercialInfo?.weaknesses ?? '',
    observations: s.commercialInfo?.observations ?? '',
    recommendations: s.commercialInfo?.recommendations ?? '',
    priority: s.commercialInfo?.priority ?? 2,
    primaryDriver: s.commercialInfo?.primaryDriver ?? '',
    confidenceLevel: s.commercialInfo?.confidenceLevel?.label ?? 'Medium',


    documents: s.documents.map(d => ({
      name: d.name,
      status: d.status,
      ...(d.date != null ? { date: d.date } : {}),
      ...(d.link != null ? { link: d.link } : {}),
    })),

    parts: s.parts.map(p => ({
      partNumber: p.partNumber,
      partDescription: p.partDescription,
      pl: p.pl,
      peakVolume: p.peakVolume,
      program: p.program,
      eop: p.eop,
      targetPrice: p.targetPrice,
      rfqPrice: p.rfqPrice,
      // top-level parts expose the label ('High'/'Medium'/'Low')
      confidence: p.confidenceLevel.label,
    })),

    history: s.history.map(h => ({
      date: h.date,
      action: h.action,
      user: h.user,
      role: h.role,
      ...(h.note != null ? { note: h.note } : {}),
    })),

    notes: s.notes.map(n => ({
      id: n.id,
      text: n.text,
      author: n.author,
      // Author identity — what the UI checks to decide whether to offer edit/
      // delete, so it must agree with notesService.isNoteOwner (null ⇒ the
      // display name is the fallback).
      authorId: n.authorId,
      role: n.role,
      date: n.date,
      stage: n.stage.name,
    })),

    prelim_parts: s.prelimParts.map(p => ({
      partNumber: p.partNumber,
      partDescription: p.partDescription,
      pl: p.pl,
      annualPeakVolume: p.annualPeakVolume,
      program: p.program,
      eop: p.eop,
      initialQuote: p.initialQuote,
      qadPrice: p.qadPrice,
      delta: p.delta,
      tooling: p.tooling,
      savingExpected: p.savingExpected,
      // prelim parts expose the short code ('H'/'M'/'L'), nullable
      confidence: p.confidenceLevel?.code ?? null,
      cost: p.cost ?? null,
    })),
  };
}
