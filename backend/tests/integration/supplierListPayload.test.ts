import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app';
import { loadEnv } from '../../src/config/env';
import { MockLdapAuthClient } from '../../src/auth/ldapClient';
import { signAccessToken, type AuthUser } from '../../src/middleware/auth';
import { LIST_OMITTED_FIELDS } from '../../src/mappers/supplierMapper';
import { asPrisma, createMockPrisma, fakeSupplierRow, type MockPrisma } from '../helpers/mockPrisma';

// List endpoints read a lighter supplier graph (supplierListInclude) and return
// the list DTO; the detail endpoints keep the full graph. Both halves matter:
// the include is what saves the DB round trips, the DTO is what keeps a list
// from pretending a supplier has no notes/history/documents.

const env = loadEnv({
  JWT_SECRET: 'test-secret',
  AUTH_MODE: 'mock',
  AUTH_OPTIONAL: 'false',
} as NodeJS.ProcessEnv);

const actor: AuthUser = { id: 'u1', username: 'ana.garcia', displayName: 'Ana García', role: 'SSD' };
const token = () => signAccessToken(env, actor);

function buildApp(mock: MockPrisma) {
  return createApp({ prisma: asPrisma(mock), env, ldap: new MockLdapAuthClient() });
}

/** A supplier that really has notes, history, documents, parts and a commercial profile. */
function heavyRow(status = 'ACTIVE') {
  const row = fakeSupplierRow({ status, stage: 'Supplier Evaluation' }) as unknown as Record<string, unknown>;
  row.notes = [{
    id: 'n1', text: 'Visited the plant', author: 'Ana García', authorId: 'u1', role: 'SSD',
    date: '2026-05-02', stage: { id: 4, name: 'Supplier Evaluation' },
  }];
  row.history = [{ id: 1, date: '2026-05-01', action: 'Created', user: 'Ana García', role: 'SSD', note: null }];
  row.documents = [{ name: 'NDA', status: 'Firmado', date: '2026-05-03', link: null }];
  row.parts = [{
    partNumber: 'P-1', partDescription: 'Bracket', pl: 'PL1', peakVolume: 1000, program: 'X',
    eop: '2030', targetPrice: 1, rfqPrice: 1, confidenceLevel: { label: 'High' },
  }];
  row.prelimParts = [
    { partNumber: 'PN-100', partDescription: 'Housing', pl: 'PL', program: 'Y', eop: '2031', confidenceLevel: null },
    { partNumber: 'PN-200', partDescription: 'Cover', pl: 'PL', program: 'Y', eop: '2031', confidenceLevel: null },
  ];
  row.commercialInfo = { annualRevenue: '10M', priority: 1, strengths: 'Fast', immexStatus: null, confidenceLevel: null };
  row.companyInfo = { fullName: 'Heavy Supplier SA de CV', dunsNumber: '123456789', website: 'x.mx', phone: '1', contactEmail: 'a@x.mx' };
  if (status === 'BLACKLISTED') {
    row.blacklistEntry = { rejectedBy: 'Ana García', rejectionDate: '2026-05-04', rejectionReason: 'Quality' };
  }
  if (status === 'COMPLETED') {
    row.completionEntry = { completedDate: '2026-05-05', completedBy: 'Ana García' };
  }
  return row;
}

const HEAVY_RELATIONS = ['documents', 'notes', 'history', 'parts', 'commercialInfo'] as const;

describe('supplier list vs detail payload', () => {
  let mock: MockPrisma;

  beforeEach(() => {
    mock = createMockPrisma();
  });

  it.each([
    ['/api/tracker/suppliers', 'ACTIVE'],
    ['/api/tracker/suppliers?stage=Supplier%20Evaluation', 'ACTIVE'],
    ['/api/suppliers', 'ACTIVE'],
    ['/api/suppliers/tracker', 'ACTIVE'],
    ['/api/suppliers/blacklisted', 'BLACKLISTED'],
    ['/api/suppliers/completed', 'COMPLETED'],
  ])('GET %s reads the list graph and omits notes/history/documents', async (url, status) => {
    mock.supplier.findMany.mockResolvedValue([heavyRow(status)]);

    const res = await request(buildApp(mock)).get(url).set('Authorization', `Bearer ${token()}`);
    expect(res.status).toBe(200);

    // The query itself skips the heavy relations and narrows prelimParts.
    const { include } = mock.supplier.findMany.mock.calls[0][0];
    for (const rel of HEAVY_RELATIONS) expect(include).not.toHaveProperty(rel);
    expect(include.prelimParts).toMatchObject({ select: { partNumber: true }, take: 1 });

    // …and the DTO leaves the fields out entirely (absent, not empty arrays),
    // even though this mock row carries the data.
    const s = res.body[0];
    for (const field of LIST_OMITTED_FIELDS) expect(s).not.toHaveProperty(field);
    expect(s).toMatchObject({
      id: 'ps1',
      prelim_hasParts: true,
      prelim_firstPartNumber: 'PN-100',
      // The company fields the completion % reads stay on the list.
      dunsNumber: '123456789',
      website: 'x.mx',
      events: [],
    });
    if (status === 'BLACKLISTED') expect(s.rejectionReason).toBe('Quality');
    if (status === 'COMPLETED') expect(s.completedBy).toBe('Ana García');
  });

  it.each([
    '/api/tracker/suppliers',
    '/api/suppliers',
    '/api/suppliers/tracker',
  ])('GET %s performs zero UPDATE statements even when SLA is stale', async url => {
    // 30 days parked with a stale 'green' would trigger a corrective write under
    // the old persist-on-read design; list reads must only compute in memory.
    mock.supplier.findMany.mockResolvedValue([
      fakeSupplierRow({
        stage: 'Parking Lot',
        parkingOnboardingDate: new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10),
        sla: 'green',
      }),
    ]);

    const res = await request(buildApp(mock)).get(url).set('Authorization', `Bearer ${token()}`);

    expect(res.status).toBe(200);
    expect(res.body[0].sla).toBe('red');
    expect(mock.supplier.update).not.toHaveBeenCalled();
    expect(mock.$transaction).not.toHaveBeenCalled();
  });

  it('list DTO reports no parts as prelim_hasParts=false and a null first part number', async () => {
    mock.supplier.findMany.mockResolvedValue([fakeSupplierRow()]);
    const res = await request(buildApp(mock))
      .get('/api/tracker/suppliers')
      .set('Authorization', `Bearer ${token()}`);
    expect(res.body[0]).toMatchObject({ prelim_hasParts: false, prelim_firstPartNumber: null });
  });

  it.each(['/api/tracker/suppliers/ps1', '/api/suppliers/ps1'])(
    'GET %s keeps the full graph: notes, history, documents, parts',
    async url => {
      mock.supplier.findUnique.mockResolvedValue(heavyRow());

      const res = await request(buildApp(mock)).get(url).set('Authorization', `Bearer ${token()}`);
      expect(res.status).toBe(200);

      const { include } = mock.supplier.findUnique.mock.calls[0][0];
      for (const rel of HEAVY_RELATIONS) expect(include).toHaveProperty(rel);

      const s = res.body;
      expect(s.notes).toEqual([expect.objectContaining({ id: 'n1', text: 'Visited the plant', stage: 'Supplier Evaluation' })]);
      expect(s.history).toEqual([expect.objectContaining({ action: 'Created' })]);
      expect(s.documents).toEqual([expect.objectContaining({ name: 'NDA', status: 'Firmado' })]);
      expect(s.parts).toHaveLength(1);
      expect(s.prelim_parts.map((p: { partNumber: string }) => p.partNumber)).toEqual(['PN-100', 'PN-200']);
      // Same summary as the list, derived from the full part list.
      expect(s).toMatchObject({
        prelim_hasParts: true,
        prelim_firstPartNumber: 'PN-100',
        fullName: 'Heavy Supplier SA de CV',
        annualRevenue: '10M',
        priority: 1,
      });
    },
  );
});
