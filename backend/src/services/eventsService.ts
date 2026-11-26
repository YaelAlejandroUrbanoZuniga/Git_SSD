import { randomUUID } from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import { BusinessRuleError, NotFoundError, ValidationError } from '../domain/errors';
import { atNoonUTC, todayLocalISO, toNoonUTCOrNull } from '../domain/constants';
import type { AuthUser } from '../middleware/auth';
import { createSupplier, type CreateSupplierInput } from './suppliersService';
import { notifyTeam } from './notificationsService';
import { logAction } from './auditService';

const eventInclude = {
  productCategory: true,
  supplierEntries: true,
  b2bMeetings: true,
  notes: { orderBy: { createdAt: 'asc' } },
  // Count only — the prospect list can run to hundreds of rows per event and has
  // its own endpoint (GET /api/events/:id/prospects). Embedding it here would
  // make every event list payload carry data no event card renders.
  _count: { select: { prospects: true } },
} satisfies Prisma.EventInclude;

type EventWithRelations = Prisma.EventGetPayload<{ include: typeof eventInclude }>;

function toEventDTO(e: EventWithRelations) {
  return {
    id: e.id,
    name: e.name,
    dateStart: e.dateStart,
    dateEnd: e.dateEnd,
    location: e.location,
    organizer: e.organizer,
    ...(e.contactName != null ? { contactName: e.contactName } : {}),
    ...(e.contactEmail != null ? { contactEmail: e.contactEmail } : {}),
    ...(e.contactPhone != null ? { contactPhone: e.contactPhone } : {}),
    status: e.status,
    description: e.description,
    type: e.productCategory.name,
    // computed — kept consistent with entries by construction
    suppliersRegistered: e.supplierEntries.length,
    // Pre-event prospects — a different number from suppliersRegistered on
    // purpose: a prospect is a company that MIGHT attend, a registered supplier
    // is one that filled the form. `?? 0` covers a mocked client without _count.
    prospectsRegistered: e._count?.prospects ?? 0,
    supplierEntries: e.supplierEntries.map(en => ({
      supplierId: en.supplierId,
      b2bMeeting: en.b2bMeeting,
      status: en.status,
      result: en.result,
    })),
    b2bMeetings: e.b2bMeetings.map(m => ({
      time: m.time,
      stand: m.stand,
      companyName: m.companyName,
      supplierId: m.supplierId ?? '',
      commodity: m.commodity,
      attendeeManager: m.attendeeManager,
      attendeeBuyer: m.attendeeBuyer,
      duration: m.duration,
      status: m.status,
    })),
    objective: e.objective,
    topCountry: e.topCountry,
    notes: e.notes.map(n => ({
      id: n.id, text: n.text, author: n.author, authorId: n.authorId, role: n.role, date: n.date,
    })),
  };
}

export async function listEvents(prisma: PrismaClient) {
  const rows = await prisma.event.findMany({ include: eventInclude, orderBy: { dateStart: 'asc' } });
  return rows.map(toEventDTO);
}

export async function getEventById(prisma: PrismaClient, id: string) {
  const row = await prisma.event.findUnique({ where: { id }, include: eventInclude });
  if (!row) throw new NotFoundError(`Event ${id} not found`);
  return toEventDTO(row);
}

interface EventInput {
  name: string;
  dateStart: string;
  dateEnd: string;
  location: string;
  organizer: string;
  contactName?: string | null;
  contactEmail?: string | null;
  contactPhone?: string | null;
  status: 'Upcoming' | 'Ongoing' | 'Completed' | 'Canceled';
  description?: string;
  type: 'Direct' | 'Indirect';
  objective?: string;
  topCountry?: string;
}

/**
 * Events never start life Canceled, and Canceled is only reachable from
 * Upcoming, strictly before the event's own start date — see `assertCancelable`.
 */
function rejectCanceledOnCreate(status: EventInput['status']) {
  if (status === 'Canceled') {
    throw new BusinessRuleError('An event cannot be created with status Canceled');
  }
}

/**
 * An event can move to Canceled only from Upcoming, and only strictly before
 * `dateStart` — on the start day itself it can no longer be canceled.
 * `dateStart` is a free NVarChar, so it is parsed defensively (`toNoonUTCOrNull`)
 * instead of trusted to always be `YYYY-MM-DD`.
 */
function assertCancelable(event: { status: string; dateStart: string }) {
  if (event.status !== 'Upcoming') {
    throw new BusinessRuleError('only Upcoming events can be canceled');
  }
  const start = toNoonUTCOrNull(event.dateStart);
  if (!start) {
    throw new BusinessRuleError(
      `Cannot cancel: the event's start date ("${event.dateStart}") could not be parsed`,
    );
  }
  if (atNoonUTC(todayLocalISO()) >= start) {
    throw new BusinessRuleError('the event already started or starts today');
  }
}

export async function createEvent(
  prisma: PrismaClient,
  input: EventInput,
  actor?: AuthUser,
  requestId?: string,
) {
  if (!input.name?.trim()) throw new ValidationError('Event name is required');
  rejectCanceledOnCreate(input.status);
  const row = await prisma.event.create({
    data: {
      id: `evt-${randomUUID()}`,
      name: input.name.trim(),
      dateStart: input.dateStart,
      dateEnd: input.dateEnd,
      location: input.location,
      organizer: input.organizer,
      contactName: input.contactName ?? null,
      contactEmail: input.contactEmail ?? null,
      contactPhone: input.contactPhone ?? null,
      status: input.status,
      description: input.description ?? '',
      productCategory: { connect: { name: input.type } },
      objective: input.objective ?? '',
      topCountry: input.topCountry ?? '',
    },
    include: eventInclude,
  });

  // Notify the team — never let a notification failure break the create.
  try {
    await notifyTeam(prisma, {
      message: `New event registered: ${row.name} (${row.dateStart} – ${row.dateEnd})`,
      type: 'info',
      category: 'event_created',
      link: `/events/${row.id}`,
      excludeUserId: actor?.id ?? null,
    });
  } catch (err) {
    console.error('[notify] createEvent notification failed:', err);
  }

  // Audit trail: suppliers are covered by T_Supplier_History, events are not.
  logAction(prisma, {
    action: 'EVENT_CREATED',
    requestId,
    userId: actor?.id ?? null,
    entityType: 'Event',
    entityId: row.id,
    detail: `Event "${row.name}" created (${row.dateStart} – ${row.dateEnd}, ${row.location})`,
  });

  return toEventDTO(row);
}

export async function updateEvent(
  prisma: PrismaClient,
  id: string,
  patch: Partial<EventInput>,
  actor?: AuthUser,
) {
  const existing = await prisma.event.findUnique({ where: { id } });
  if (!existing) throw new NotFoundError(`Event ${id} not found`);

  if (patch.status !== undefined && patch.status !== existing.status) {
    // Canceled is terminal — no transition out of it, not even to re-cancel.
    if (existing.status === 'Canceled') {
      throw new BusinessRuleError('a canceled event is terminal and cannot change status');
    }
    if (patch.status === 'Canceled') {
      assertCancelable(existing);
    }
  }

  // `type` maps to the ProductCategory FK.
  const { type, ...rest } = patch;
  // What this save actually writes. `eventPatchSchema` is `.partial()`, so `{}`
  // is a valid body — and it used to notify the whole team about a change that
  // never happened. Same guard updateSupplier applies with changedFields.
  const changedFields = Object.keys(patch);
  const row = await prisma.event.update({
    where: { id },
    data: {
      ...rest,
      ...(type ? { productCategory: { connect: { name: type } } } : {}),
    },
    include: eventInclude,
  });

  // Same pattern as createEvent — never let a notification failure break the edit.
  if (changedFields.length > 0) {
    try {
      await notifyTeam(prisma, {
        message: `Event updated: ${row.name}`,
        type: 'info',
        category: 'event_updated',
        link: `/events/${row.id}`,
        excludeUserId: actor?.id ?? null,
      });
    } catch (err) {
      console.error('[notify] updateEvent notification failed:', err);
    }
  }

  return toEventDTO(row);
}

/** Form A — register a new supplier from a scouting event. */
export async function addSupplierToEvent(
  prisma: PrismaClient,
  eventId: string,
  input: Omit<CreateSupplierInput, 'entrySource' | 'scoutingInput'> & {
    b2bMeeting?: boolean;
    status?: 'Accepted' | 'Rejected' | 'Cancelled';
    result?: 'Included' | 'Not Included';
  },
  actor: AuthUser,
) {
  const event = await prisma.event.findUnique({ where: { id: eventId } });
  if (!event) throw new NotFoundError(`Event ${eventId} not found`);
  if (event.status === 'Canceled') {
    throw new BusinessRuleError('Cannot add a supplier to a canceled event');
  }

  // The event link commits in the SAME transaction as the supplier: if it fails,
  // the supplier is rolled back too, instead of leaving one with a consumed folio
  // and no relation to the event it was registered from (the user would retry and
  // create a duplicate).
  return createSupplier(
    prisma,
    { ...input, entrySource: 'Scouting Event', scoutingInput: event.name },
    actor,
    async (tx, supplierId) => {
      await tx.eventSupplierEntry.create({
        data: {
          eventId,
          supplierId,
          b2bMeeting: input.b2bMeeting ?? false,
          status: input.status ?? 'Accepted',
          result: input.result ?? 'Included',
        },
      });
    },
  );
}
