// Shared shape of the Visuals downloads — the header "Export report" and each
// card's own download. `pages/Dashboard.tsx` assembles one `VisualsReport` from
// the same period- and card-filtered arrays that feed its charts, and the two
// writers (`visualsReportExcel.ts`, `visualsReportPdf.ts`) only format it —
// neither recomputes a figure, so both files always match the screen. A
// single-card export is the same report with one `ReportSectionKey` picked out.
// This module is deliberately library-free: it is imported statically, while
// `exceljs` / `jspdf` are loaded on demand inside the writers.

import { needBand } from './strategy-helpers';
import { PENDING_GSM_COMMODITY } from '../constants/catalogs';

/** The page-wide Period as the user sees it: option label + rendered range. */
export interface ReportPeriod { label: string; display: string }

/** One active card filter, e.g. `{ label: 'Buyer', value: 'Itzel Campos' }`. */
export interface ReportFilter { label: string; value: string }

/**
 * What produced one section's numbers: the card's active filters as data, and
 * the sentence every export prints above that section's chart/table.
 */
export interface SectionScope {
  filters: ReportFilter[];
  /** 'Period: This year (1 Jan – 25 Sep 2026) · Commodity: Stampings · Buyer: Itzel Campos'. */
  summary: string;
  /** Extra caveat printed under the summary (Strategy: "Need" ignores the period). */
  note?: string;
}

/** Builds a `SectionScope`; with no card filters the sentence ends in 'No filters applied'. */
export function describeScope(period: ReportPeriod, filters: ReportFilter[], note?: string): SectionScope {
  const parts = filters.length > 0 ? filters.map(f => `${f.label}: ${f.value}`) : ['No filters applied'];
  return { filters, summary: [`Period: ${period.label} (${period.display})`, ...parts].join(' · '), ...(note ? { note } : {}) };
}

export interface ReportStage { name: string; count: number; color: string }
export interface ReportCommodity { name: string; value: number; color: string }
export interface ReportCountry { name: string; count: number }
export interface ReportEventStatus { name: string; value: number; color: string }
export interface ReportConversion { name: string; evaluated: number; included: number; pct: number }

/**
 * One row of "Strategy - High Potential Suppliers (Preliminary)". `kind` says
 * how the row reads: `target` is a commodity with a 2026 need (a progress
 * bar), and `pending` the "TBD -- Pending GSM" bucket — suppliers awaiting a
 * commodity, never a strategy target. Commodities without a 2026 need are not
 * rows.
 */
export interface ReportPotentialRow {
  commodity: string;
  kind: 'target' | 'pending';
  /** 2026 need; 0 for `pending`. */
  need: number;
  /** 2027 need, or null while that year is undefined (always null for `pending`). */
  need2027: number | null;
  /** Suppliers in Preliminary Evaluation or Supplier Evaluation (`isHighPotentialSupplier`). Drives the bar. */
  total: number;
  /** Suppliers still missing for the 2026 need (`need − total`); null once met, and for `pending`. */
  remaining: number | null;
  /** `needBand` colour for `target` rows, the neutral grey for `pending`. */
  color: string;
}

/**
 * One row of "Strategy - Suppliers Investigate to L4". Same `kind`/`pending`
 * convention as `ReportPotentialRow`, but the bar, band and Remaining are
 * driven by `achieved`, not by every supplier in the Intelex pipeline.
 */
export interface ReportInvestigateRow {
  commodity: string;
  kind: 'target' | 'pending';
  /** 2026 need; 0 for `pending`. */
  need: number;
  /** 2027 need, or null while that year is undefined (always null for `pending`). */
  need2027: number | null;
  /** Suppliers in Intelex Handoff or Completed (`isInIntelexPipeline`) — context only, drives nothing. */
  inIntelex: number;
  /** The `isAchievedSupplier` subset of `inIntelex` (Completed, or sequence-aware level at/past L3). Drives the bar. */
  achieved: number;
  /** Suppliers still missing for the 2026 need (`need − achieved`); null once met, and for `pending`. */
  remaining: number | null;
  /** `needBand` colour for `target` rows, the neutral grey for `pending`. */
  color: string;
}

/**
 * A `target` row's whole-number % of `need` — floored while short, so a
 * nearly-met need never reads "100%" next to "1 left"; uncapped past 100.
 * `count` is whichever figure drives that card's bar (`ReportPotentialRow.total`
 * or `ReportInvestigateRow.achieved`).
 */
export function progressPercent(count: number, need: number): number {
  const pct = (count / need) * 100;
  return count < need ? Math.floor(pct) : Math.round(pct);
}

/** Plain-text reading of a strategy row, for the exports where the bar colour is lost. */
export function progressStatus(kind: 'target' | 'pending', count: number, need: number): string {
  if (kind === 'pending') return 'Awaiting commodity assignment (not a strategy target)';
  switch (needBand(need, count)) {
    case 'met': return count > need ? `Met (+${count - need} over)` : 'Met';
    case 'close': return 'Close (70–99%)';
    default: return 'Behind (under 70%)';
  }
}
export interface ReportBuyerGroup {
  stage: string;
  color: string;
  total: number;
  rows: { buyer: string; count: number }[];
}
export interface ReportSupplier {
  folio: string;
  name: string;
  stage: string;
  commodity: string;
  country: string;
  buyer: string;
  /** 'YYYY-MM-DD' — always a valid date: undated suppliers never enter a period. */
  onboardingDate: string;
}

export interface VisualsReport {
  /** Period option label, e.g. 'This year' or 'Custom range'. */
  periodLabel: string;
  /** Inclusive range as 'YYYY-MM-DD' keys, plus its on-screen rendering. */
  range: { from: string; to: string; display: string };
  generatedAt: Date;
  kpis: {
    totalSuppliers: number;
    /** ACTIVE suppliers (Scouting Event – Intelex Handoff), period-filtered. Renamed "In Process" on screen. */
    activeTracker: number;
    /** Current per-stage counts — a snapshot like the Strategy cards, not affected by the period filter. */
    stageSnapshot: ReportStage[];
  };
  /** The on-screen "N suppliers … without a valid date are not counted" sentence, or null when hidden. */
  excludedNote: string | null;
  stages: ReportStage[];
  commodities: ReportCommodity[];
  countries: ReportCountry[];
  strategyPotential: ReportPotentialRow[];
  strategyInvestigate: ReportInvestigateRow[];
  eventStatus: ReportEventStatus[];
  conversion: ReportConversion[];
  buyerGroups: ReportBuyerGroup[];
  suppliers: ReportSupplier[];
  /** Each section's filters + summary sentence ('suppliers' is Period-only, like the KPIs). */
  scopes: Record<ReportSectionKey | 'suppliers', SectionScope>;
}

/** The report sections that are also a card on Visuals, i.e. can be downloaded on their own. */
export type ReportSectionKey =
  'stages' | 'commodities' | 'countries' | 'strategyPotential' | 'strategyInvestigate' | 'eventStatus' | 'conversion' | 'buyerGroups';

/** The exports' caveat for the High Potential card — reused verbatim as its on-screen `InfoHint`. */
const STRATEGY_POTENTIAL_NOTE = 'Progress = suppliers currently in Preliminary Evaluation or Supplier Evaluation for the '
  + 'commodity (blacklisted and every other stage excluded) ÷ its 2026 need: under 70% red, 70–99% amber, 100% or '
  + 'more green (the bar stops at 100%; any surplus is shown as "+N over"). Remaining = need − that count. Only '
  + 'commodities with a 2026 need are listed. This card is a current snapshot and ignores the Period filter. '
  + `"${PENDING_GSM_COMMODITY}" counts suppliers still awaiting a commodity from GSM, restricted to those same `
  + 'two stages — it is not a strategy target.';

/** The exports' caveat for the Investigate-to-L4 card — reused verbatim as its on-screen `InfoHint`. */
const STRATEGY_INVESTIGATE_NOTE = 'Progress = suppliers that achieved the KPI level for the commodity — Completed, or '
  + 'Intelex Handoff whose sub-level has reached L3 in sequence (Investigate through L3 all captured, not just an L3 '
  + 'date on its own) — ÷ its 2026 need: under 70% red, 70–99% amber, 100% or more '
  + 'green (the bar stops at 100%; any surplus is shown as "+N over"). "In Intelex" is every supplier in Intelex '
  + 'Handoff or Completed, shown as context only — it never drives the bar. Remaining = need − achieved. Only '
  + 'commodities with a 2026 need are listed. This card is a current snapshot and ignores the Period filter. '
  + `"${PENDING_GSM_COMMODITY}" counts suppliers still awaiting a commodity from GSM, restricted to the same `
  + 'Intelex/Completed stages — it is not a strategy target.';

/**
 * Per-section naming and explanatory copy, in on-screen order: `title` is the
 * card title (also the PDF heading), `sheet` the Excel sheet name (≤ 31
 * chars, no ':'), `slug` the single-card filename part, `subtitle` the
 * one-line "what is counted vs. what it's compared against" shown under the
 * title, and `note` the full methodology — shown in the card's `InfoHint`
 * popover AND passed as that section's `SectionScope.note`, so the on-screen
 * explanation and the exported one can never drift apart.
 */
export const REPORT_SECTIONS: Record<ReportSectionKey, { title: string; sheet: string; slug: string; subtitle: string; note: string }> = {
  stages: {
    title: 'Suppliers by Stage', sheet: 'Suppliers by Stage', slug: 'suppliers-by-stage',
    subtitle: 'Suppliers onboarded in the period, per tracker stage',
    note: 'Counts suppliers onboarded within the Period filter above, grouped by their current tracker stage — '
      + 'Completed and Blacklisted count as their own stage. Filter by commodity to narrow every bar to that commodity.',
  },
  commodities: {
    title: 'Distribution by Commodity', sheet: 'Distribution by Commodity', slug: 'distribution-by-commodity',
    subtitle: 'Suppliers onboarded in the period, per commodity',
    note: 'Counts suppliers onboarded within the Period filter above, grouped by commodity. Filter by stage or '
      + 'buyer to narrow the chart — and the center total — to that subset.',
  },
  countries: {
    title: 'Geographic Distribution', sheet: 'Geographic Distribution', slug: 'geographic-distribution',
    subtitle: 'Suppliers from Preliminary Evaluation onward, per country',
    note: 'Preliminary Evaluation onward',
  },
  strategyPotential: {
    title: 'Strategy - High Potential Suppliers (Preliminary)', sheet: 'Strategy High Potential', slug: 'strategy-high-potential',
    subtitle: 'Suppliers in Preliminary + Supplier Evaluation vs. 2026 need, per commodity',
    note: STRATEGY_POTENTIAL_NOTE,
  },
  strategyInvestigate: {
    title: 'Strategy - Suppliers Investigate to L4', sheet: 'Strategy Investigate L4', slug: 'strategy-investigate-to-l4',
    subtitle: 'Suppliers achieved (L3) vs. 2026 need, per commodity',
    note: STRATEGY_INVESTIGATE_NOTE,
  },
  eventStatus: {
    title: 'Events by Status', sheet: 'Events by Status', slug: 'events-by-status',
    subtitle: 'Scouting events in the period, per status',
    note: 'Counts scouting events whose start date falls inside the Period filter above, grouped by status '
      + '(Upcoming, Ongoing, Completed, Canceled). Filter by commodity to keep only events that evaluated at '
      + 'least one supplier of that commodity.',
  },
  conversion: {
    title: 'Conversion rate per event', sheet: 'Conversion per Event', slug: 'conversion-rate-per-event',
    subtitle: 'Suppliers evaluated vs. included, per event',
    note: 'Lists every non-canceled event in the Period filter above that evaluated at least one supplier: '
      + 'Evaluated is every supplier entry recorded for the event, Included the subset marked as such, and the '
      + 'conversion % (Included ÷ Evaluated) appears in the tooltip and axis label. Filter by commodity to count '
      + "only that commodity's supplier entries within each event.",
  },
  buyerGroups: {
    title: 'Summary by Buyer', sheet: 'Buyer by Stage', slug: 'summary-by-buyer',
    subtitle: 'Suppliers onboarded in the period, per buyer within each stage',
    note: 'Groups suppliers onboarded within the Period filter above by buyer, inside each tracker stage '
      + '(Completed and Blacklisted included as their own stage). Suppliers with no buyer recorded are grouped '
      + 'under "Unassigned". Filter by commodity to narrow every stage\'s buyers to that commodity; click a buyer '
      + "to open that stage's list filtered to them.",
  },
};

/**
 * One chart captured from its live Chart.js instance at export resolution.
 * `canvas` is an opaque (white-backed) copy at `scale` device pixels per CSS
 * pixel; every other measurement is in CSS pixels of the on-screen chart.
 */
export interface ChartSnapshot {
  canvas: HTMLCanvasElement;
  cssWidth: number;
  cssHeight: number;
  scale: number;
  /**
   * CSS-pixel y positions *between* two categories of a horizontal bar list,
   * where the image may be split across PDF pages without cutting a bar.
   * Empty for charts that are never taller than a page (doughnuts).
   */
  cuts: number[];
  /**
   * The doughnut's centre total, which is an HTML overlay on screen and so is
   * not part of the canvas; the PDF redraws it at `x`, `y` (CSS px).
   */
  centerLabel?: { x: number; y: number; value: string; caption: string };
}

/** The sections drawn as a chart (Summary by Buyer is a table on screen). */
export type ChartSectionKey = Exclude<ReportSectionKey, 'buyerGroups'>;

/** One snapshot per chart position; null when that chart isn't mounted (empty, or Table mode). */
export type ReportChartImages = Record<ChartSectionKey, ChartSnapshot | null>;

export const REPORT_TITLE = 'SSD Visuals Report';

/** 'Parking Lot' → 'parking-lot'; accents are dropped ('Nuñez' → 'nunez'). */
function slugify(text: string): string {
  return text.normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

/** 'Last 30 days' → 'last-30-days'; a custom range names its own dates instead. */
export function periodSlug(report: VisualsReport): string {
  if (report.periodLabel === 'Custom range') return `custom-${report.range.from}-to-${report.range.to}`;
  return slugify(report.periodLabel);
}

/** Longest filters slug kept in a filename; cut back to a whole word. */
const MAX_FILTERS_SLUG = 80;

/** 'stage-parking-lot-buyer-itzel-campos', or 'no-filters' when the card has none. */
export function filtersSlug(scope: SectionScope): string {
  if (scope.filters.length === 0) return 'no-filters';
  const slug = slugify(scope.filters.map(f => `${f.label} ${f.value}`).join(' '));
  if (slug.length <= MAX_FILTERS_SLUG) return slug;
  const cut = slug.slice(0, MAX_FILTERS_SLUG);
  return cut.slice(0, cut.lastIndexOf('-') > 0 ? cut.lastIndexOf('-') : MAX_FILTERS_SLUG);
}

/** 'YYYY-MM-DD', local time. */
export function dateStamp(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** ssd-visuals-report-<period-slug>-<YYYY-MM-DD>.<ext> */
export function reportFilename(report: VisualsReport, ext: 'xlsx' | 'pdf'): string {
  return `ssd-visuals-report-${periodSlug(report)}-${dateStamp(report.generatedAt)}.${ext}`;
}

/** ssd-visuals-<section-slug>-<period-slug>-<filters-slug>-<YYYY-MM-DD>.<ext> */
export function sectionFilename(report: VisualsReport, section: ReportSectionKey, ext: 'xlsx' | 'pdf'): string {
  const parts = [REPORT_SECTIONS[section].slug, periodSlug(report), filtersSlug(report.scopes[section]), dateStamp(report.generatedAt)];
  return `ssd-visuals-${parts.join('-')}.${ext}`;
}

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * '25 Sep 2026, 14:05' — the "Generated" stamp printed inside both files.
 * Built by hand to match the page's own date style ('en-GB' would print 'Sept').
 */
export function formatGeneratedAt(d: Date): string {
  const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  return `${d.getDate()} ${MONTHS_SHORT[d.getMonth()]} ${d.getFullYear()}, ${time}`;
}

/** Share of `total`, as a 0–1 fraction (Excel percent cells) — 0 when total is 0. */
export function fractionOf(value: number, total: number): number {
  return total > 0 ? value / total : 0;
}

/** Triggers a browser download of `blob` via a temporary `<a download>` link. */
export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  // Revoked on the next tick: some browsers start the download asynchronously.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
