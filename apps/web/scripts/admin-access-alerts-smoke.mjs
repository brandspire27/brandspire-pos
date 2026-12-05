import assert from 'node:assert/strict';
import {
  initialAlertState, markAlertsDelivered, markAlertsRead, parseAlertState, undeliveredAlerts, unreadAlerts
} from '../app/admin/alerts/alert-state.ts';
import { playAccessAlertRing } from '../app/admin/alerts/alert-effects.ts';

const pending = (kind, key, createdAt) => ({ kind, key: kind + ':' + key, createdAt, label: kind + ' fixture' });
const earlier = pending('OWNER', 'old', '2026-12-05T09:00:00.000Z');
const initial = { checkedAt: '2026-12-05T09:01:00.000Z', pendingCount: 1, items: [earlier] };
const started = initialAlertState(initial.checkedAt);
assert.deepEqual(unreadAlerts(initial, started), [earlier]);
assert.deepEqual(undeliveredAlerts(initial, started), []);

const newOwner = pending('OWNER', 'new-owner', '2026-12-05T09:01:03.000Z');
const newSales = pending('SALES', 'new-sales', '2026-12-05T09:01:03.000Z');
const newer = { checkedAt: '2026-12-05T09:01:30.000Z', pendingCount: 3, items: [newOwner, newSales, earlier] };
assert.deepEqual(undeliveredAlerts(newer, started), [newOwner, newSales]);
const delivered = markAlertsDelivered(started, [newOwner, newSales]);
const shownOnDesktop = markAlertsDelivered(started, [newOwner], 'desktopKeys');
assert.deepEqual(undeliveredAlerts(newer, shownOnDesktop), [newOwner, newSales], 'A silent desktop notice does not suppress the ring');
assert.deepEqual(undeliveredAlerts(newer, shownOnDesktop, 'desktopKeys'), [newSales]);
const reloaded = parseAlertState(JSON.stringify(delivered));
assert.deepEqual(undeliveredAlerts(newer, reloaded), [], 'A reopened/admin second tab does not replay the same ring');
assert.deepEqual(unreadAlerts(newer, reloaded), newer.items);
const oneRead = markAlertsRead(reloaded, newer, newOwner.key);
assert.deepEqual(unreadAlerts(newer, oneRead), [newSales, earlier]);

const allRead = markAlertsRead(oneRead, newer);
assert.deepEqual(unreadAlerts(newer, allRead), []);
assert.deepEqual(undeliveredAlerts(newer, allRead), []);
const after = pending('SALES', 'after', '2026-12-05T09:01:31.000Z');
const afterFeed = { checkedAt: '2026-12-05T09:02:00.000Z', pendingCount: 4, items: [after, ...newer.items] };
assert.deepEqual(undeliveredAlerts(afterFeed, allRead), [after], 'A late applicant remains new after dismissing earlier rows');
assert.equal(markAlertsRead(allRead, initial).readThrough, allRead.readThrough, 'Outdated inbox cannot reset the dismissal point');
assert.equal(parseAlertState('garbage'), null);
assert.equal(parseAlertState('{"startedAt":"yesterday"}'), null);
assert.equal(parseAlertState(JSON.stringify({ ...delivered, readKeys: ['bad', 42, newSales.key] })).readKeys.length, 1);

const oscillators = [];
const connectable = { connect() { return this; }, disconnect() {} };
const stopRing = playAccessAlertRing({
  currentTime: 1,
  destination: connectable,
  createGain: () => ({ ...connectable, gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} } }),
  createOscillator() {
    const oscillator = {
      ...connectable, frequency: { value: 0 }, stops: [],
      start(t) { this.startAt = t; }, stop(t) { this.stops.push(t); }
    };
    oscillators.push(oscillator);
    return oscillator;
  }
});
assert.deepEqual(oscillators.map(note => note.frequency.value), [880, 1175, 880, 1175]);
assert.ok(oscillators.every(note => note.stops[0] > note.startAt));
stopRing();
assert.ok(oscillators.every(note => note.stops.length === 2));
console.log('Admin access alert state and ring schedule checks passed.');
