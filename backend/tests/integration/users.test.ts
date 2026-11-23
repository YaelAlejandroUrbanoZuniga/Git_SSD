import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app';
import { loadEnv } from '../../src/config/env';
import { MockLdapAuthClient } from '../../src/auth/ldapClient';
import { signAccessToken, type AuthUser } from '../../src/middleware/auth';
import { asPrisma, createMockPrisma, type MockPrisma } from '../helpers/mockPrisma';

const KEY_USER_EMAIL = 'key.user@nexteer.com';

/** No SSD_KEY_USER_EMAIL configured — nobody can demote/delete an SSD (see env.ts). */
const envNoKeyUser = loadEnv({
  JWT_SECRET: 'test-secret',
  AUTH_MODE: 'mock',
  AUTH_OPTIONAL: 'false',
} as NodeJS.ProcessEnv);

/** SSD_KEY_USER_EMAIL configured to KEY_USER_EMAIL. */
const envWithKeyUser = loadEnv({
  JWT_SECRET: 'test-secret',
  AUTH_MODE: 'mock',
  AUTH_OPTIONAL: 'false',
  SSD_KEY_USER_EMAIL: KEY_USER_EMAIL,
} as NodeJS.ProcessEnv);

// An ordinary SSD — NOT the configured Key User.
const ssd: AuthUser = {
  id: 'u-ssd', username: 'vianey.perea', displayName: 'Vianey Perea', role: 'SSD', email: 'vianey.perea@nexteer.com',
};
// The configured Key User (see envWithKeyUser above).
const keyUser: AuthUser = {
  id: 'u-key', username: 'key.user', displayName: 'Key User', role: 'SSD', email: KEY_USER_EMAIL,
};

const authHeader = (env: ReturnType<typeof loadEnv> = envNoKeyUser, actor: AuthUser = ssd) =>
  `Bearer ${signAccessToken(env, actor)}`;

function buildApp(mock: MockPrisma, env: ReturnType<typeof loadEnv> = envNoKeyUser) {
  return createApp({ prisma: asPrisma(mock), env, ldap: new MockLdapAuthClient() });
}

const withRole = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
  id, username: 'x', displayName: 'X', email: 'x@nexteer.com', adObjectId: null,
  role: { id: 1, name }, ...extra,
});

describe('/api/users CRUD (SSD only)', () => {
  let mock: MockPrisma;
  let app: ReturnType<typeof buildApp>;

  beforeEach(() => {
    mock = createMockPrisma();
    app = buildApp(mock);
  });

  it('GET lists users', async () => {
    mock.user.findMany.mockResolvedValue([
      withRole('u1', 'SSD', { username: 'vianey.perea', displayName: 'Vianey Perea', email: 'vianey.perea@nexteer.com' }),
    ]);
    const res = await request(app).get('/api/users').set('Authorization', authHeader());
    expect(res.status).toBe(200);
    expect(res.body[0]).toMatchObject({ id: 'u1', username: 'vianey.perea', role: 'SSD' });
  });

  it('GET excludes non-operational (legacy) users from the listing', async () => {
    mock.user.findMany.mockResolvedValue([]);
    await request(app).get('/api/users').set('Authorization', authHeader());
    expect(mock.user.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { role: { is: { name: { in: ['SSD', 'PM', 'Buyer', 'SDE'] } } } } }),
    );
  });

  it('POST pre-provisions with a "pending:" placeholder username (real netid arrives on first login)', async () => {
    mock.user.findFirst.mockResolvedValue(null); // no clash
    mock.user.create.mockResolvedValue(
      withRole('u9', 'Buyer', { username: 'pending:new.buyer', displayName: 'New Buyer', email: 'new.buyer@nexteer.com' }),
    );
    const res = await request(app)
      .post('/api/users')
      .set('Authorization', authHeader())
      .send({ email: 'New.Buyer@nexteer.com', role: 'Buyer' });

    expect(res.status).toBe(201);
    const createData = mock.user.create.mock.calls[0][0].data as Record<string, unknown>;
    // Placeholder, not the email local part — the email-derived name is NOT the AD netid.
    expect(createData.username).toBe('pending:new.buyer');
    expect(createData.displayName).toBe('New Buyer'); // capitalized fallback
    expect(createData.adObjectId).toBeNull();
  });

  it('POST rejects an invalid email (400)', async () => {
    const res = await request(app)
      .post('/api/users')
      .set('Authorization', authHeader())
      .send({ email: 'not-an-email', role: 'Buyer' });
    expect(res.status).toBe(400);
  });

  it('POST rejects a role outside the catalog (400)', async () => {
    const res = await request(app)
      .post('/api/users')
      .set('Authorization', authHeader())
      .send({ email: 'someone@nexteer.com', role: 'Overlord' });
    expect(res.status).toBe(400);
  });

  it('POST rejects the retired "Guest" role (400)', async () => {
    const res = await request(app)
      .post('/api/users')
      .set('Authorization', authHeader())
      .send({ email: 'someone@nexteer.com', role: 'Guest' });
    expect(res.status).toBe(400);
    expect(mock.user.create).not.toHaveBeenCalled();
  });

  it('POST lets ANY SSD (not just the Key User) create a user as SSD (201)', async () => {
    mock.user.findFirst.mockResolvedValue(null);
    mock.user.create.mockResolvedValue(
      withRole('u9', 'SSD', { username: 'pending:new.ssd', email: 'new.ssd@nexteer.com' }),
    );
    // Built with the Key User feature active, but signed as the non-key `ssd` actor.
    const res = await request(buildApp(mock, envWithKeyUser))
      .post('/api/users')
      .set('Authorization', authHeader(envWithKeyUser, ssd))
      .send({ email: 'new.ssd@nexteer.com', role: 'SSD' });
    expect(res.status).toBe(201);
    expect(res.body.role).toBe('SSD');
    const createData = mock.user.create.mock.calls[0][0].data as Record<string, unknown>;
    expect((createData.role as { connect: { name: string } }).connect.name).toBe('SSD');
  });

  it('POST normalizes the email (trim + lowercase) before checking for a clash', async () => {
    mock.user.findFirst.mockResolvedValue(null);
    mock.user.create.mockResolvedValue(
      withRole('u9', 'Buyer', { username: 'pending:new.buyer', email: 'new.buyer@nexteer.com' }),
    );
    await request(app)
      .post('/api/users')
      .set('Authorization', authHeader())
      .send({ email: '  New.Buyer@Nexteer.com  ', role: 'Buyer' });

    expect(mock.user.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { OR: [{ username: 'new.buyer' }, { email: 'new.buyer@nexteer.com' }] } }),
    );
    const createData = mock.user.create.mock.calls[0][0].data as Record<string, unknown>;
    expect(createData.email).toBe('new.buyer@nexteer.com');
  });

  it('POST returns 409 when an operational user with that email already exists', async () => {
    mock.user.findFirst.mockResolvedValue(withRole('u1', 'Buyer', { email: 'dup@nexteer.com' }));
    const res = await request(app)
      .post('/api/users')
      .set('Authorization', authHeader())
      .send({ email: 'dup@nexteer.com', role: 'Buyer' });
    expect(res.status).toBe(409);
    expect(mock.user.update).not.toHaveBeenCalled();
  });

  it('POST reclaims an existing non-operational (legacy) row (promote in place, not 409, no new row)', async () => {
    // A legacy row that already authenticated: real netid stamped on username, email set.
    mock.user.findFirst.mockResolvedValue(
      withRole('u-guest', 'Guest', { username: 'GZJGZE', displayName: 'Citlaly Hernandez', email: 'reclaim@nexteer.com' }),
    );
    mock.user.update.mockResolvedValue(
      withRole('u-guest', 'Buyer', { username: 'GZJGZE', displayName: 'Citlaly Hernandez', email: 'reclaim@nexteer.com' }),
    );
    const res = await request(app)
      .post('/api/users')
      .set('Authorization', authHeader())
      .send({ email: 'reclaim@nexteer.com', role: 'Buyer' });

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ id: 'u-guest', username: 'GZJGZE', role: 'Buyer', promotedFromLegacy: true });
    expect(mock.user.create).not.toHaveBeenCalled();
    // Only the role changes — username/displayName are preserved.
    expect(mock.user.update.mock.calls[0][0].data).toEqual({ role: { connect: { name: 'Buyer' } } });
  });

  it('POST reclaims an existing legacy row even when its stored email has different capitalization', async () => {
    mock.user.findFirst.mockResolvedValue(
      withRole('u-guest', 'Guest', { username: 'GZJGZE', displayName: 'Ana García', email: 'Ana@Nexteer.com' }),
    );
    mock.user.update.mockResolvedValue(
      withRole('u-guest', 'Buyer', { username: 'GZJGZE', displayName: 'Ana García', email: 'Ana@Nexteer.com' }),
    );
    const res = await request(app)
      .post('/api/users')
      .set('Authorization', authHeader())
      .send({ email: 'ana@nexteer.com', role: 'Buyer' });

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ promotedFromLegacy: true });
    expect(mock.user.create).not.toHaveBeenCalled();
  });

  it('POST still 409s on a username-only clash, even when that row is non-operational (different email)', async () => {
    // Matched by username (a real netid that equals the new email local part) but
    // a DIFFERENT email — not the same person, so it stays a genuine conflict.
    mock.user.findFirst.mockResolvedValue(
      withRole('u-other', 'Guest', { username: 'someone', email: 'different@nexteer.com' }),
    );
    const res = await request(app)
      .post('/api/users')
      .set('Authorization', authHeader())
      .send({ email: 'someone@nexteer.com', role: 'Buyer' });
    expect(res.status).toBe(409);
    expect(mock.user.update).not.toHaveBeenCalled();
    expect(mock.user.create).not.toHaveBeenCalled();
  });

  it('PATCH rejects the retired "Guest" role (400)', async () => {
    const res = await request(app)
      .patch('/api/users/u1')
      .set('Authorization', authHeader())
      .send({ role: 'Guest' });
    expect(res.status).toBe(400);
    expect(mock.user.update).not.toHaveBeenCalled();
  });

  it('PATCH rejects an empty body — role or displayName is required (400)', async () => {
    const res = await request(app)
      .patch('/api/users/u1')
      .set('Authorization', authHeader())
      .send({});
    expect(res.status).toBe(400);
    expect(mock.user.update).not.toHaveBeenCalled();
  });

  it('PATCH changes only the role (200)', async () => {
    mock.user.findUnique.mockResolvedValue(withRole('u1', 'Buyer'));
    mock.user.update.mockResolvedValue(withRole('u1', 'SDE'));
    const res = await request(app)
      .patch('/api/users/u1')
      .set('Authorization', authHeader())
      .send({ role: 'SDE' });
    expect(res.status).toBe(200);
    expect(res.body.role).toBe('SDE');
  });

  it('PATCH 404 for an unknown user', async () => {
    mock.user.findUnique.mockResolvedValue(null);
    const res = await request(app)
      .patch('/api/users/ghost')
      .set('Authorization', authHeader())
      .send({ role: 'SDE' });
    expect(res.status).toBe(404);
  });

  it('PATCH lets ANY SSD promote a non-SSD user to SSD (200)', async () => {
    mock.user.findUnique.mockResolvedValue(withRole('u1', 'Buyer'));
    mock.user.update.mockResolvedValue(withRole('u1', 'SSD'));
    const res = await request(app)
      .patch('/api/users/u1')
      .set('Authorization', authHeader())
      .send({ role: 'SSD' });
    expect(res.status).toBe(200);
    expect(res.body.role).toBe('SSD');
  });

  describe('Key User rules — demoting/deleting an EXISTING SSD', () => {
    it('PATCH: a non-Key-User SSD gets 403 demoting an SSD', async () => {
      mock.user.findUnique.mockResolvedValue(withRole('u1', 'SSD'));
      const res = await request(buildApp(mock, envWithKeyUser))
        .patch('/api/users/u1')
        .set('Authorization', authHeader(envWithKeyUser, ssd))
        .send({ role: 'Buyer' });
      expect(res.status).toBe(403);
      expect(res.body.error).toMatch(/key user/i);
      expect(mock.user.update).not.toHaveBeenCalled();
    });

    it('DELETE: a non-Key-User SSD gets 403 deleting an SSD', async () => {
      mock.user.findUnique.mockResolvedValue(withRole('u1', 'SSD'));
      const res = await request(buildApp(mock, envWithKeyUser))
        .delete('/api/users/u1')
        .set('Authorization', authHeader(envWithKeyUser, ssd));
      expect(res.status).toBe(403);
      expect(res.body.error).toMatch(/key user/i);
      expect(mock.user.delete).not.toHaveBeenCalled();
    });

    it('PATCH: the Key User can demote another SSD (200)', async () => {
      mock.user.findUnique.mockResolvedValue(withRole('u1', 'SSD'));
      mock.user.update.mockResolvedValue(withRole('u1', 'Buyer'));
      const res = await request(buildApp(mock, envWithKeyUser))
        .patch('/api/users/u1')
        .set('Authorization', authHeader(envWithKeyUser, keyUser))
        .send({ role: 'Buyer' });
      expect(res.status).toBe(200);
      expect(res.body.role).toBe('Buyer');
    });

    it('DELETE: the Key User can delete another SSD (204)', async () => {
      mock.user.findUnique.mockResolvedValue(withRole('u1', 'SSD'));
      mock.user.delete.mockResolvedValue({});
      const res = await request(buildApp(mock, envWithKeyUser))
        .delete('/api/users/u1')
        .set('Authorization', authHeader(envWithKeyUser, keyUser));
      expect(res.status).toBe(204);
      expect(mock.user.delete).toHaveBeenCalledOnce();
    });

    it('PATCH: the Key User cannot demote themselves (403)', async () => {
      mock.user.findUnique.mockResolvedValue(withRole('u1', 'SSD'));
      const self = { ...keyUser, id: 'u1' };
      const res = await request(buildApp(mock, envWithKeyUser))
        .patch('/api/users/u1')
        .set('Authorization', authHeader(envWithKeyUser, self))
        .send({ role: 'Buyer' });
      expect(res.status).toBe(403);
      expect(res.body.error).toMatch(/themselves/i);
      expect(mock.user.update).not.toHaveBeenCalled();
    });

    it('DELETE: the Key User cannot delete themselves (403)', async () => {
      mock.user.findUnique.mockResolvedValue(withRole('u1', 'SSD'));
      const self = { ...keyUser, id: 'u1' };
      const res = await request(buildApp(mock, envWithKeyUser))
        .delete('/api/users/u1')
        .set('Authorization', authHeader(envWithKeyUser, self));
      expect(res.status).toBe(403);
      expect(res.body.error).toMatch(/themselves/i);
      expect(mock.user.delete).not.toHaveBeenCalled();
    });

    it('PATCH: with SSD_KEY_USER_EMAIL unset, nobody can demote an SSD — even the would-be Key User (403)', async () => {
      mock.user.findUnique.mockResolvedValue(withRole('u1', 'SSD'));
      const res = await request(buildApp(mock, envNoKeyUser))
        .patch('/api/users/u1')
        .set('Authorization', authHeader(envNoKeyUser, keyUser))
        .send({ role: 'Buyer' });
      expect(res.status).toBe(403);
      expect(mock.user.update).not.toHaveBeenCalled();
    });

    it('DELETE: with SSD_KEY_USER_EMAIL unset, nobody can delete an SSD (403)', async () => {
      mock.user.findUnique.mockResolvedValue(withRole('u1', 'SSD'));
      const res = await request(buildApp(mock, envNoKeyUser))
        .delete('/api/users/u1')
        .set('Authorization', authHeader(envNoKeyUser, keyUser));
      expect(res.status).toBe(403);
      expect(mock.user.delete).not.toHaveBeenCalled();
    });
  });

  describe('Display name edits (PATCH /api/users/:id { displayName })', () => {
    it('any SSD can rename a non-SSD user (trims the value)', async () => {
      mock.user.findUnique.mockResolvedValue(withRole('u1', 'Buyer', { displayName: 'Old Name' }));
      mock.user.update.mockResolvedValue(withRole('u1', 'Buyer', { displayName: 'New Name' }));
      const res = await request(app)
        .patch('/api/users/u1')
        .set('Authorization', authHeader())
        .send({ displayName: '  New Name  ' });
      expect(res.status).toBe(200);
      expect(res.body.displayName).toBe('New Name');
      expect(mock.user.update.mock.calls[0][0].data).toMatchObject({ displayName: 'New Name' });
    });

    it('a non-Key-User SSD can still rename an SSD row (name edits are not Key-User-gated)', async () => {
      mock.user.findUnique.mockResolvedValue(withRole('u1', 'SSD', { displayName: 'Old SSD Name' }));
      mock.user.update.mockResolvedValue(withRole('u1', 'SSD', { displayName: 'Renamed SSD' }));
      const res = await request(buildApp(mock, envWithKeyUser))
        .patch('/api/users/u1')
        .set('Authorization', authHeader(envWithKeyUser, ssd))
        .send({ displayName: 'Renamed SSD' });
      expect(res.status).toBe(200);
      expect(res.body.displayName).toBe('Renamed SSD');
    });

    it('rejects an empty/whitespace-only name (400)', async () => {
      const res = await request(app)
        .patch('/api/users/u1')
        .set('Authorization', authHeader())
        .send({ displayName: '   ' });
      expect(res.status).toBe(400);
      expect(mock.user.update).not.toHaveBeenCalled();
    });

    it('rejects a name over 100 characters (400)', async () => {
      const res = await request(app)
        .patch('/api/users/u1')
        .set('Authorization', authHeader())
        .send({ displayName: 'A'.repeat(101) });
      expect(res.status).toBe(400);
      expect(mock.user.update).not.toHaveBeenCalled();
    });

    it('accepts role + displayName together', async () => {
      mock.user.findUnique.mockResolvedValue(withRole('u1', 'Buyer', { displayName: 'Old Name' }));
      mock.user.update.mockResolvedValue(withRole('u1', 'SDE', { displayName: 'New Name' }));
      const res = await request(app)
        .patch('/api/users/u1')
        .set('Authorization', authHeader())
        .send({ role: 'SDE', displayName: 'New Name' });
      expect(res.status).toBe(200);
      expect(mock.user.update.mock.calls[0][0].data).toMatchObject({
        displayName: 'New Name',
        role: { connect: { name: 'SDE' } },
      });
    });
  });

  it('DELETE removes a non-SSD user (204)', async () => {
    mock.user.findUnique.mockResolvedValue(withRole('u1', 'Buyer'));
    mock.user.delete.mockResolvedValue({});
    const res = await request(app).delete('/api/users/u1').set('Authorization', authHeader());
    expect(res.status).toBe(204);
    expect(mock.user.delete).toHaveBeenCalledOnce();
  });
});
