import type { Prisma, PrismaClient } from '@prisma/client';
import type { AppEnv } from '../config/env';
import { ASSIGNABLE_ROLES, OPERATIONAL_ROLES, type AppRole } from '../domain/constants';
import { BusinessRuleError, ForbiddenError, NotFoundError, ValidationError } from '../domain/errors';
import { EMAIL_RE } from '../domain/textValidation';
import { isSsdKeyUser, type AuthUser } from '../middleware/auth';
import { logAction } from './auditService';

type UserWithRole = Prisma.UserGetPayload<{ include: { role: true } }>;

function toUserDTO(u: UserWithRole) {
  return {
    id: u.id,
    username: u.username,
    displayName: u.displayName,
    email: u.email,
    supervisorName: u.supervisorName,
    role: u.role.name,
  };
}

/** Local part of an email, lowercased (the username convention). */
function usernameFromEmail(email: string): string {
  return email.trim().toLowerCase().split('@')[0];
}

/**
 * Placeholder username used until a person's first real login replaces it with
 * their true AD netid. The 'pending:' prefix makes it unmistakable from a real
 * netid and queryable (WHERE Username LIKE 'pending:%' = nobody on this row has
 * ever signed in). We can't guess the netid from the email (the corporate netid,
 * e.g. 'GZJGZE', bears no relation to 'yael.urbano@nexteer.com'), so login
 * matches pre-provisioned users by EMAIL and stamps the real netid then.
 */
export function pendingUsername(email: string): string {
  return `pending:${usernameFromEmail(email)}`;
}

/** "john.doe" → "John Doe" — a display fallback until the real AD name lands. */
function capitalizeUsername(username: string): string {
  return username
    .split(/[.\s_-]+/)
    .filter(Boolean)
    .map(w => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

/**
 * Users for the User Management module. Rows whose role isn't operational
 * (legacy rows from before login was closed to pre-provisioned users
 * only — see OPERATIONAL_ROLES in domain/constants.ts and authService.login)
 * are intentionally hidden: they are not valid
 * app users, so the list would otherwise fill with stale, un-promotable rows.
 * They still exist in the DB (login, auth and every other user query are
 * unaffected — this filter lives only here). Adding one of these rows through
 * `createUser` reclaims it (see below), so it reappears the moment it is given
 * a real role.
 */
export async function listUsers(prisma: PrismaClient) {
  const rows = await prisma.user.findMany({
    where: { role: { is: { name: { in: OPERATIONAL_ROLES } } } },
    include: { role: true },
    orderBy: { displayName: 'asc' },
  });
  return rows.map(toUserDTO);
}

interface CreateUserInput {
  email: string;
  role: string;
}

function assertAssignableRole(role: string): void {
  if (!ASSIGNABLE_ROLES.includes(role as AppRole)) {
    throw new ValidationError(`Unknown role "${role}". Allowed: ${ASSIGNABLE_ROLES.join(', ')}`);
  }
}

/** NVarChar(100) on C_User.DisplayName — see schema.prisma. */
const MAX_DISPLAY_NAME_LENGTH = 100;

/** Trims and validates a display-name edit (see updateUser). */
function assertValidDisplayName(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) throw new ValidationError('Display name is required');
  if (trimmed.length > MAX_DISPLAY_NAME_LENGTH) {
    throw new ValidationError(`Display name must be under ${MAX_DISPLAY_NAME_LENGTH} characters`);
  }
  return trimmed;
}

/** Pre-provisions a user's role before their first AD login. Any SSD may grant SSD here (see ASSIGNABLE_ROLES). */
export async function createUser(prisma: PrismaClient, actor: AuthUser, input: CreateUserInput) {
  const email = (input.email ?? '').trim().toLowerCase();
  if (!EMAIL_RE.test(email)) {
    throw new ValidationError(`Invalid email: ${input.email}`);
  }
  assertAssignableRole(input.role);
  const username = usernameFromEmail(email);

  const clash = await prisma.user.findFirst({
    where: { OR: [{ username }, { email }] },
    include: { role: true },
  });
  if (clash) {
    // Reclaim a non-operational row instead of rejecting them. Someone who
    // already authenticated before login was closed to pre-provisioned users
    // only (or who was pre-provisioned but never promoted — a legacy row with
    // no operational role) has a row in C_User keyed by the same email;
    // "adding" them with a real role must promote that very row — not fail as
    // a duplicate, and not create a second row. We keep their `username` (may
    // already be the true AD netid stamped at first login, not the `pending:`
    // placeholder) and `displayName` (may already come from AD); only the
    // role changes. Guarded to an EMAIL match (case-insensitively — the input
    // above is already lowercased, but an older row may still hold mixed-case
    // email): a bare username collision (rare, and not the same person) stays
    // a real 409.
    const emailMatches = clash.email != null && clash.email.toLowerCase() === email;
    if (emailMatches && !OPERATIONAL_ROLES.includes(clash.role.name as AppRole)) {
      const promoted = await prisma.user.update({
        where: { id: clash.id },
        data: { role: { connect: { name: input.role } } },
        include: { role: true },
      });
      logAction(prisma, {
        action: 'USER_CREATED',
        userId: actor.id,
        userEmail: actor.email,
        entityType: 'User',
        entityId: promoted.id,
        detail: `${actor.displayName} reclaimed legacy user "${email}" as ${input.role}`,
      });
      return { ...toUserDTO(promoted), promotedFromLegacy: true };
    }
    // Any other clash is a genuine conflict (a real operational user, or a
    // username collision) — resolve it by editing that row from the list.
    throw new BusinessRuleError(
      emailMatches
        ? `A user with email ${email} already exists`
        : `A user with username ${username} already exists`,
    );
  }

  const created = await prisma.user.create({
    data: {
      // id defaults to cuid() at the DB layer.
      // Placeholder until the person's first login stamps their real AD netid;
      // the email-derived local part is NOT the real netid (see pendingUsername).
      username: pendingUsername(email),
      email,
      // Self-corrects to the real AD name on first login.
      displayName: capitalizeUsername(username),
      adObjectId: null,
      role: { connect: { name: input.role } },
    },
    include: { role: true },
  });
  logAction(prisma, {
    action: 'USER_CREATED',
    userId: actor.id,
    userEmail: actor.email,
    entityType: 'User',
    entityId: created.id,
    detail: `${actor.displayName} pre-provisioned "${email}" as ${input.role}`,
  });
  return toUserDTO(created);
}

export interface UpdateUserInput {
  role?: string;
  displayName?: string;
}

/**
 * Changes a user's role and/or display name. Any SSD may rename anyone, or
 * promote anyone to SSD. Demoting an EXISTING SSD to another role is the one
 * thing gated further: only the Key User (env.ssdKeyUserEmail — see
 * middleware/auth.isSsdKeyUser) may do it, and the Key User can't demote
 * themselves. With the env var unset, nobody can — same as before this
 * feature existed, just now explicit rather than a blanket ban.
 */
export async function updateUser(
  prisma: PrismaClient,
  env: AppEnv,
  actor: AuthUser,
  id: string,
  input: UpdateUserInput,
) {
  // Shape validation first (same precedence as the old code: a malformed role
  // is a 400 regardless of whether `id` even exists), THEN the existence check.
  if (input.role !== undefined) assertAssignableRole(input.role);
  const displayName = input.displayName !== undefined ? assertValidDisplayName(input.displayName) : undefined;

  const existing = await prisma.user.findUnique({ where: { id }, include: { role: true } });
  if (!existing) throw new NotFoundError(`User ${id} not found`);

  const data: Prisma.UserUpdateInput = {};

  if (displayName !== undefined) {
    data.displayName = displayName;
  }

  if (input.role !== undefined) {
    const isDemotionOfSsd = existing.role.name === 'SSD' && input.role !== 'SSD';
    if (isDemotionOfSsd) {
      if (!isSsdKeyUser(env, actor)) {
        throw new ForbiddenError("Only the Key User can change an SSD user's role.");
      }
      if (actor.id === id) {
        throw new ForbiddenError('The Key User cannot demote themselves.');
      }
    }
    data.role = { connect: { name: input.role } };
  }

  const updated = await prisma.user.update({ where: { id }, data, include: { role: true } });

  if (input.role !== undefined && input.role !== existing.role.name) {
    logAction(prisma, {
      action: 'USER_ROLE_CHANGED',
      userId: actor.id,
      userEmail: actor.email,
      entityType: 'User',
      entityId: id,
      detail: `${actor.displayName} changed ${existing.username}'s role from ${existing.role.name} to ${input.role}`,
    });
  }
  if (input.displayName !== undefined) {
    logAction(prisma, {
      action: 'USER_NAME_CHANGED',
      userId: actor.id,
      userEmail: actor.email,
      entityType: 'User',
      entityId: id,
      detail: `${actor.displayName} renamed "${existing.displayName}" (${existing.username}) to "${updated.displayName}"`,
    });
  }

  return toUserDTO(updated);
}

/**
 * Deletes a user. Deleting an EXISTING SSD is gated exactly like demoting one
 * in updateUser: only the Key User, and never themselves.
 */
export async function deleteUser(prisma: PrismaClient, env: AppEnv, actor: AuthUser, id: string) {
  const existing = await prisma.user.findUnique({ where: { id }, include: { role: true } });
  if (!existing) throw new NotFoundError(`User ${id} not found`);

  if (existing.role.name === 'SSD') {
    if (!isSsdKeyUser(env, actor)) {
      throw new ForbiddenError('Only the Key User can delete an SSD user.');
    }
    if (actor.id === id) {
      throw new ForbiddenError('The Key User cannot delete themselves.');
    }
  }

  await prisma.user.delete({ where: { id } });

  logAction(prisma, {
    action: 'USER_DELETED',
    userId: actor.id,
    userEmail: actor.email,
    entityType: 'User',
    entityId: id,
    detail: `${actor.displayName} deleted user "${existing.displayName}" (${existing.username}, role ${existing.role.name})`,
  });
}
