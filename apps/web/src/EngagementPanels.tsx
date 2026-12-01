import { useEffect, useState, type FormEvent } from 'react';
import { Hash, Inbox, MessageCircleReply, Phone, Play, Plus, RotateCcw, Smartphone, Trash2 } from 'lucide-react';
import { apiFetch } from './api';
import type { AuthState } from './App';

const err = (e: unknown, f: string) => (e instanceof Error ? e.message : f);
type Run = (fn: () => Promise<string | void>, fallback: string) => Promise<void>;
function useRunner(load: () => Promise<void>) {
  const [notice, setNotice] = useState(''); const [busy, setBusy] = useState(false);
  const run: Run = async (fn, fallback) => { setBusy(true); setNotice(''); try { const m = await fn(); await load(); if (m) setNotice(m); } catch (e) { setNotice(err(e, fallback)); } finally { setBusy(false); } };
  return { notice, setNotice, busy, run };
}

/* =============================== Two-way SMS =============================== */
export function TwoWayPanel({ auth }: { auth: AuthState }) {
  const [numbers, setNumbers] = useState<any[]>([]); const [keywords, setKeywords] = useState<any[]>([]); const [inbox, setInbox] = useState<any[]>([]);
  const [groups, setGroups] = useState<any[]>([]); const [senders, setSenders] = useState<any[]>([]);
  async function load() {
    const s = (p: Promise<any>) => p.catch(() => null);
    const [n, k, i, g, sd] = await Promise.all(['/api/v1/sms/inbound-numbers', '/api/v1/sms/keywords', '/api/v1/sms/inbox', '/api/v1/sms/groups', '/api/v1/sms/sender-ids'].map(p => s(apiFetch(p))));
    if (n) setNumbers(n.numbers); if (k) setKeywords(k.keywords); if (i) setInbox(i.messages); if (g) setGroups(g.groups); if (sd) setSenders(sd.senderIds.filter((x: any) => x.status === 'approved'));
  }
  useEffect(() => { load(); }, [auth.activeOrganisationId]);
  const { notice, busy, run } = useRunner(load);
  const [num, setNum] = useState(''); const [shared, setShared] = useState(false);
  const [kw, setKw] = useState({ inboundNumberId: '', keyword: '', action: 'auto_reply', replyMessage: '', replySenderId: '', groupId: '' });
  const [sim, setSim] = useState({ from: '0244123456', to: '', body: '' });
  const [replyTo, setReplyTo] = useState(''); const [reply, setReply] = useState('');
  const unread = inbox.filter(m => !m.read_at).length;
  const ACTION: Record<string, string> = { auto_reply: 'Send an automatic reply', join_group: 'Add them to a group (and reply)', inbox_only: 'Just put it in the inbox' };
  const TAKEN: Record<string, string> = { auto_reply: 'Auto-replied', join_group: 'Joined group', inbox_only: 'In inbox', opted_out: 'Opted out (STOP)', opted_in: 'Opted in (START)', join_refused_opted_out: 'Not added: opted out earlier' };

  return <section className="sms-panel glass" aria-labelledby="twoway-title">
    <div className="billing-head"><div><div className="eyebrow">TWO-WAY SMS</div><h2 id="twoway-title">Let customers <em>text you back.</em></h2>
      <p>Customers text a keyword (like JOIN or PRICE) to your short code. The platform replies instantly, adds them to a list, or drops the message in your inbox. STOP and START are handled automatically for every organisation.</p></div><Inbox size={34} /></div>
    <div className="studio-grid">
      <div className="payment-form">
        <div className="eyebrow">1 · YOUR SHORT CODES & NUMBERS</div>
        <form className="inline-form" onSubmit={(e: FormEvent) => { e.preventDefault(); run(async () => { const r = await apiFetch('/api/v1/sms/inbound-numbers', { method: 'POST', body: JSON.stringify({ number: num, shared }) }); setNum(''); return r.note; }, 'Could not add the number.'); }}>
          <label htmlFor="in-num">Short code or number</label><input id="in-num" value={num} onChange={e => setNum(e.target.value)} placeholder="e.g. 1402" required />
          <label className="check"><input type="checkbox" checked={shared} onChange={e => setShared(e.target.checked)} /> Shared with other organisations (route by keyword only)</label>
          <button className="auth-button secondary" disabled={busy}><Plus size={14} /> Add</button>
        </form>
        {numbers.map(n => <div className="payment-row" key={n.id}><Hash size={15} /><span><b>{n.number}</b><small>{n.is_shared ? 'Shared short code' : 'Dedicated'} · {keywords.filter(k => k.inbound_number_id === n.id).length} keywords</small></span><strong /></div>)}
        <p className="auth-hint">Real messages arrive only after MTN, Telecel or AirtelTigo (or an aggregator) route the code to this platform.</p>
      </div>
      <form className="payment-form" onSubmit={(e: FormEvent) => { e.preventDefault(); run(async () => { await apiFetch('/api/v1/sms/keywords', { method: 'POST', body: JSON.stringify({ ...kw, inboundNumberId: kw.inboundNumberId || numbers[0]?.id, replySenderId: kw.replySenderId || senders[0]?.id, groupId: kw.groupId || groups[0]?.id }) }); setKw({ ...kw, keyword: '', replyMessage: '' }); return 'Keyword is live.'; }, 'Could not add the keyword.'); }}>
        <div className="eyebrow">2 · KEYWORDS</div>
        <label htmlFor="kw-num">On</label><select id="kw-num" value={kw.inboundNumberId} onChange={e => setKw({ ...kw, inboundNumberId: e.target.value })}>{numbers.length ? numbers.map(n => <option key={n.id} value={n.id}>{n.number}</option>) : <option value="">Add a short code first</option>}</select>
        <label htmlFor="kw-word">Keyword</label><input id="kw-word" value={kw.keyword} onChange={e => setKw({ ...kw, keyword: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '') })} placeholder="JOIN" required minLength={2} maxLength={20} />
        <label htmlFor="kw-action">When someone texts it</label><select id="kw-action" value={kw.action} onChange={e => setKw({ ...kw, action: e.target.value })}>{Object.entries(ACTION).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        {kw.action === 'join_group' && <><label htmlFor="kw-group">Group</label><select id="kw-group" value={kw.groupId} onChange={e => setKw({ ...kw, groupId: e.target.value })}>{groups.length ? groups.map(g => <option key={g.id} value={g.id}>{g.name}</option>) : <option value="">Create a group in Messaging first</option>}</select></>}
        <label htmlFor="kw-reply">Reply {kw.action === 'auto_reply' ? '' : '(optional)'}</label><textarea id="kw-reply" className="sms-textarea" value={kw.replyMessage} onChange={e => setKw({ ...kw, replyMessage: e.target.value })} maxLength={480} placeholder="Thanks {first_name}! You're on our list. Reply STOP to leave." required={kw.action === 'auto_reply'} />
        {kw.replyMessage && <><label htmlFor="kw-sender">Reply from</label><select id="kw-sender" value={kw.replySenderId} onChange={e => setKw({ ...kw, replySenderId: e.target.value })}>{senders.length ? senders.map(s => <option key={s.id} value={s.id}>{s.sender}</option>) : <option value="">No approved sender ID</option>}</select></>}
        <button className="auth-button primary" disabled={busy || !numbers.length}>Add keyword</button>
        {keywords.map(k => <div className="payment-row" key={k.id}><MessageCircleReply size={15} /><span><b>{k.keyword} → {k.number}</b><small>{ACTION[k.action]}{k.group_name ? ` (${k.group_name})` : ''} · {k.received} received</small></span>
          <strong className="row-actions"><span className={`pill ${k.enabled ? 'on' : ''}`}>{k.enabled ? 'ON' : 'OFF'}</span><button type="button" className="link-button" onClick={() => run(async () => { await apiFetch(`/api/v1/sms/keywords/${k.id}`, { method: 'PATCH', body: JSON.stringify({ enabled: !k.enabled }) }); }, 'Could not update.')}>{k.enabled ? 'Pause' : 'Resume'}</button>
            <button type="button" className="link-button" aria-label={`Delete keyword ${k.keyword}`} onClick={() => run(async () => { await apiFetch(`/api/v1/sms/keywords/${k.id}`, { method: 'DELETE' }); return 'Keyword deleted.'; }, 'Could not delete.')}><Trash2 size={12} /></button></strong></div>)}
      </form>
      <form className="payment-form" onSubmit={(e: FormEvent) => { e.preventDefault(); run(async () => { const r = await apiFetch('/api/v1/sms/inbound/simulate', { method: 'POST', body: JSON.stringify({ ...sim, to: sim.to || numbers[0]?.number }) }); setSim({ ...sim, body: '' }); return `Test message handled: ${TAKEN[r.inbound.action_taken] || r.inbound.action_taken}${r.replied ? ', reply queued' : ''}.`; }, 'Test failed.'); }}>
        <div className="eyebrow">3 · TEST IT (NO PHONE NEEDED)</div>
        <label htmlFor="sim-from">From phone</label><input id="sim-from" value={sim.from} onChange={e => setSim({ ...sim, from: e.target.value })} required />
        <label htmlFor="sim-to">To</label><select id="sim-to" value={sim.to} onChange={e => setSim({ ...sim, to: e.target.value })}>{numbers.map(n => <option key={n.id} value={n.number}>{n.number}</option>)}</select>
        <label htmlFor="sim-body">Message</label><input id="sim-body" value={sim.body} onChange={e => setSim({ ...sim, body: e.target.value })} placeholder="JOIN" required />
        <button className="auth-button secondary" disabled={busy || !numbers.length}><Smartphone size={14} /> Send test text</button>
        <p className="auth-hint">Processed exactly like a real text: keywords, STOP/START, groups and replies.</p>
      </form>
    </div>
    <div className="payment-list" style={{ marginTop: 12 }}><div className="eyebrow">INBOX {unread ? `· ${unread} UNREAD` : ''}</div>
      {inbox.length === 0 ? <p className="empty-copy">No messages yet.</p> : inbox.slice(0, 50).map(m => <div key={m.id}>
        <div className={`payment-row ${m.read_at ? '' : 'unread'}`}><Inbox size={15} /><span><b>{m.full_name || m.from_number} · “{m.body.slice(0, 80)}”</b><small>{new Date(m.received_at).toLocaleString()} · to {m.to_number} · {TAKEN[m.action_taken] || m.action_taken}{m.simulated ? ' · test' : ''}</small></span>
          <strong className="row-actions">{!m.read_at && <button type="button" className="link-button" onClick={() => run(async () => { await apiFetch(`/api/v1/sms/inbox/${m.id}/read`, { method: 'POST' }); }, 'Failed.')}>Mark read</button>}
            {m.consent_status !== 'opted_out' && <button type="button" className="link-button" onClick={() => setReplyTo(replyTo === m.id ? '' : m.id)}>Reply</button>}</strong></div>
        {replyTo === m.id && <form className="inline-reply" onSubmit={(e: FormEvent) => { e.preventDefault(); run(async () => { await apiFetch(`/api/v1/sms/inbox/${m.id}/reply`, { method: 'POST', body: JSON.stringify({ message: reply, senderId: senders[0]?.id }) }); setReply(''); setReplyTo(''); return 'Reply queued.'; }, 'Could not reply.'); }}>
          <label htmlFor={`reply-${m.id}`}>Reply to {m.from_number}</label><input id={`reply-${m.id}`} value={reply} onChange={e => setReply(e.target.value)} required maxLength={1600} /><button className="auth-button primary" disabled={busy || !senders.length}>Send</button></form>}
      </div>)}
    </div>
    {notice && <div className="auth-message" role="status">{notice}</div>}
  </section>;
}

/* =============================== USSD builder =============================== */
type Node = any; type Def = { start: string; nodes: Record<string, Node> };
const TYPES: Record<string, string> = { menu: 'Menu', input: 'Ask a question', payment: 'Take a payment', end: 'Final message' };

export function UssdPanel({ auth }: { auth: AuthState }) {
  const [apps, setApps] = useState<any[]>([]); const [starter, setStarter] = useState<Def | null>(null);
  const [sel, setSel] = useState(''); const [def, setDef] = useState<Def | null>(null); const [dirty, setDirty] = useState(false);
  async function load() { const r = await apiFetch('/api/v1/ussd/apps').catch(() => null); if (r) { setApps(r.apps); setStarter(r.starter); } }
  useEffect(() => { load(); }, [auth.activeOrganisationId]);
  const { notice, setNotice, busy, run } = useRunner(load);
  const current = apps.find(a => a.id === sel);
  useEffect(() => { if (current && !dirty) setDef(JSON.parse(JSON.stringify(current.definition))); }, [sel, apps]);
  const [name, setName] = useState(''); const [code, setCode] = useState('');
  const upd = (id: string, patch: any) => { setDef(d => d && ({ ...d, nodes: { ...d.nodes, [id]: { ...d.nodes[id], ...patch } } })); setDirty(true); };
  // Show screens in the order a caller meets them (stored JSON does not keep key order).
  const ids = (() => {
    if (!def) return [] as string[];
    const seen: string[] = []; const queue = [def.start];
    while (queue.length) { const id = queue.shift()!; if (seen.includes(id) || !def.nodes[id]) continue; seen.push(id); const n = def.nodes[id];
      for (const nx of n.type === 'menu' ? n.options.map((o: any) => o.next) : [n.next]) if (nx) queue.push(nx); }
    return [...seen, ...Object.keys(def.nodes).filter(k => !seen.includes(k)).sort()];
  })();
  const addScreen = () => { if (!def) return; let i = ids.length + 1; while (def.nodes[`screen${i}`]) i++; setDef({ ...def, nodes: { ...def.nodes, [`screen${i}`]: { type: 'end', text: 'Thank you.' } } }); setDirty(true); };
  const removeScreen = (id: string) => { if (!def || id === def.start) return; const nodes = { ...def.nodes }; delete nodes[id]; setDef({ ...def, nodes }); setDirty(true); };
  const changeType = (id: string, type: string) => {
    const text = def!.nodes[id].text; const first = ids.find(x => x !== id) || id;
    upd(id, type === 'menu' ? { type, text, options: [{ key: '1', label: 'Option', next: first }], var: undefined, next: undefined, amount: undefined, description: undefined }
      : type === 'input' ? { type, text, var: 'answer', validate: 'text', next: first, options: undefined }
        : type === 'payment' ? { type, text, amount: 10, description: 'Payment', options: undefined, next: undefined }
          : { type, text, options: undefined, next: undefined, var: undefined });
  };
  const save = (status?: string) => run(async () => { const r = await apiFetch(`/api/v1/ussd/apps/${sel}`, { method: 'PATCH', body: JSON.stringify({ definition: def, ...(status ? { status } : {}) }) }); setDirty(false); return status === 'active' ? r.note : status === 'paused' ? 'App paused.' : 'Saved.'; }, 'Could not save.');

  return <section className="sms-panel glass" aria-labelledby="ussd-title">
    <div className="billing-head"><div><div className="eyebrow">PROGRAMMABLE USSD</div><h2 id="ussd-title">A menu on <em>every phone.</em></h2>
      <p>Build a USSD menu like *713*45# that works on any phone, with no internet or app. Customers can pick options, answer questions and pay with mobile money. Test it here in the phone simulator.</p></div><Phone size={34} /></div>
    <div className="studio-grid">
      <form className="payment-form" onSubmit={(e: FormEvent) => { e.preventDefault(); run(async () => { const r = await apiFetch('/api/v1/ussd/apps', { method: 'POST', body: JSON.stringify({ name, serviceCode: code }) }); setSel(r.app.id); setDirty(false); setName(''); setCode(''); return 'App created from the starter menu. Edit the screens, then test it in the simulator.'; }, 'Could not create the app.'); }}>
        <div className="eyebrow">YOUR USSD APPS</div>
        {apps.map(a => <div className="payment-row" key={a.id}><Hash size={15} /><span><b>{a.name}</b><small>{a.service_code} · {a.total_sessions} sessions</small></span><strong className="row-actions"><span className={`pill ${a.status === 'active' ? 'on' : ''}`}>{a.status.toUpperCase()}</span><button type="button" className="link-button" onClick={() => { setSel(a.id); setDirty(false); setNotice(''); }}>{sel === a.id ? 'Editing' : 'Edit'}</button></strong></div>)}
        <label htmlFor="ussd-name">New app name</label><input id="ussd-name" value={name} onChange={e => setName(e.target.value)} placeholder="Shop menu" required minLength={2} />
        <label htmlFor="ussd-code">USSD code</label><input id="ussd-code" value={code} onChange={e => setCode(e.target.value)} placeholder="*713*45#" required />
        <button className="auth-button primary" disabled={busy || !starter}><Plus size={14} /> Create app</button>
        <p className="auth-hint">You get the USSD code from the networks (or a USSD aggregator) under your NCA authorisation. Until it's routed here, use the simulator.</p>
      </form>
      {def && current ? <div className="payment-form ussd-editor">
        <div className="eyebrow">SCREENS · {current.name}</div>
        <label htmlFor="ussd-start">First screen</label><select id="ussd-start" value={def.start} onChange={e => { setDef({ ...def, start: e.target.value }); setDirty(true); }}>{ids.map(i => <option key={i}>{i}</option>)}</select>
        {ids.map(id => { const n = def.nodes[id]; return <fieldset key={id} className="ussd-node"><legend>{id}{id === def.start ? ' · first' : ''}</legend>
          <label htmlFor={`t-${id}`}>Type</label><select id={`t-${id}`} value={n.type} onChange={e => changeType(id, e.target.value)}>{Object.entries(TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
          <label htmlFor={`x-${id}`}>Text shown</label><textarea id={`x-${id}`} className="sms-textarea small" value={n.text} maxLength={160} onChange={e => upd(id, { text: e.target.value })} />
          {n.type === 'menu' && <>{n.options.map((o: any, i: number) => <div className="opt-row" key={i}>
            <input aria-label={`${id} option ${i + 1} key`} value={o.key} maxLength={2} onChange={e => upd(id, { options: n.options.map((x: any, j: number) => j === i ? { ...x, key: e.target.value } : x) })} />
            <input aria-label={`${id} option ${i + 1} label`} value={o.label} maxLength={40} onChange={e => upd(id, { options: n.options.map((x: any, j: number) => j === i ? { ...x, label: e.target.value } : x) })} />
            <select aria-label={`${id} option ${i + 1} goes to`} value={o.next} onChange={e => upd(id, { options: n.options.map((x: any, j: number) => j === i ? { ...x, next: e.target.value } : x) })}>{ids.map(x => <option key={x}>{x}</option>)}</select>
            <button type="button" className="link-button" aria-label={`Remove ${id} option ${i + 1}`} onClick={() => upd(id, { options: n.options.filter((_: any, j: number) => j !== i) })}><Trash2 size={12} /></button></div>)}
            {n.options.length < 9 && <button type="button" className="link-button" onClick={() => upd(id, { options: [...n.options, { key: String(n.options.length + 1), label: 'Option', next: id }] })}>+ Add option</button>}</>}
          {n.type === 'input' && <><label htmlFor={`v-${id}`}>Save answer as</label><input id={`v-${id}`} value={n.var} onChange={e => upd(id, { var: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '') })} />
            <label htmlFor={`k-${id}`}>Accept</label><select id={`k-${id}`} value={n.validate || 'text'} onChange={e => upd(id, { validate: e.target.value })}><option value="text">Any text</option><option value="number">Numbers</option><option value="amount">An amount (GHS)</option><option value="phone">A phone number</option></select>
            <label htmlFor={`n-${id}`}>Then go to</label><select id={`n-${id}`} value={n.next} onChange={e => upd(id, { next: e.target.value })}>{ids.map(x => <option key={x}>{x}</option>)}</select></>}
          {n.type === 'payment' && <><label htmlFor={`a-${id}`}>Amount (number, or an answer like {'{amount}'})</label><input id={`a-${id}`} value={String(n.amount)} onChange={e => upd(id, { amount: /^\d+(\.\d{1,2})?$/.test(e.target.value) ? Number(e.target.value) : e.target.value })} />
            <label htmlFor={`d-${id}`}>Payment description</label><input id={`d-${id}`} value={n.description} maxLength={120} onChange={e => upd(id, { description: e.target.value })} /></>}
          {id !== def.start && <button type="button" className="link-button" onClick={() => removeScreen(id)}>Delete screen</button>}
        </fieldset>; })}
        <button type="button" className="auth-button secondary" onClick={addScreen}><Plus size={14} /> Add screen</button>
        <div className="security-actions"><button type="button" className="auth-button primary" disabled={busy} onClick={() => save()}>Save</button>
          {current.status !== 'active' ? <button type="button" className="auth-button secondary" disabled={busy} onClick={() => save('active')}>Publish</button> : <button type="button" className="auth-button secondary" disabled={busy} onClick={() => save('paused')}>Pause</button>}</div>
        {dirty && <p className="auth-hint">Unsaved changes. The simulator uses the last saved version.</p>}
      </div> : <div className="payment-form"><p className="empty-copy">Create an app or choose one to edit its screens.</p></div>}
      {current ? <UssdSimulator appId={current.id} code={current.service_code} /> : <div />}
    </div>
    {notice && <div className="auth-message" role="status">{notice}</div>}
  </section>;
}

function UssdSimulator({ appId, code }: { appId: string; code: string }) {
  const [session, setSession] = useState(''); const [screen, setScreen] = useState(''); const [ended, setEnded] = useState(true); const [input, setInput] = useState(''); const [busy, setBusy] = useState(false);
  async function turn(sid: string, value: string) {
    setBusy(true);
    try { const r = await apiFetch(`/api/v1/ussd/apps/${appId}/simulate`, { method: 'POST', body: JSON.stringify({ sessionId: sid, msisdn: '0244123456', input: value }) }); setScreen(r.message + (r.paymentReference ? `\n\n[Test: payment ${r.paymentReference} created — confirm it under Payments]` : '')); setEnded(r.end); }
    catch (e) { setScreen(err(e, 'Simulator error.')); setEnded(true); } finally { setBusy(false); setInput(''); }
  }
  const dial = () => { const sid = 'sim-' + crypto.randomUUID().slice(0, 12); setSession(sid); turn(sid, ''); };
  return <div className="payment-form"><div className="eyebrow">PHONE SIMULATOR</div>
    <div className="phone-sim" aria-live="polite"><small>{code} · 024 412 3456 (MTN)</small><pre key={screen} className="screen-in">{screen || 'Press Dial to start.'}</pre></div>
    {!ended && <form className="opt-row" onSubmit={(e: FormEvent) => { e.preventDefault(); turn(session, input); }}><input aria-label="Your reply" value={input} onChange={e => setInput(e.target.value)} autoFocus /><button className="auth-button primary" disabled={busy}>Send</button></form>}
    <button type="button" className="auth-button secondary" onClick={dial} disabled={busy}>{ended ? <><Play size={14} /> Dial {code}</> : <><RotateCcw size={14} /> Restart</>}</button>
  </div>;
}
