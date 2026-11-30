import { describe, expect, it } from 'vitest';
import { nextRun, normalisePhone, optOutToken, renderMessage, smsSegments, verifyOptOutToken } from '../src/messaging.js';

describe('messaging helpers', () => {
  it('normalises Ghana numbers', () => {
    expect(normalisePhone('024 412 3456')).toBe('+233244123456');
    expect(normalisePhone('233244123456')).toBe('+233244123456');
    expect(normalisePhone('00233244123456')).toBe('+233244123456');
    expect(normalisePhone('+44 20 7946 0958')).toBe('+442079460958');
    expect(normalisePhone('hello')).toBeNull();
  });
  it('counts GSM-7 and Unicode segments like carriers do', () => {
    expect(smsSegments('a'.repeat(160))).toMatchObject({ encoding: 'GSM-7', segments: 1 });
    expect(smsSegments('a'.repeat(161))).toMatchObject({ segments: 2 });
    expect(smsSegments('a'.repeat(306))).toMatchObject({ segments: 2 });
    expect(smsSegments('a'.repeat(307))).toMatchObject({ segments: 3 });
    expect(smsSegments('€'.repeat(80))).toMatchObject({ encoding: 'GSM-7', units: 160, segments: 1 });
    expect(smsSegments('ɛ'.repeat(70))).toMatchObject({ encoding: 'UCS-2', segments: 1 });
    expect(smsSegments('ɛ'.repeat(71))).toMatchObject({ segments: 2 });
    expect(smsSegments('')).toMatchObject({ segments: 0 });
  });
  it('fills merge fields and blanks unknown ones', () => {
    const c = { phone_number: '+233244123456', full_name: 'Kwame Asante Mensah', custom_fields: { balance: 25 } };
    expect(renderMessage('Hi {first_name} {last_name}, GHS {custom.balance} {unknown}.', c)).toBe('Hi Kwame Asante Mensah, GHS 25 .');
    expect(renderMessage('{ name } / {phone}', c)).toBe('Kwame Asante Mensah / +233244123456');
  });
  it('signs and verifies unsubscribe tokens', () => {
    const id = '0b6f3c1e-1d2a-4f5b-9c8d-7e6f5a4b3c2d';
    const t = optOutToken(id);
    expect(verifyOptOutToken(t)).toBe(id);
    expect(verifyOptOutToken(t.replace(/.$/, c => (c === 'A' ? 'B' : 'A')))).toBeNull();
    expect(verifyOptOutToken('garbage')).toBeNull();
  });
  it('computes the next run and skips missed runs', () => {
    const start = new Date('2026-01-31T08:00:00Z');
    expect(nextRun(start, 'none')).toBeNull();
    expect(nextRun(start, 'monthly', start).toISOString()).toBe('2026-02-28T08:00:00.000Z');
    expect(nextRun(start, 'weekly', new Date('2026-02-20T00:00:00Z')).toISOString()).toBe('2026-02-21T08:00:00.000Z');
  });
});
