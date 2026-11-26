import { beforeEach, describe, expect, it } from 'vitest';
import {
  addSupplierToEvent,
  createEvent,
  updateEvent,
} from '../../src/services/eventsService';
import { importProspects } from '../../src/services/eventProspectsService';
import { BusinessRuleError } from '../../src/domain/errors';
import type { AuthUser } from '../../src/middleware/auth';
import { asPrisma, createMockPrisma, fakeEventRow, type MockPrisma } from '../helpers/mockPrisma';

const actor: AuthUser = { id: 'u1', username: 'ana.garcia', displayName: 'Ana García', role: 'SSD' };

/** Local-calendar date `n` days from today, matching `todayLocalISO`'s definition. */
function daysFromToday(n: number): string {
  const d = new Date();
  d.setDate(d.getDate() + n);
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${month}-${day}`;
}

describe('event cancellation rules', () => {
  let mock: MockPrisma;

  beforeEach(() => {
    mock = createMockPrisma();
  });

  it('creating an event with status Canceled is rejected', async () => {
    await expect(
      createEvent(asPrisma(mock), {
        name: 'New Event', dateStart: daysFromToday(10), dateEnd: daysFromToday(11),
        location: 'CDMX', organizer: '', status: 'Canceled', type: 'Direct',
      }, actor),
    ).rejects.toBeInstanceOf(BusinessRuleError);
    expect(mock.event.create).not.toHaveBeenCalled();
  });

  it('cancels an Upcoming event whose start date is in the future', async () => {
    const existing = fakeEventRow({ status: 'Upcoming', dateStart: daysFromToday(5) });
    mock.event.findUnique.mockResolvedValue(existing);
    mock.event.update.mockResolvedValue({ ...existing, status: 'Canceled' });

    const updated = await updateEvent(asPrisma(mock), 'evt-1', { status: 'Canceled' }, actor);

    expect(updated.status).toBe('Canceled');
    expect(mock.event.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'Canceled' }) }),
    );
  });

  it('cancelling an Ongoing event is rejected', async () => {
    mock.event.findUnique.mockResolvedValue(
      fakeEventRow({ status: 'Ongoing', dateStart: daysFromToday(5) }),
    );
    await expect(
      updateEvent(asPrisma(mock), 'evt-1', { status: 'Canceled' }, actor),
    ).rejects.toBeInstanceOf(BusinessRuleError);
    expect(mock.event.update).not.toHaveBeenCalled();
  });

  it('cancelling a Completed event is rejected', async () => {
    mock.event.findUnique.mockResolvedValue(
      fakeEventRow({ status: 'Completed', dateStart: daysFromToday(-20) }),
    );
    await expect(
      updateEvent(asPrisma(mock), 'evt-1', { status: 'Canceled' }, actor),
    ).rejects.toBeInstanceOf(BusinessRuleError);
    expect(mock.event.update).not.toHaveBeenCalled();
  });

  it('cancelling an Upcoming event that starts today is rejected', async () => {
    mock.event.findUnique.mockResolvedValue(
      fakeEventRow({ status: 'Upcoming', dateStart: daysFromToday(0) }),
    );
    await expect(
      updateEvent(asPrisma(mock), 'evt-1', { status: 'Canceled' }, actor),
    ).rejects.toBeInstanceOf(BusinessRuleError);
    expect(mock.event.update).not.toHaveBeenCalled();
  });

  it('cancelling an Upcoming event whose start date already passed is rejected', async () => {
    mock.event.findUnique.mockResolvedValue(
      fakeEventRow({ status: 'Upcoming', dateStart: daysFromToday(-1) }),
    );
    await expect(
      updateEvent(asPrisma(mock), 'evt-1', { status: 'Canceled' }, actor),
    ).rejects.toBeInstanceOf(BusinessRuleError);
    expect(mock.event.update).not.toHaveBeenCalled();
  });

  it('cancelling an event with an unparseable start date is rejected', async () => {
    mock.event.findUnique.mockResolvedValue(
      fakeEventRow({ status: 'Upcoming', dateStart: 'not-a-date' }),
    );
    await expect(
      updateEvent(asPrisma(mock), 'evt-1', { status: 'Canceled' }, actor),
    ).rejects.toBeInstanceOf(BusinessRuleError);
    expect(mock.event.update).not.toHaveBeenCalled();
  });

  it('a canceled event rejects any further status change', async () => {
    mock.event.findUnique.mockResolvedValue(
      fakeEventRow({ status: 'Canceled', dateStart: daysFromToday(5) }),
    );
    await expect(
      updateEvent(asPrisma(mock), 'evt-1', { status: 'Upcoming' }, actor),
    ).rejects.toBeInstanceOf(BusinessRuleError);
    expect(mock.event.update).not.toHaveBeenCalled();
  });

  it('other fields on a canceled event stay editable', async () => {
    const existing = fakeEventRow({ status: 'Canceled', dateStart: daysFromToday(5) });
    mock.event.findUnique.mockResolvedValue(existing);
    mock.event.update.mockResolvedValue({ ...existing, location: 'Monterrey, Mexico' });

    const updated = await updateEvent(
      asPrisma(mock), 'evt-1', { location: 'Monterrey, Mexico' }, actor,
    );
    expect(updated.location).toBe('Monterrey, Mexico');
  });

  it('adding a supplier to a canceled event is rejected', async () => {
    mock.event.findUnique.mockResolvedValue(fakeEventRow({ status: 'Canceled' }));
    await expect(
      addSupplierToEvent(asPrisma(mock), 'evt-1', { name: 'Acme Co', commodity: 'Machining' }, actor),
    ).rejects.toBeInstanceOf(BusinessRuleError);
  });

  it('importing prospects into a canceled event is rejected', async () => {
    mock.event.findUnique.mockResolvedValue(fakeEventRow({ status: 'Canceled' }));
    await expect(
      importProspects(asPrisma(mock), 'evt-1', [{ companyName: 'Acme Co' }], actor),
    ).rejects.toBeInstanceOf(BusinessRuleError);
    expect(mock.eventProspect.createMany).not.toHaveBeenCalled();
  });
});
