import { useState, useMemo, useEffect } from 'react';
import { useNavigate, useSearchParams, Link } from 'react-router-dom';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faArrowLeft, faBan } from '@fortawesome/free-solid-svg-icons';
import type { BlacklistedSupplierListItem } from '../../types';
import { getBlacklistedSuppliers } from '../../services/suppliersService';
import { ApiError } from '../../services/api.config';
import { useToast } from '../../context/ToastContext';
import { SearchBar } from '../../components/SearchBar';
import { FilterPanel } from '../../components/FilterPanel';
import { FilterField } from '../../components/FilterField';
import { CatalogSelect } from '../../components/CatalogSelect';
import { LoadingState } from '../../components/LoadingState';
import { EmptyState } from '../../components/EmptyState';
import { moduleIcons } from '../../components/moduleIcons';
import { useTableSort, sortIcon } from '../../hooks/useTableSort';
import { filterBySearch } from '../../utils/search-filter';
import { optionsWithUnassigned, matchesUnassignable } from '../../utils/tracker-helpers';
import { ACCENT_COLORS, BRAND_COLORS, NEUTRAL_COLORS } from '../../constants/designTokens';

export function TrackerBlacklisted() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const toast = useToast();
  const [searchTerm, setSearchTerm] = useState('');
  const [commodityFilter, setCommodityFilter] = useState('');
  const [buyerFilter, setBuyerFilter] = useState('');
  const [blacklistedSuppliers, setBlacklistedSuppliers] = useState<BlacklistedSupplierListItem[]>([]);
  const [loading, setLoading] = useState(true);

  // Seeds from `?buyer=` the same way TrackerStage does, so a deep link from
  // the Visuals "Summary by Buyer" accordion opens pre-filtered.
  useEffect(() => {
    setBuyerFilter(searchParams.get('buyer') ?? '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams.get('buyer')]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    getBlacklistedSuppliers()
      .then(list => { if (!cancelled) setBlacklistedSuppliers(list); })
      .catch(err => {
        if (!cancelled) toast.systemError(err instanceof ApiError ? err.message : 'Could not load blacklisted suppliers.');
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [toast]);

  const commodities = useMemo(
    () => Array.from(new Set(blacklistedSuppliers.map(s => s.commodity))).sort(),
    [blacklistedSuppliers]
  );
  const buyers = useMemo(
    () => optionsWithUnassigned(blacklistedSuppliers.map(s => s.buyer)),
    [blacklistedSuppliers]
  );

  const filtered = useMemo(() => {
    const byDropdowns = blacklistedSuppliers.filter(s =>
      (!commodityFilter || s.commodity === commodityFilter) &&
      (!buyerFilter || matchesUnassignable(s.buyer, buyerFilter)),
    );
    return filterBySearch(byDropdowns, searchTerm, s => [s.name, s.folio, s.commodity, s.buyer]);
  }, [searchTerm, commodityFilter, buyerFilter, blacklistedSuppliers]);

  const activeFilterCount = [commodityFilter, buyerFilter].filter(Boolean).length;
  const clearFilters = () => { setCommodityFilter(''); setBuyerFilter(''); };

  type BLSortField = 'name' | 'folio' | 'commodity' | 'productType' | 'scoutingInput' | 'buyer' | 'rejectedBy' | 'rejectionDate';
  const { sortField, sortDir, handleSort: handleBLSort, sortedRows: sorted } = useTableSort<BlacklistedSupplierListItem, BLSortField>(
    filtered,
    (s, field) => (field === 'rejectionDate' ? new Date(s.rejectionDate) : s[field]),
  );


  return (
    <div>
      {/* ── Hero Header ──────────────────────────────────────── */}
      <div style={{
        backgroundColor: '#000000',
        padding: '20px 32px',
        marginBottom: 28,
        marginLeft: -32,
        marginRight: -32,
        marginTop: -32,
        display: 'flex',
        alignItems: 'flex-start',
        justifyContent: 'space-between',
      }}>
        <div>
          <button
            onClick={() => navigate('/tracker')}
            style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '6px 12px', fontSize: 12, fontWeight: 600, borderRadius: 6, border: '1px solid rgba(255,255,255,0.35)', backgroundColor: 'rgba(255,255,255,0.14)', color: BRAND_COLORS.cards, cursor: 'pointer', transition: 'background 0.15s', marginBottom: 10 }}
            onMouseEnter={e => (e.currentTarget.style.background = 'rgba(255,255,255,0.24)')}
            onMouseLeave={e => (e.currentTarget.style.background = 'rgba(255,255,255,0.14)')}
          >
            <FontAwesomeIcon icon={faArrowLeft} style={{ fontSize: 12 }} />
            Back
          </button>
          <div className="flex items-center" style={{ gap: 10, marginBottom: 8 }}>
            <FontAwesomeIcon icon={faBan} style={{ fontSize: 20, color: 'rgba(255,255,255,0.90)' }} />
            <h1 style={{ fontSize: 28, fontWeight: 800, color: BRAND_COLORS.cards, margin: 0, letterSpacing: '-0.02em' }}>Blacklisted</h1>
          </div>
          <p style={{ fontSize: 13, color: 'rgba(255,255,255,0.75)', margin: 0 }}>
            {blacklistedSuppliers.length} rejected suppliers
          </p>
        </div>
      </div>

      {/* Breadcrumb */}
      <nav style={{ marginBottom: 20, marginTop: 4 }}>
        <span style={{ fontSize: 12, color: BRAND_COLORS.sidebar }}>
          <Link to="/tracker" style={{ color: ACCENT_COLORS.info, textDecoration: 'none', fontWeight: 500 }}>Tracker</Link>
          <span style={{ margin: '0 6px', color: BRAND_COLORS.sidebar }}>/</span>
          <span style={{ color: '#000000', fontWeight: 600 }}>Blacklisted</span>
        </span>
      </nav>

      {/* Filters */}
      <div className="flex items-center" style={{ gap: 12, marginBottom: 24 }}>
        <SearchBar
          value={searchTerm}
          onChange={setSearchTerm}
          placeholder="Search supplier, folio, commodity, buyer..."
          style={{ flex: '1 1 0', maxWidth: 320 }}
        />
        <FilterPanel activeCount={activeFilterCount} onClearAll={clearFilters}>
          <FilterField label="Commodity">
            <CatalogSelect value={commodityFilter} onChange={setCommodityFilter} options={commodities} placeholder="All commodities" />
          </FilterField>
          <FilterField label="Buyer">
            <CatalogSelect value={buyerFilter} onChange={setBuyerFilter} options={buyers} placeholder="All buyers" />
          </FilterField>
        </FilterPanel>
      </div>

      {/* Table */}
      {loading ? (
        <LoadingState entity="Suppliers" icon={moduleIcons.tracker} />
      ) : sorted.length === 0 ? (
        <EmptyState icon={faBan} title="No suppliers" description="No suppliers match the current filters." />
      ) : (
      <div className="bg-white" style={{ borderRadius: 8, boxShadow: '0 1px 4px rgba(0,0,0,0.08)', overflow: 'hidden' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr>
              {([
                { label: 'Company',       field: 'name' as BLSortField },
                { label: 'Folio',         field: 'folio' as BLSortField },
                { label: 'Commodity',     field: 'commodity' as BLSortField },
                { label: 'Product type',  field: 'productType' as BLSortField },
                { label: 'Scouting Input', field: 'scoutingInput' as BLSortField },
                { label: 'Buyer',         field: 'buyer' as BLSortField },
                { label: 'Rejected by',   field: 'rejectedBy' as BLSortField },
                { label: 'Date',          field: 'rejectionDate' as BLSortField },
                { label: 'Reason',        field: null },
              ] as { label: string; field: BLSortField | null }[]).map(col => {
                const iconInfo = col.field ? sortIcon(col.field, sortField, sortDir) : null;
                return (
                  <th
                    key={col.label}
                    onClick={col.field ? () => handleBLSort(col.field as BLSortField) : undefined}
                    style={{ textAlign: 'left', padding: '12px 16px', fontSize: 13, fontWeight: 700, color: '#000000', borderBottom: `1px solid ${NEUTRAL_COLORS.border}`, cursor: col.field ? 'pointer' : 'default', userSelect: 'none', backgroundColor: col.field && sortField === col.field ? BRAND_COLORS.background : NEUTRAL_COLORS.panelBg }}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      {col.label}
                      {iconInfo && <FontAwesomeIcon icon={iconInfo.icon} style={{ fontSize: 10, color: iconInfo.color }} />}
                    </span>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {sorted.map((s, i) => (
              <tr
                key={s.id}
                style={{ borderBottom: `1px solid ${NEUTRAL_COLORS.border}`, backgroundColor: i % 2 === 1 ? NEUTRAL_COLORS.panelBg : BRAND_COLORS.cards, cursor: 'pointer', transition: 'background-color 0.1s' }}
                onClick={() => navigate(`/tracker/blacklisted/supplier/${s.id}?from=tracker`)}
                onMouseEnter={e => (e.currentTarget.style.backgroundColor = BRAND_COLORS.background)}
                onMouseLeave={e => (e.currentTarget.style.backgroundColor = i % 2 === 1 ? NEUTRAL_COLORS.panelBg : BRAND_COLORS.cards)}
              >
                <td style={{ padding: '12px 16px', fontSize: 13, fontWeight: 700, color: '#000000' }}>{s.name}</td>
                <td style={{ padding: '12px 16px', fontSize: 12, color: BRAND_COLORS.sidebar }}>{s.folio}</td>
                <td style={{ padding: '12px 16px', fontSize: 13, color: BRAND_COLORS.sidebar }}>{s.commodity}</td>
                <td style={{ padding: '12px 16px', fontSize: 13, color: BRAND_COLORS.sidebar }}>{s.productType}</td>
                <td style={{ padding: '12px 16px', fontSize: 13, color: BRAND_COLORS.sidebar }}>{s.scoutingInput}</td>
                <td style={{ padding: '12px 16px', fontSize: 13, color: BRAND_COLORS.sidebar }}>{s.buyer}</td>
                <td style={{ padding: '12px 16px', fontSize: 13, color: BRAND_COLORS.sidebar }}>{s.rejectedBy}</td>
                <td style={{ padding: '12px 16px', fontSize: 13, color: BRAND_COLORS.sidebar }}>{s.rejectionDate}</td>
                <td style={{ padding: '12px 16px', fontSize: 13, color: BRAND_COLORS.sidebar, maxWidth: 220 }}>
                  <span style={{ display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
                    {s.rejectionReason}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      )}
    </div>
  );
}
