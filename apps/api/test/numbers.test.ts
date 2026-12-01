import { describe, expect, it } from 'vitest';
import { addMonth, isOpen, routeCall, validHours } from '../src/numbers.js';

const hours = { days: [1, 2, 3, 4, 5], open: '08:00', close: '17:00' };
const sub = { open_action: 'forward' as const, open_target: '+233244123456', after_action: 'voicemail' as const, after_target: null, hours, greeting: 'Please leave a message.', record_calls: false };

describe('virtual numbers: hours and call routing', () => {
  it('knows Ghana business hours (GMT), weekends and closing time', () => {
    expect(isOpen(hours, new Date('2026-12-01T09:00:00Z'))).toBe(true);   // Tuesday
    expect(isOpen(hours, new Date('2026-12-01T17:00:00Z'))).toBe(false);  // closing time
    expect(isOpen(hours, new Date('2026-12-01T07:59:00Z'))).toBe(false);
    expect(isOpen(hours, new Date('2026-12-06T10:00:00Z'))).toBe(false);  // Sunday
    expect(isOpen({ ...hours, days: [7] }, new Date('2026-12-06T10:00:00Z'))).toBe(true);
    expect(isOpen({ ...hours, always_open: true }, new Date('2026-12-06T03:00:00Z'))).toBe(true);
  });
  it('validates hours', () => {
    expect(validHours(hours)).toBe(true);
    expect(validHours({ ...hours, open: '18:00' })).toBe(false);
    expect(validHours({ ...hours, days: [0] })).toBe(false);
    expect(validHours({ ...hours, days: [1, 1] })).toBe(false);
  });
  it('forwards in hours and takes voicemail after hours', () => {
    expect(routeCall(sub, new Date('2026-12-01T09:00:00Z'))).toEqual({ action: 'forward', to: '+233244123456', record: false, open: true });
    expect(routeCall(sub, new Date('2026-12-01T20:00:00Z'))).toEqual({ action: 'voicemail', say: 'Please leave a message.', record: true, open: false });
  });
  it('renews monthly, keeping month-end dates sensible', () => {
    expect(addMonth(new Date('2026-01-31T10:00:00Z')).toISOString()).toBe('2026-02-28T10:00:00.000Z');
    expect(addMonth(new Date('2026-12-15T10:00:00Z')).toISOString()).toBe('2027-01-15T10:00:00.000Z');
  });
});
