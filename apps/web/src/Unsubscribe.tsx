import { useState } from 'react';
import { API } from './api';

/** Public page behind the "Opt out" link in marketing SMS. No sign-in needed; the link itself is signed. */
export function Unsubscribe({ token }: { token: string }) {
  const [state, setState] = useState<'ask' | 'busy' | 'done' | 'error'>('ask'); const [info, setInfo] = useState<any>(null); const [error, setError] = useState('');
  async function confirm() {
    setState('busy');
    try {
      const r = await fetch(`${API}/api/v1/public/unsubscribe`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }) });
      const data = await r.json(); if (!r.ok) throw new Error(data.message || 'This link is not valid.');
      setInfo(data); setState('done');
    } catch (e) { setError(e instanceof Error ? e.message : 'Something went wrong.'); setState('error'); }
  }
  return <main className="shell unsubscribe"><section className="auth-card glass" aria-live="polite">
    <div className="eyebrow">SMS PREFERENCES</div>
    {state === 'done' ? <><h1>You're unsubscribed</h1><p>{info.phone} will no longer receive messages from <b>{info.organisation}</b> through this platform.</p></>
      : state === 'error' ? <><h1>Link not valid</h1><p>{error}</p></>
      : <><h1>Stop these messages?</h1><p>Confirm below and this number will be removed from the sender's marketing list.</p><button className="auth-button primary" onClick={confirm} disabled={state === 'busy'}>{state === 'busy' ? 'Unsubscribing…' : 'Unsubscribe'}</button></>}
  </section></main>;
}
