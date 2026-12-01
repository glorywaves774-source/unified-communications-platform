import { describe, expect, it } from 'vitest';
import { STARTER_USSD, detectNetwork, firstWord, ussdStep, validateUssd } from '../src/engagement.js';

describe('Ghana networks', () => {
  it('detects MTN, Telecel and AirtelTigo by prefix', () => {
    expect(detectNetwork('+233244123456')).toBe('mtn'); expect(detectNetwork('+233554123456')).toBe('mtn');
    expect(detectNetwork('+233204123456')).toBe('telecel'); expect(detectNetwork('+233504123456')).toBe('telecel');
    expect(detectNetwork('+233264123456')).toBe('airteltigo'); expect(detectNetwork('+233574123456')).toBe('airteltigo');
    expect(detectNetwork('+447700900123')).toBeNull();
  });
  it('reads keywords case-insensitively', () => { expect(firstWord('  join  now')).toBe('JOIN'); expect(firstWord('Stop!')).toBe('STOP'); });
});

describe('USSD engine', () => {
  const base = { phone: '+233244123456', org: 'Akwaaba Shop' };
  it('accepts the starter app and rejects broken definitions', () => {
    expect(validateUssd(STARTER_USSD)).toEqual([]);
    expect(validateUssd({ start: 'x', nodes: {} })[0]).toMatch(/1–60 screens/);
    expect(validateUssd({ start: 'a', nodes: { a: { type: 'menu', text: 'Hi', options: [{ key: '1', label: 'Go', next: 'nowhere' }] } } }).join()).toMatch(/does not exist/);
    const long = { start: 'a', nodes: { a: { type: 'menu', text: 'x'.repeat(150), options: [{ key: '1', label: 'y'.repeat(40), next: 'a' }] } } };
    expect(validateUssd(long).join()).toMatch(/USSD screen shows about 182/);
  });
  it('walks menu → input → payment confirmation', () => {
    let s = ussdStep(STARTER_USSD, null, '', base);
    expect(s.text).toBe('Welcome to Akwaaba Shop\n1. Make a payment\n2. Opening hours'); expect(s.end).toBe(false);
    s = ussdStep(STARTER_USSD, s.state, '9', base); expect(s.text).toMatch(/^Invalid choice\./);
    s = ussdStep(STARTER_USSD, s.state, '1', base); expect(s.text).toBe('Enter amount (GHS)');
    s = ussdStep(STARTER_USSD, s.state, 'abc', base); expect(s.text).toMatch(/between 1 and 10,000/);
    s = ussdStep(STARTER_USSD, s.state, '25.5', base); expect(s.text).toBe('Pay GHS 25.50 to Akwaaba Shop?\n1. Confirm\n2. Cancel');
    const pay = ussdStep(STARTER_USSD, s.state, '1', base);
    expect(pay.end).toBe(true); expect(pay.payment).toEqual({ amount: 25.5, description: 'USSD payment' });
    expect(ussdStep(STARTER_USSD, s.state, '2', base)).toMatchObject({ end: true, text: 'Payment cancelled.' });
  });
  it('ends the session after three invalid entries', () => {
    let s = ussdStep(STARTER_USSD, null, '', base);
    for (let i = 0; i < 2; i++) { s = ussdStep(STARTER_USSD, s.state, 'x', base); expect(s.end).toBe(false); }
    expect(ussdStep(STARTER_USSD, s.state, 'x', base)).toMatchObject({ end: true });
  });
});
