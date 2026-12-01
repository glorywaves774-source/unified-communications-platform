import { useEffect, useState, type FormEvent } from 'react';
import { Hash, PhoneIncoming, PhoneForwarded, Search, ShoppingCart, Database } from 'lucide-react';
import { apiFetch } from './api';
import type { AuthState } from './App';

const err = (e: unknown, f: string) => (e instanceof Error ? e.message : f);
const ghs = (v: unknown) => `GHS ${Number(v || 0).toFixed(2)}`;
/** +233302123456 → 030 212 3456 ; +233800000101 → 0800 000 101 */
export const pretty = (e164: string) => {
  const m = /^\+233(\d{9})$/.exec(e164); if (!m) return e164;
  const d = '0' + m[1];
  return d.startsWith('0800') ? `${d.slice(0, 4)} ${d.slice(4, 7)} ${d.slice(7)}` : `${d.slice(0, 3)} ${d.slice(3, 6)} ${d.slice(6)}`;
};
const TYPE: Record<string, string> = { geographic: 'Landline (city)', toll_free: 'Toll-free 0800', mobile: 'Mobile range', national: 'National' };
const ACTION: Record<string, string> = { forward: 'Ring a phone', ivr: 'Play an IVR menu', queue: 'Send to a contact-centre queue', voicemail: 'Take a voicemail', announcement: 'Play a message and hang up' };
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export function NumbersPanel({ auth }: { auth: AuthState }) {
  const [tab, setTab] = useState<'mine' | 'get'>('mine');
  const [mine, setMine] = useState<any[]>([]); const [flows, setFlows] = useState<any[]>([]); const [queues, setQueues] = useState<any[]>([]);
  const [notice, setNotice] = useState(''); const [busy, setBusy] = useState(false); const [sel, setSel] = useState('');
  async function load() { const r = await apiFetch('/api/v1/numbers').catch(() => null); if (r) { setMine(r.numbers); setFlows(r.ivrFlows); setQueues(r.queues); if (!r.numbers.length) setTab(t => t); } }
  useEffect(() => { load(); }, [auth.activeOrganisationId]);
  async function run(fn: () => Promise<string | void>, f: string) { setBusy(true); setNotice(''); try { const m = await fn(); await load(); if (m) setNotice(m); } catch (e) { setNotice(err(e, f)); } finally { setBusy(false); } }
  const current = mine.find(n => n.id === sel);

  return <section className="sms-panel glass" aria-labelledby="numbers-title">
    <div className="billing-head"><div><div className="eyebrow">VIRTUAL NUMBERS</div><h2 id="numbers-title">A business number, <em>anywhere.</em></h2>
      <p>Rent an Accra or Kumasi landline number or a toll-free 0800 number. Calls ring your mobile, an IVR menu or your contact-centre queue during opening hours and go to voicemail after hours. Texts to SMS-capable numbers land in your inbox.</p></div><PhoneIncoming size={34} /></div>
    <div className="studio-tabs" role="tablist" aria-label="Virtual number sections">
      <button role="tab" type="button" aria-selected={tab === 'mine'} className={tab === 'mine' ? 'selected' : ''} onClick={() => { setTab('mine'); setNotice(''); }}><Hash size={14} /> My numbers ({mine.length})</button>
      <button role="tab" type="button" aria-selected={tab === 'get'} className={tab === 'get' ? 'selected' : ''} onClick={() => { setTab('get'); setNotice(''); }}><ShoppingCart size={14} /> Get a number</button>
    </div>
    {tab === 'mine' && (mine.length === 0 ? <p className="empty-copy">You have no numbers yet. <button type="button" className="link-button" onClick={() => setTab('get')}>Get a number</button></p> :
      <div className="studio-grid">
        <div className="payment-list"><div className="eyebrow">YOUR NUMBERS</div>
          {mine.map(n => <div className="payment-row" key={n.id}><PhoneIncoming size={15} /><span><b>{pretty(n.e164)}{n.label ? ` · ${n.label}` : ''}</b><small>{TYPE[n.number_type]}{n.region ? `, ${n.region}` : ''} · {n.capabilities.join(' + ')} · {ghs(n.monthly_price)}/month · renews {new Date(n.next_renewal_at).toLocaleDateString()} · {n.calls_30d} calls (30 days){n.is_test ? ' · TEST' : ''}</small></span>
            <strong className="row-actions"><span className={`pill ${n.status === 'active' ? 'on' : ''}`}>{n.status === 'active' ? 'ACTIVE' : 'SUSPENDED'}</span><button type="button" className="link-button" onClick={() => setSel(sel === n.id ? '' : n.id)}>{sel === n.id ? 'Close' : 'Settings'}</button></strong></div>)}
          {mine.some(n => n.status === 'suspended') && <p className="studio-warning">A suspended number doesn't take calls. Top up your wallet: it renews automatically within the hour, and is released after 7 days suspended.</p>}
        </div>
        {current ? <NumberSettings key={current.id} n={current} flows={flows} queues={queues} busy={busy} run={run} /> : <div className="payment-form"><p className="empty-copy">Choose “Settings” on a number to set how calls are answered.</p></div>}
      </div>)}
    {tab === 'get' && <GetNumber busy={busy} run={async (fn, f) => { await run(fn, f); }} onDone={() => setTab('mine')} />}
    {notice && <div className="auth-message" role="status">{notice}</div>}
  </section>;
}

function TargetPicker({ id, action, value, onChange, flows, queues }: { id: string; action: string; value: string; onChange: (v: string) => void; flows: any[]; queues: any[] }) {
  if (action === 'forward') return <><label htmlFor={id}>Phone to ring</label><input id={id} value={value} onChange={e => onChange(e.target.value)} placeholder="024 123 4567" required /></>;
  if (action === 'ivr') return <><label htmlFor={id}>IVR menu</label><select id={id} value={value} onChange={e => onChange(e.target.value)} required><option value="">{flows.length ? 'Choose…' : 'Publish an IVR flow under Voice & IVR first'}</option>{flows.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}</select></>;
  if (action === 'queue') return <><label htmlFor={id}>Queue</label><select id={id} value={value} onChange={e => onChange(e.target.value)} required><option value="">{queues.length ? 'Choose…' : 'Create a queue under Contact centre first'}</option>{queues.map(q => <option key={q.id} value={q.id}>{q.name}</option>)}</select></>;
  return null;
}

function NumberSettings({ n, flows, queues, busy, run }: { n: any; flows: any[]; queues: any[]; busy: boolean; run: (fn: () => Promise<string | void>, f: string) => Promise<void> }) {
  const [f, setF] = useState({ label: n.label || '', openAction: n.open_action, openTarget: n.open_target || '', afterAction: n.after_action, afterTarget: n.after_target || '', greeting: n.greeting, recordCalls: n.record_calls, hours: n.hours });
  const [test, setTest] = useState<any>(null); const [when, setWhen] = useState<'now' | 'evening'>('now'); const [calls, setCalls] = useState<any[]>([]); const [confirm, setConfirm] = useState('');
  const loadCalls = () => apiFetch(`/api/v1/numbers/${n.id}/calls`).then(r => setCalls(r.calls)).catch(() => {});
  useEffect(() => { loadCalls(); }, [n.id]);
  const toggleDay = (d: number) => setF({ ...f, hours: { ...f.hours, days: f.hours.days.includes(d) ? f.hours.days.filter((x: number) => x !== d) : [...f.hours.days, d].sort() } });
  const describe = (d: any) => d.action === 'forward' ? `ring ${d.to}` : d.action === 'ivr' ? `play IVR menu ${flows.find(x => x.id === d.flowId)?.name || ''}` : d.action === 'queue' ? `go to queue ${queues.find(x => x.id === d.queueId)?.name || ''}` : d.action === 'voicemail' ? `say “${d.say}” and record a voicemail` : `say “${d.say}” and hang up`;
  return <form className="payment-form" style={{ gridColumn: 'span 2' }} onSubmit={(e: FormEvent) => { e.preventDefault(); run(async () => { await apiFetch(`/api/v1/numbers/${n.id}`, { method: 'PATCH', body: JSON.stringify({ ...f, openTarget: f.openTarget || null, afterTarget: f.afterTarget || null }) }); return 'Call settings saved.'; }, 'Could not save.'); }}>
    <div className="eyebrow">SETTINGS · {pretty(n.e164)}</div>
    <label htmlFor="num-label">Name (for you)</label><input id="num-label" value={f.label} onChange={e => setF({ ...f, label: e.target.value })} placeholder="Reception" maxLength={60} />
    <fieldset className="pick-list"><legend>Opening hours (Ghana time)</legend>
      <label className="check"><input type="checkbox" checked={Boolean(f.hours.always_open)} onChange={e => setF({ ...f, hours: { ...f.hours, always_open: e.target.checked } })} /> Open 24 hours, every day</label>
      {!f.hours.always_open && <><div className="day-row">{DAYS.map((d, i) => <label key={d} className="check"><input type="checkbox" checked={f.hours.days.includes(i + 1)} onChange={() => toggleDay(i + 1)} /> {d}</label>)}</div>
        <div className="time-row"><label htmlFor="num-open">Opens</label><input id="num-open" type="time" value={f.hours.open} onChange={e => setF({ ...f, hours: { ...f.hours, open: e.target.value } })} /><label htmlFor="num-close">Closes</label><input id="num-close" type="time" value={f.hours.close} onChange={e => setF({ ...f, hours: { ...f.hours, close: e.target.value } })} /></div></>}
    </fieldset>
    <div className="two-col">
      <div><label htmlFor="num-open-action">When open, calls…</label><select id="num-open-action" value={f.openAction} onChange={e => setF({ ...f, openAction: e.target.value, openTarget: '' })}>{Object.entries(ACTION).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        <TargetPicker id="num-open-target" action={f.openAction} value={f.openTarget} onChange={v => setF({ ...f, openTarget: v })} flows={flows} queues={queues} /></div>
      <div><label htmlFor="num-after-action">When closed, calls…</label><select id="num-after-action" value={f.afterAction} onChange={e => setF({ ...f, afterAction: e.target.value, afterTarget: '' })}>{Object.entries(ACTION).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        <TargetPicker id="num-after-target" action={f.afterAction} value={f.afterTarget} onChange={v => setF({ ...f, afterTarget: v })} flows={flows} queues={queues} /></div>
    </div>
    <label htmlFor="num-greeting">Message callers hear (voicemail / announcement)</label><textarea id="num-greeting" className="sms-textarea small" value={f.greeting} onChange={e => setF({ ...f, greeting: e.target.value })} maxLength={500} required />
    <label className="check"><input type="checkbox" checked={f.recordCalls} onChange={e => setF({ ...f, recordCalls: e.target.checked })} /> Record calls (tell callers: recording requires consent under Ghana's Data Protection Act)</label>
    <button className="auth-button primary" disabled={busy}>Save call settings</button>

    <div className="eyebrow" style={{ marginTop: 18 }}>TEST A CALL</div>
    <div className="time-row"><label className="check"><input type="radio" name="when" checked={when === 'now'} onChange={() => setWhen('now')} /> Right now</label><label className="check"><input type="radio" name="when" checked={when === 'evening'} onChange={() => setWhen('evening')} /> Tonight at 9pm</label>
      <button type="button" className="auth-button secondary" disabled={busy} onClick={() => run(async () => { const at = new Date(); if (when === 'evening') at.setUTCHours(21, 0, 0, 0); const r = await apiFetch(`/api/v1/numbers/${n.id}/test-call`, { method: 'POST', body: JSON.stringify({ from: '0244123456', at: at.toISOString() }) }); setTest(r.decision); await loadCalls(); }, 'Test failed.')}><PhoneForwarded size={14} /> Test call</button></div>
    {test && <p className="phone-preview" role="status">{test.open ? 'Open' : 'Closed'}: the call would {describe(test)}{test.record && test.action !== 'voicemail' ? ' (recorded)' : ''}.</p>}
    <div className="eyebrow" style={{ marginTop: 18 }}>RECENT CALLS</div>
    {calls.length === 0 ? <p className="empty-copy">No calls yet.</p> : calls.slice(0, 10).map(c => <div className="payment-row" key={c.id}><span /><span><b>{c.from_number}</b><small>{new Date(c.started_at || c.created_at).toLocaleString()} · {c.metadata?.decision?.action || ''}{c.duration_seconds ? ` · ${c.duration_seconds}s` : ''}{c.metadata?.simulated ? ' · test' : ''}</small></span><strong>{c.status}</strong></div>)}

    <div className="eyebrow" style={{ marginTop: 18 }}>RELEASE THIS NUMBER</div>
    <label htmlFor="num-confirm">Type {n.e164} to release it</label><input id="num-confirm" value={confirm} onChange={e => setConfirm(e.target.value)} autoComplete="off" />
    <button type="button" className="auth-button secondary" disabled={busy || confirm !== n.e164} onClick={() => run(async () => (await apiFetch(`/api/v1/numbers/${n.id}/release`, { method: 'POST', body: JSON.stringify({ confirm }) })).message, 'Could not release.')}>Release number</button>
  </form>;
}

function GetNumber({ busy, run, onDone }: { busy: boolean; run: (fn: () => Promise<string | void>, f: string) => Promise<void>; onDone: () => void }) {
  const [q, setQ] = useState({ type: '', region: '', capability: '', contains: '' }); const [list, setList] = useState<any[]>([]); const [regions, setRegions] = useState<string[]>([]);
  const [pick, setPick] = useState<any>(null); const [purpose, setPurpose] = useState(''); const [label, setLabel] = useState(''); const [declare, setDeclare] = useState(false);
  const search = () => apiFetch(`/api/v1/numbers/available?${new URLSearchParams(Object.entries(q).filter(([, v]) => v))}`).then(r => { setList(r.numbers); setRegions(r.regions); }).catch(() => setList([]));
  useEffect(() => { search(); }, []);
  return <div className="studio-grid">
    <form className="payment-form" onSubmit={(e: FormEvent) => { e.preventDefault(); search(); }}>
      <div className="eyebrow">FIND A NUMBER</div>
      <label htmlFor="q-type">Type</label><select id="q-type" value={q.type} onChange={e => setQ({ ...q, type: e.target.value })}><option value="">Any</option>{Object.entries(TYPE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
      <label htmlFor="q-region">Region</label><select id="q-region" value={q.region} onChange={e => setQ({ ...q, region: e.target.value })}><option value="">Any</option>{regions.map(r => <option key={r}>{r}</option>)}</select>
      <label htmlFor="q-cap">Must support</label><select id="q-cap" value={q.capability} onChange={e => setQ({ ...q, capability: e.target.value })}><option value="">Calls or texts</option><option value="voice">Calls</option><option value="sms">Texts</option></select>
      <label htmlFor="q-digits">Contains digits</label><input id="q-digits" value={q.contains} onChange={e => setQ({ ...q, contains: e.target.value.replace(/\D/g, '') })} inputMode="numeric" placeholder="e.g. 777" />
      <button className="auth-button secondary"><Search size={14} /> Search</button>
    </form>
    <div className="payment-list"><div className="eyebrow">AVAILABLE ({list.length})</div>
      {list.length === 0 ? <p className="empty-copy">No numbers match. The Platform Owner adds numbers to the pool as they are allocated by the networks.</p> : list.map(n => <div className="payment-row" key={n.id}><Hash size={15} /><span><b>{pretty(n.e164)}{n.is_test ? ' · TEST' : ''}</b><small>{TYPE[n.number_type]}{n.region ? `, ${n.region}` : ''} · {n.capabilities.join(' + ')} · {ghs(n.monthly_price)}/month{Number(n.setup_price) ? ` + ${ghs(n.setup_price)} setup` : ''}</small></span>
        <strong><button type="button" className="link-button" onClick={() => setPick(n)}>{pick?.id === n.id ? 'Selected' : 'Choose'}</button></strong></div>)}
    </div>
    {pick ? <form className="payment-form" onSubmit={(e: FormEvent) => { e.preventDefault(); run(async () => { const r = await apiFetch('/api/v1/numbers', { method: 'POST', body: JSON.stringify({ numberId: pick.id, label, purpose, declaration: declare }) }); setPick(null); setPurpose(''); setLabel(''); setDeclare(false); onDone(); return `${pretty(r.number.e164)} is yours${r.charged ? ` (GHS ${Number(r.charged).toFixed(2)} charged to your wallet)` : ''}. ${r.note}`; }, 'Could not get the number.'); }}>
      <div className="eyebrow">GET {pretty(pick.e164)}</div>
      <p className="seg-count">Pay now: <b>{ghs(Number(pick.setup_price) + Number(pick.monthly_price))}</b> from your wallet (setup + first month). Then {ghs(pick.monthly_price)} every month.</p>
      <label htmlFor="get-label">Name (optional)</label><input id="get-label" value={label} onChange={e => setLabel(e.target.value)} placeholder="Reception" />
      <label htmlFor="get-purpose">What will you use it for?</label><input id="get-purpose" value={purpose} onChange={e => setPurpose(e.target.value)} required minLength={5} placeholder="Customer service line" />
      <label className="check"><input type="checkbox" checked={declare} onChange={e => setDeclare(e.target.checked)} required /> This number will be used by my organisation, lawfully, and not for spam or fraud.</label>
      <button className="auth-button primary" disabled={busy || !declare}><ShoppingCart size={14} /> Get this number</button>
    </form> : <div className="payment-form"><p className="empty-copy">Choose a number to see the price.</p></div>}
  </div>;
}

/* =============================== Platform Owner: the number pool =============================== */
export function NumberPoolPanel() {
  const [rows, setRows] = useState<any[]>([]); const [summary, setSummary] = useState<any>({}); const [filter, setFilter] = useState('');
  const [notice, setNotice] = useState(''); const [busy, setBusy] = useState(false);
  const [f, setF] = useState({ numbers: '', numberType: 'geographic', region: 'Greater Accra', voice: true, sms: false, source: '', monthlyPrice: '', setupPrice: '', isTest: false });
  const load = () => apiFetch(`/api/v1/admin/numbers${filter ? `?status=${filter}` : ''}`).then(r => { setRows(r.numbers); setSummary(r.summary); }).catch(e => setNotice(err(e, 'Could not load.')));
  useEffect(() => { load(); }, [filter]);
  async function run(fn: () => Promise<string | void>, m: string) { setBusy(true); setNotice(''); try { const x = await fn(); await load(); if (x) setNotice(x); } catch (e) { setNotice(err(e, m)); } finally { setBusy(false); } }
  return <section className="sms-panel glass" aria-labelledby="pool-title">
    <div className="billing-head"><div><div className="eyebrow">PLATFORM OWNER · NUMBER POOL</div><h2 id="pool-title">Numbers you can <em>rent out.</em></h2>
      <p>Add the numbers allocated to you by the networks or the NCA, set their prices, and see who rents them. Released numbers rest for 30 days before they can be rented again.</p></div><Database size={34} /></div>
    <div className="report-grid">{[['Available', summary.available || 0], ['Rented', summary.assigned || 0], ['Resting (30 days)', summary.quarantine || 0], ['Retired', summary.retired || 0]].map(([k, v]) => <div key={k}><strong>{v}</strong><span>{k}</span></div>)}</div>
    <div className="studio-grid">
      <form className="payment-form" onSubmit={(e: FormEvent) => { e.preventDefault(); run(async () => { const r = await apiFetch('/api/v1/admin/numbers', { method: 'POST', body: JSON.stringify({ numbers: f.numbers, numberType: f.numberType, region: f.region, capabilities: [f.voice && 'voice', f.sms && 'sms'].filter(Boolean), source: f.source, monthlyPrice: Number(f.monthlyPrice || 0), setupPrice: Number(f.setupPrice || 0), isTest: f.isTest }) }); setF({ ...f, numbers: '' }); return `Added ${r.added}. ${r.duplicates} already in the pool.${r.invalid.length ? ` Not valid: ${r.invalid.join(', ')}` : ''}`; }, 'Could not add numbers.'); }}>
        <div className="eyebrow">ADD NUMBERS</div>
        <label htmlFor="pool-numbers">Numbers (one per line, e.g. 0302123456)</label><textarea id="pool-numbers" className="sms-textarea" value={f.numbers} onChange={e => setF({ ...f, numbers: e.target.value })} required />
        <label htmlFor="pool-type">Type</label><select id="pool-type" value={f.numberType} onChange={e => setF({ ...f, numberType: e.target.value })}>{Object.entries(TYPE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        <label htmlFor="pool-region">Region</label><input id="pool-region" value={f.region} onChange={e => setF({ ...f, region: e.target.value })} />
        <fieldset className="pick-list"><legend>Supports</legend><label className="check"><input type="checkbox" checked={f.voice} onChange={e => setF({ ...f, voice: e.target.checked })} /> Calls</label><label className="check"><input type="checkbox" checked={f.sms} onChange={e => setF({ ...f, sms: e.target.checked })} /> Texts</label></fieldset>
        <label htmlFor="pool-source">Where they come from (carrier / allocation ref.)</label><input id="pool-source" value={f.source} onChange={e => setF({ ...f, source: e.target.value })} required={!f.isTest} />
        <div className="two-col"><div><label htmlFor="pool-monthly">Monthly price (GHS)</label><input id="pool-monthly" type="number" min="0" step="0.01" value={f.monthlyPrice} onChange={e => setF({ ...f, monthlyPrice: e.target.value })} /></div>
          <div><label htmlFor="pool-setup">Setup price (GHS)</label><input id="pool-setup" type="number" min="0" step="0.01" value={f.setupPrice} onChange={e => setF({ ...f, setupPrice: e.target.value })} /></div></div>
        <label className="check"><input type="checkbox" checked={f.isTest} onChange={e => setF({ ...f, isTest: e.target.checked })} /> Test numbers (not connected to any network)</label>
        <button className="auth-button primary" disabled={busy || (!f.voice && !f.sms)}>Add to pool</button>
      </form>
      <div className="payment-list" style={{ gridColumn: 'span 2' }}>
        <div className="eyebrow">POOL</div>
        <label htmlFor="pool-filter" className="sr-only">Show</label><select id="pool-filter" value={filter} onChange={e => setFilter(e.target.value)}><option value="">All numbers</option><option value="available">Available</option><option value="assigned">Rented</option><option value="quarantine">Resting</option><option value="retired">Retired</option></select>
        {rows.length === 0 ? <p className="empty-copy">No numbers yet.</p> : rows.slice(0, 200).map(n => <div className="payment-row" key={n.id}><Hash size={15} /><span><b>{pretty(n.e164)}{n.is_test ? ' · TEST' : ''}</b><small>{TYPE[n.number_type]}{n.region ? `, ${n.region}` : ''} · {n.capabilities.join(' + ')} · {ghs(n.monthly_price)}/month · {n.organisation ? `rented by ${n.organisation}` : n.status === 'quarantine' ? `resting until ${new Date(n.quarantine_until).toLocaleDateString()}` : n.source || ''}</small></span>
          <strong className="row-actions"><span className={`pill ${n.status === 'available' ? 'on' : ''}`}>{({ available: 'AVAILABLE', assigned: 'RENTED', quarantine: 'RESTING', retired: 'RETIRED' } as Record<string, string>)[n.status]}</span>
            {n.status === 'available' && <button type="button" className="link-button" onClick={() => run(async () => { await apiFetch(`/api/v1/admin/numbers/${n.id}`, { method: 'PATCH', body: JSON.stringify({ status: 'retired' }) }); return `${pretty(n.e164)} retired.`; }, 'Failed.')}>Retire</button>}
            {['retired', 'quarantine'].includes(n.status) && <button type="button" className="link-button" onClick={() => run(async () => { await apiFetch(`/api/v1/admin/numbers/${n.id}`, { method: 'PATCH', body: JSON.stringify({ status: 'available' }) }); return `${pretty(n.e164)} is available.`; }, 'Failed.')}>Make available</button>}</strong></div>)}
      </div>
    </div>
    {notice && <div className="auth-message" role="status">{notice}</div>}
  </section>;
}
