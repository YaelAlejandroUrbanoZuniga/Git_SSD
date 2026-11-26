import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app';
import { loadEnv } from '../../src/config/env';
import { MockLdapAuthClient } from '../../src/auth/ldapClient';
import { signAccessToken, type AuthUser } from '../../src/middleware/auth';
import { asPrisma, createMockPrisma, fakeEventRow, type MockPrisma } from '../helpers/mockPrisma';

const env = loadEnv({
  JWT_SECRET: 'test-secret',
  AUTH_MODE: 'mock',
  AUTH_OPTIONAL: 'false',
} as NodeJS.ProcessEnv);

const ssd: AuthUser = { id: 'u-ssd', username: 'vianey.perea', displayName: 'Vianey Perea', role: 'SSD' };
const token = () => signAccessToken(env, ssd);

function buildApp(mock: MockPrisma) {
  return createApp({ prisma: asPrisma(mock), env, ldap: new MockLdapAuthClient() });
}

describe('events endpoints', () => {
  let mock: MockPrisma;

  beforeEach(() => {
    mock = createMockPrisma();
  });

  it('DELETE /api/events/:id was removed → 404', async () => {
    const res = await request(buildApp(mock))
      .delete('/api/events/evt-1')
      .set('Authorization', `Bearer ${token()}`);
    expect(res.status).toBe(404);
  });

  it('POST /api/events/:id/suppliers/link was removed → 404', async () => {
    const res = await request(buildApp(mock))
      .post('/api/events/evt-1/suppliers/link')
      .set('Authorization', `Bearer ${token()}`)
      .send({ supplierId: 'ps1' });
    expect(res.status).toBe(404);
  });

  it('PATCH /:id cancels an Upcoming future event', async () => {
    const future = new Date();
    future.setDate(future.getDate() + 10);
    const dateStart = future.toISOString().slice(0, 10);
    const existing = fakeEventRow({ status: 'Upcoming', dateStart });
    mock.event.findUnique.mockResolvedValue(existing);
    mock.event.update.mockResolvedValue({ ...existing, status: 'Canceled' });

    const res = await request(buildApp(mock))
      .patch('/api/events/evt-1')
      .set('Authorization', `Bearer ${token()}`)
      .send({ status: 'Canceled' });

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('Canceled');
  });

  it('PATCH /:id cancelling an Ongoing event → 409', async () => {
    mock.event.findUnique.mockResolvedValue(fakeEventRow({ status: 'Ongoing' }));

    const res = await request(buildApp(mock))
      .patch('/api/events/evt-1')
      .set('Authorization', `Bearer ${token()}`)
      .send({ status: 'Canceled' });

    expect(res.status).toBe(409);
  });

  it('POST / rejects creating an event with status Canceled', async () => {
    const res = await request(buildApp(mock))
      .post('/api/events')
      .set('Authorization', `Bearer ${token()}`)
      .send({
        name: 'New Event', dateStart: '2027-01-01', dateEnd: '2027-01-02',
        location: 'CDMX', organizer: '', status: 'Canceled', type: 'Direct',
      });

    expect(res.status).toBe(409);
    expect(mock.event.create).not.toHaveBeenCalled();
  });
});
