import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('@/')) {
      return nextResolve(new URL('../' + specifier.slice(2) + '.ts', import.meta.url).href, context);
    }
    return nextResolve(specifier, context);
  },
});
const { sessionAvailability, generateAvailableSlots, evaluateRequestedSlot } =
  await import('../lib/scheduling/schedule.ts');

const slot = { start: 600, end: 660 };
const publicBooking = (id, participantCount, overrides = {}) => ({
  ...slot, id, sessionType: 'PUBLIC', serviceId: 7, capacity: 8,
  participantCount, ...overrides,
});
const context = (appointments = [], count = 1, capacity = 8) => ({
  date: '2027-01-04',
  availablePeriods: [{ start: 540, end: 780 }],
  appointmentPeriods: appointments,
  timeOffPeriods: [],
  blockedPeriods: appointments,
  publicSession: { serviceId: 7, capacity, participantCount: count },
});
test('first public booking opens a session', () => {
  assert.deepEqual(sessionAvailability(context([], 3), slot), { ok: true, capacity: 8, remaining: 8 });
});
test('combined reservations can fill but never exceed capacity', () => {
  const bookings = [publicBooking(1, 3), publicBooking(2, 2)];
  assert.equal(sessionAvailability(context(bookings, 3), slot).ok, true);
  assert.equal(sessionAvailability(context(bookings, 4), slot).ok, false);
  assert.equal(sessionAvailability(context([...bookings, publicBooking(3, 3)], 1), slot).ok, false);
});
test('private, different service, and partial overlaps are rejected', () => {
  for (const overrides of [{ sessionType: 'PRIVATE' }, { serviceId: 99 }, { start: 605, end: 665 }]) {
    assert.equal(sessionAvailability(context([publicBooking(1, 1, overrides)]), slot).ok, false);
  }
  const privateContext = { ...context([publicBooking(1, 1)]), publicSession: undefined };
  assert.equal(sessionAvailability(privateContext, slot).ok, false);
  assert.equal(sessionAvailability(privateContext, { start: 660, end: 720 }).ok, true);
});
test('existing snapshot controls capacity even if service capacity changes', () => {
  const c = context([publicBooking(1, 6)], 3, 20);
  assert.equal(sessionAvailability(c, slot).capacity, 8);
  assert.equal(sessionAvailability(c, slot).ok, false);
});
test('editing an appointment keeps its capacity snapshot and excludes its own seats', () => {
  const c = { ...context([], 8, 20), excludedAppointment: publicBooking(1, 2) };
  assert.deepEqual(sessionAvailability(c, slot), { ok: true, capacity: 8, remaining: 8 });
});
test('slots offer exact public sessions with remaining seats, not overlaps', () => {
  const c = context([publicBooking(1, 5)], 3);
  const result = generateAvailableSlots(c, 60);
  assert.equal(result.find(s => s.startTime === '10:00').remainingParticipants, 3);
  assert.equal(result.some(s => s.startTime === '10:05'), false);
  assert.equal(evaluateRequestedSlot(c, 600, 60).ok, true);
  assert.equal(evaluateRequestedSlot(context([publicBooking(1, 8)]), 600, 60).ok, false);
});
test('staff time off still blocks a matching public session', () => {
  const c = { ...context([publicBooking(1, 1)]), timeOffPeriods: [{ ...slot, reason: 'Break' }] };
  assert.equal(evaluateRequestedSlot(c, 600, 60).ok, false);
});
