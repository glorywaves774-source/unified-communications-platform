import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { CalendarClock, Cake, Download, FileText, KeyRound, Layers, Send, Upload, UsersRound } from 'lucide-react';
import { API, apiFetch } from './api';
import type { AuthState } from './App';

/* ---------- SMS length (same rules as the API) ---------- */
const GSM7 = new Set(Array.from("@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà"));
const GSM7_EXT = new Set(Array.from('^{}\\[~]|€'));
export function segments(text: string) {
  const chars = Array.from(text);
  if (chars.every(c => GSM7.has(c) || GSM7_EXT.has(c))) {
    const n = chars.reduce((a, c) => a + (GSM7_EXT.has(c) ? 2 : 1), 0);
    return { enc: 'GSM-7', n, max: n <= 160 ? 160 : 153 * Math.ceil(n / 153), parts: n === 0 ? 0 : n <= 160 ? 1 : Math.ceil(n / 153) };
  }
  const n = chars.reduce((a, c) => a + (c.codePointAt(0)! > 0xffff ? 2 : 1), 0);
  return { enc: 'Unicode', n, max: n <= 70 ? 70 : 67 * Math.ceil(n / 67), parts: n === 0 ? 0 : n <= 70 ? 1 : Math.ceil(n / 67) };
}

/* ---------- CSV import (phone, first_name, last_name, date_of_birth, any extra columns → custom fields) ---------- */
function parseCsv(text: string): string[][] {
  const rows: string[][] = []; let row: string[] = []; let cell = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; continue; }
    if (c === '"') q = true; else if (c === ',' || c === ';') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); if (row.some(v => v.trim())) rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  row.push(cell); if (row.some(v => v.trim())) rows.push(row);
  return rows;
}
const HEADER_ALIASES: Record<string, string> = { phone: 'phoneNumber', phone_number: 'phoneNumber', number: 'phoneNumber', mobile: 'phoneNumber', msisdn: 'phoneNumber', first_name: 'firstName', firstname: 'firstName', last_name: 'lastName', lastname: 'lastName', surname: 'lastName', name: 'fullName', full_name: 'fullName', email: 'email', date_of_birth: 'dateOfBirth', dob: 'dateOfBirth', birthday: 'dateOfBirth' };
function csvToContacts(text: string) {
  const rows = parseCsv(text.replace(/^﻿/, '')); if (!rows.length) return [];
  const head = rows[0].map(h => h.trim().toLowerCase().replace(/\s+/g, '_'));
  const hasHeader = head.some(h => HEADER_ALIASES[h]);
  const keys = hasHeader ? head : ['phone', 'first_name', 'last_name', 'date_of_birth'];
  return (hasHeader ? rows.slice(1) : rows).map(r => {
    const out: any = { consentStatus: 'opted_in', consentSource: 'csv_import', customFields: {} };
    keys.forEach((k, i) => { const v = (r[i] || '').trim(); if (!v) return; const m = HEADER_ALIASES[k]; if (m) out[m] = v; else out.customFields[k] = v; });
    return out;
  });
}

const TABS = [
  { id: 'compose', label: 'Compose', icon: Send }, { id: 'contacts', label: 'Import & groups', icon: UsersRound },
  { id: 'templates', label: 'Templates', icon: FileText }, { id: 'automations', label: 'Birthdays', icon: Cake },
  { id: 'reports', label: 'Reports', icon: Layers }, { id: 'developer', label: 'Developer API', icon: KeyRound },
] as const;
type Tab = typeof TABS[number]['id'];
const MERGE = ['{first_name}', '{last_name}', '{full_name}', '{phone}'];
const RECUR: Record<string, string> = { none: 'Once', daily: 'Every day', weekly: 'Every week', biweekly: 'Every 2 weeks', monthly: 'Every month' };
const err = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);
const localDateTime = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);

export function MessagingStudio({ auth }: { auth: AuthState }) {
  const [tab, setTab] = useState<Tab>('compose');
  const [notice, setNotice] = useState(''); const [busy, setBusy] = useState(false);
  const [contacts, setContacts] = useState<any[]>([]); const [senders, setSenders] = useState<any[]>([]);
  const [groups, setGroups] = useState<any[]>([]); const [templates, setTemplates] = useState<any[]>([]);
  const [campaigns, setCampaigns] = useState<any[]>([]); const [automations, setAutomations] = useState<any[]>([]);
  const [keys, setKeys] = useState<any[]>([]); const [canKeys, setCanKeys] = useState(true);

  async function load() {
    const settle = (p: Promise<any>) => p.catch(() => null);
    const [c, s, g, t, cp, au, k] = await Promise.all([apiFetch('/api/v1/sms/contacts?limit=100'), apiFetch('/api/v1/sms/sender-ids'), apiFetch('/api/v1/sms/groups'), apiFetch('/api/v1/sms/templates'), apiFetch('/api/v1/sms/campaigns'), apiFetch('/api/v1/sms/automations'), apiFetch('/api/v1/developer/keys')].map(settle));
    if (c) setContacts(c.contacts); if (s) setSenders(s.senderIds); if (g) setGroups(g.groups); if (t) setTemplates(t.templates);
    if (cp) setCampaigns(cp.campaigns); if (au) setAutomations(au.automations); setCanKeys(Boolean(k)); if (k) setKeys(k.keys);
  }
  useEffect(() => { load(); }, [auth.activeOrganisationId]);
  const approved = senders.filter(s => s.status === 'approved');
  async function run(fn: () => Promise<string | void>, fallback: string) {
    setBusy(true); setNotice('');
    try { const m = await fn(); await load(); if (m) setNotice(m); } catch (e) { setNotice(err(e, fallback)); } finally { setBusy(false); }
  }

  return <section className="sms-panel glass studio" id="studio" aria-labelledby="studio-title">
    <div className="billing-head"><div><div className="eyebrow">MESSAGING STUDIO</div><h2 id="studio-title">Bulk SMS, <em>done properly.</em></h2>
      <p>Groups, personalised templates, scheduled and repeating campaigns, birthday greetings, one-click unsubscribe, delivery reports and a developer API with OTP — the tools Ghanaian businesses expect from a bulk-SMS platform.</p></div><Send size={34} /></div>
    <div className="studio-tabs" role="tablist" aria-label="Messaging studio sections">
      {TABS.map(({ id, label, icon: Icon }) => <button key={id} role="tab" type="button" aria-selected={tab === id} className={tab === id ? 'selected' : ''} onClick={() => { setTab(id); setNotice(''); }}><Icon size={14} />{label}</button>)}
    </div>
    {!approved.length && tab !== 'developer' && <p className="studio-warning">You need an approved sender ID before you can send. Request one in the SMS engine panel above.</p>}
    <div role="tabpanel">
      {tab === 'compose' && <Compose {...{ contacts, groups, templates, approved, busy, run, setTab }} />}
      {tab === 'contacts' && <ContactsTab {...{ contacts, groups, busy, run }} />}
      {tab === 'templates' && <TemplatesTab {...{ templates, busy, run }} />}
      {tab === 'automations' && <AutomationsTab {...{ automations, approved, busy, run }} />}
      {tab === 'reports' && <ReportsTab {...{ campaigns, busy, run, setNotice }} />}
      {tab === 'developer' && <DeveloperTab {...{ keys, canKeys, approved, busy, run }} />}
    </div>
    {notice && <div className="auth-message" role="status">{notice}</div>}
  </section>;
}

type Run = (fn: () => Promise<string | void>, fallback: string) => Promise<void>;

function MessageBox({ id, value, onChange, optOut }: { id: string; value: string; onChange: (v: string) => void; optOut?: boolean }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const s = segments(value + (optOut ? '\nOpt out: https://example.com/u/xxxxxxxxxxxxxxxxxxxxxx.xxxxxxxxxxxxxx' : ''));
  const caret = useRef<number | null>(null);
  // Restore the cursor right after the inserted tag, synchronously after React applies the new value.
  useLayoutEffect(() => { const el = ref.current; if (el && caret.current !== null) { el.focus(); el.setSelectionRange(caret.current, caret.current); caret.current = null; } }, [value]);
  const insert = (tag: string) => { const el = ref.current; const at = el?.selectionStart ?? value.length; caret.current = at + tag.length; onChange(value.slice(0, at) + tag + value.slice(el?.selectionEnd ?? at)); };
  return <>
    <textarea id={id} ref={ref} className="sms-textarea" value={value} onChange={e => onChange(e.target.value)} maxLength={1600} required />
    <div className="merge-row"><span>Insert:</span>{MERGE.map(m => <button type="button" key={m} className="chip" onClick={() => insert(m)}>{m}</button>)}</div>
    <p className="seg-count" aria-live="polite">{s.n}/{s.max} characters · <b>{s.parts} SMS</b> per recipient · {s.enc}{optOut ? ' · includes opt-out link' : ''}</p>
  </>;
}

function Compose({ contacts, groups, templates, approved, busy, run, setTab }: { contacts: any[]; groups: any[]; templates: any[]; approved: any[]; busy: boolean; run: Run; setTab: (t: Tab) => void }) {
  const [name, setName] = useState(''); const [message, setMessage] = useState(''); const [senderId, setSenderId] = useState('');
  const [groupIds, setGroupIds] = useState<string[]>([]); const [contactIds, setContactIds] = useState<string[]>([]);
  const [when, setWhen] = useState<'now' | 'later'>('now'); const [at, setAt] = useState(localDateTime(new Date(Date.now() + 3600_000)));
  const [recurrence, setRecurrence] = useState('none'); const [optOut, setOptOut] = useState(true);
  const reachable = contacts.filter(c => c.consent_status !== 'opted_out');
  const estimate = useMemo(() => groupIds.reduce((n, id) => n + (groups.find(g => g.id === id)?.reachable_count || 0), 0) + contactIds.length, [groupIds, contactIds, groups]);
  const toggle = (list: string[], set: (v: string[]) => void, id: string) => set(list.includes(id) ? list.filter(x => x !== id) : [...list, id]);
  function submit(e: FormEvent) {
    e.preventDefault();
    run(async () => {
      const sender = senderId || approved[0]?.id; if (!sender) throw new Error('An approved sender ID is required.');
      if (!groupIds.length && !contactIds.length) throw new Error('Choose at least one group or contact.');
      const later = when === 'later';
      const created = await apiFetch('/api/v1/sms/campaigns', { method: 'POST', body: JSON.stringify({ name, message, senderId: sender, groupIds, contactIds, includeOptOutLink: optOut, ...(later ? { scheduledAt: new Date(at).toISOString(), recurrence } : {}) }) });
      setName(''); setMessage(''); setGroupIds([]); setContactIds([]);
      if (later) return `Scheduled for ${new Date(at).toLocaleString()}${recurrence !== 'none' ? ` (${RECUR[recurrence].toLowerCase()})` : ''} to ${created.eligibleRecipients} recipients.`;
      const q = await apiFetch(`/api/v1/sms/campaigns/${created.campaign.id}/send`, { method: 'POST' });
      return `Queued ${q.queued} personalised messages${q.skipped ? ` (${q.skipped} opted out)` : ''}. Track delivery under Reports.`;
    }, 'Could not create the campaign.');
  }
  return <form className="studio-grid" onSubmit={submit}>
    <div className="payment-form">
      <div className="eyebrow">1 · MESSAGE</div>
      <label htmlFor="cmp-name">Campaign name</label><input id="cmp-name" value={name} onChange={e => setName(e.target.value)} required minLength={2} />
      {templates.length > 0 && <><label htmlFor="cmp-template">Start from a template</label><select id="cmp-template" value="" onChange={e => { const t = templates.find(x => x.id === e.target.value); if (t) setMessage(t.body); }}><option value="">Choose a template…</option>{templates.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select></>}
      <label htmlFor="cmp-message">Message</label><MessageBox id="cmp-message" value={message} onChange={setMessage} optOut={optOut} />
      <label className="check"><input type="checkbox" checked={optOut} onChange={e => setOptOut(e.target.checked)} /> Add a one-click unsubscribe link (recommended for marketing)</label>
      <label htmlFor="cmp-sender">Sender ID</label><select id="cmp-sender" value={senderId} onChange={e => setSenderId(e.target.value)}>{approved.length ? approved.map(s => <option key={s.id} value={s.id}>{s.sender}</option>) : <option value="">No approved sender ID</option>}</select>
    </div>
    <div className="payment-form">
      <div className="eyebrow">2 · RECIPIENTS</div>
      <fieldset className="pick-list"><legend>Groups</legend>{groups.length ? groups.map(g => <label key={g.id} className="check"><input type="checkbox" checked={groupIds.includes(g.id)} onChange={() => toggle(groupIds, setGroupIds, g.id)} /> {g.name} <small>{g.reachable_count} reachable</small></label>) : <p className="empty-copy">No groups yet. <button type="button" className="link-button" onClick={() => setTab('contacts')}>Create one</button></p>}</fieldset>
      <fieldset className="pick-list"><legend>Individual contacts</legend>{reachable.length ? reachable.slice(0, 50).map(c => <label key={c.id} className="check"><input type="checkbox" checked={contactIds.includes(c.id)} onChange={() => toggle(contactIds, setContactIds, c.id)} /> {c.full_name || c.phone_number} <small>{c.full_name ? c.phone_number : ''}</small></label>) : <p className="empty-copy">No reachable contacts.</p>}</fieldset>
      <p className="seg-count">About <b>{estimate}</b> recipients (duplicates and opted-out numbers are removed when sending).</p>
    </div>
    <div className="payment-form">
      <div className="eyebrow">3 · WHEN</div>
      <label className="check"><input type="radio" name="when" checked={when === 'now'} onChange={() => setWhen('now')} /> Send now</label>
      <label className="check"><input type="radio" name="when" checked={when === 'later'} onChange={() => setWhen('later')} /> Schedule</label>
      {when === 'later' && <><label htmlFor="cmp-at">First send (your local time)</label><input id="cmp-at" type="datetime-local" value={at} min={localDateTime(new Date())} onChange={e => setAt(e.target.value)} required />
        <label htmlFor="cmp-repeat">Repeat</label><select id="cmp-repeat" value={recurrence} onChange={e => setRecurrence(e.target.value)}>{Object.entries(RECUR).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></>}
      <button className="auth-button primary" disabled={busy || !approved.length}><Send size={14} /> {busy ? 'Working…' : when === 'now' ? 'Send campaign' : 'Schedule campaign'}</button>
      <p className="auth-hint">Delivered counts come only from carrier delivery receipts. The preview uses the built-in test provider, so nothing reaches real phones.</p>
    </div>
  </form>;
}

function ContactsTab({ contacts, groups, busy, run }: { contacts: any[]; groups: any[]; busy: boolean; run: Run }) {
  const [csv, setCsv] = useState(''); const [importGroup, setImportGroup] = useState(''); const [groupName, setGroupName] = useState('');
  const [selected, setSelected] = useState(''); const [members, setMembers] = useState<any[]>([]); const [add, setAdd] = useState<string[]>([]);
  const preview = useMemo(() => csvToContacts(csv), [csv]);
  useEffect(() => { if (selected) apiFetch(`/api/v1/sms/groups/${selected}/members`).then(r => setMembers(r.members)).catch(() => setMembers([])); else setMembers([]); }, [selected, groups]);
  async function readFile(f?: File) { if (f) setCsv(await f.text()); }
  function doImport(e: FormEvent) {
    e.preventDefault();
    run(async () => {
      if (!preview.length) throw new Error('Paste or choose a CSV file first.');
      const r = await apiFetch('/api/v1/sms/contacts/import', { method: 'POST', body: JSON.stringify({ contacts: preview }) });
      let extra = '';
      if (importGroup) {
        const all = (await apiFetch('/api/v1/sms/contacts?limit=100')).contacts as any[];
        const phones = new Set(preview.map(p => String(p.phoneNumber || '').replace(/\D/g, '').slice(-9)));
        const ids = all.filter(c => phones.has(String(c.phone_number).replace(/\D/g, '').slice(-9))).map(c => c.id);
        if (ids.length) { const g = await apiFetch(`/api/v1/sms/groups/${importGroup}/members`, { method: 'POST', body: JSON.stringify({ contactIds: ids }) }); extra = ` ${g.added} added to the group.`; }
      }
      setCsv('');
      return `Imported ${r.created} new contacts (${r.duplicates} already existed, ${r.invalid} invalid).${extra}`;
    }, 'Import failed.');
  }
  return <div className="studio-grid">
    <form className="payment-form" onSubmit={doImport}>
      <div className="eyebrow">IMPORT CONTACTS (CSV / EXCEL “SAVE AS CSV”)</div>
      <p className="auth-hint">Columns: phone, first_name, last_name, date_of_birth (YYYY-MM-DD). Any other column becomes a custom field you can use as {'{custom.column}'}. Local numbers like 024… are converted to +233. Everyone imported is recorded as opted-in, so import only people who agreed to hear from you.</p>
      <label className="file-label"><Upload size={14} /> Choose CSV file<input type="file" accept=".csv,text/csv" onChange={e => readFile(e.target.files?.[0])} /></label>
      <label htmlFor="imp-csv">…or paste rows</label><textarea id="imp-csv" className="sms-textarea" value={csv} onChange={e => setCsv(e.target.value)} placeholder={'phone,first_name,last_name,date_of_birth\n0241234567,Ama,Mensah,1992-04-18'} />
      {groups.length > 0 && <><label htmlFor="imp-group">Also add to group</label><select id="imp-group" value={importGroup} onChange={e => setImportGroup(e.target.value)}><option value="">— none —</option>{groups.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}</select></>}
      <p className="seg-count">{preview.length} rows ready</p>
      <button className="auth-button primary" disabled={busy || !preview.length}>Import {preview.length || ''} contacts</button>
    </form>
    <div className="payment-form">
      <div className="eyebrow">GROUPS</div>
      <form className="inline-form" onSubmit={e => { e.preventDefault(); run(async () => { await apiFetch('/api/v1/sms/groups', { method: 'POST', body: JSON.stringify({ name: groupName }) }); setGroupName(''); return 'Group created.'; }, 'Could not create the group.'); }}>
        <label htmlFor="grp-name">New group</label><input id="grp-name" value={groupName} onChange={e => setGroupName(e.target.value)} placeholder="e.g. VIP customers" required minLength={2} /><button className="auth-button secondary" disabled={busy}>Create group</button>
      </form>
      {groups.map(g => <div className="payment-row" key={g.id}><UsersRound size={15} /><span><b>{g.name}</b><small>{g.member_count} members · {g.reachable_count} reachable</small></span><strong><button type="button" className="link-button" onClick={() => setSelected(selected === g.id ? '' : g.id)}>{selected === g.id ? 'Close' : 'Manage'}</button></strong></div>)}
    </div>
    {selected && <div className="payment-form">
      <div className="eyebrow">MEMBERS · {groups.find(g => g.id === selected)?.name}</div>
      {members.map(m => <div className="payment-row" key={m.id}><span /><span><b>{m.full_name || m.phone_number}</b><small>{m.phone_number} · {m.consent_status.replace('_', ' ')}</small></span><strong><button type="button" className="link-button" onClick={() => run(async () => { await apiFetch(`/api/v1/sms/groups/${selected}/members/${m.id}`, { method: 'DELETE' }); return 'Removed from group.'; }, 'Could not remove.')}>Remove</button></strong></div>)}
      <fieldset className="pick-list"><legend>Add contacts</legend>{contacts.filter(c => !members.some(m => m.id === c.id)).slice(0, 50).map(c => <label key={c.id} className="check"><input type="checkbox" checked={add.includes(c.id)} onChange={() => setAdd(add.includes(c.id) ? add.filter(x => x !== c.id) : [...add, c.id])} /> {c.full_name || c.phone_number}</label>)}</fieldset>
      <button type="button" className="auth-button secondary" disabled={busy || !add.length} onClick={() => run(async () => { const r = await apiFetch(`/api/v1/sms/groups/${selected}/members`, { method: 'POST', body: JSON.stringify({ contactIds: add }) }); setAdd([]); return `${r.added} added.`; }, 'Could not add members.')}>Add {add.length || ''} selected</button>
    </div>}
  </div>;
}

function TemplatesTab({ templates, busy, run }: { templates: any[]; busy: boolean; run: Run }) {
  const [name, setName] = useState(''); const [body, setBody] = useState(''); const [rendered, setRendered] = useState('');
  useEffect(() => { const t = setTimeout(() => { if (body) apiFetch('/api/v1/sms/templates/preview', { method: 'POST', body: JSON.stringify({ body }) }).then(r => setRendered(r.rendered)).catch(() => {}); else setRendered(''); }, 300); return () => clearTimeout(t); }, [body]);
  return <div className="studio-grid">
    <form className="payment-form" onSubmit={e => { e.preventDefault(); run(async () => { await apiFetch('/api/v1/sms/templates', { method: 'POST', body: JSON.stringify({ name, body }) }); setName(''); setBody(''); return 'Template saved.'; }, 'Could not save the template.'); }}>
      <div className="eyebrow">NEW TEMPLATE</div>
      <label htmlFor="tpl-name">Template name</label><input id="tpl-name" value={name} onChange={e => setName(e.target.value)} required minLength={2} />
      <label htmlFor="tpl-body">Message</label><MessageBox id="tpl-body" value={body} onChange={setBody} />
      {rendered && <div className="phone-preview" aria-label="Preview for a sample contact"><small>Preview for “Ama Mensah”</small>{rendered}</div>}
      <button className="auth-button primary" disabled={busy}>Save template</button>
    </form>
    <div className="payment-list"><div className="eyebrow">SAVED TEMPLATES</div>
      {templates.length === 0 ? <p className="empty-copy">No templates yet.</p> : templates.map(t => <div className="payment-row" key={t.id}><FileText size={15} /><span><b>{t.name}</b><small>{t.body.slice(0, 90)}{t.body.length > 90 ? '…' : ''} · {segments(t.body).parts} SMS</small></span><strong><button type="button" className="link-button" onClick={() => run(async () => { await apiFetch(`/api/v1/sms/templates/${t.id}`, { method: 'DELETE' }); return 'Template deleted.'; }, 'Could not delete.')}>Delete</button></strong></div>)}
    </div>
  </div>;
}

function AutomationsTab({ automations, approved, busy, run }: { automations: any[]; approved: any[]; busy: boolean; run: Run }) {
  const [name, setName] = useState('Birthday greetings'); const [message, setMessage] = useState('Happy birthday {first_name}! Wishing you a wonderful year from all of us.');
  const [senderId, setSenderId] = useState(''); const [hour, setHour] = useState(8);
  return <div className="studio-grid">
    <form className="payment-form" onSubmit={e => { e.preventDefault(); run(async () => { await apiFetch('/api/v1/sms/automations', { method: 'POST', body: JSON.stringify({ name, message, senderId: senderId || approved[0]?.id, sendHour: hour }) }); return 'Birthday automation switched on. It runs every day.'; }, 'Could not create the automation.'); }}>
      <div className="eyebrow">AUTOMATIC BIRTHDAY SMS</div>
      <p className="auth-hint">Every day at the hour you choose (Ghana time), contacts whose date of birth is today get this message once. People born on 29 February are greeted on 28 February in other years.</p>
      <label htmlFor="au-name">Name</label><input id="au-name" value={name} onChange={e => setName(e.target.value)} required />
      <label htmlFor="au-msg">Message</label><MessageBox id="au-msg" value={message} onChange={setMessage} />
      <label htmlFor="au-sender">Sender ID</label><select id="au-sender" value={senderId} onChange={e => setSenderId(e.target.value)}>{approved.map(s => <option key={s.id} value={s.id}>{s.sender}</option>)}</select>
      <label htmlFor="au-hour">Send at</label><select id="au-hour" value={hour} onChange={e => setHour(Number(e.target.value))}>{Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{String(h).padStart(2, '0')}:00 GMT</option>)}</select>
      <button className="auth-button primary" disabled={busy || !approved.length}><Cake size={14} /> Turn on</button>
    </form>
    <div className="payment-list"><div className="eyebrow">ACTIVE AUTOMATIONS</div>
      {automations.length === 0 ? <p className="empty-copy">None yet. Add dates of birth to contacts (CSV column date_of_birth) and switch one on.</p> : automations.map(a => <div className="payment-row" key={a.id}><Cake size={15} /><span><b>{a.name}</b><small>{String(a.send_hour).padStart(2, '0')}:00 GMT · {a.sender} · {a.contacts_with_birthday} contacts have a birthday on file · last run {a.recent_runs?.[0] ? `${a.recent_runs[0].run_date} (${a.recent_runs[0].recipients} sent)` : 'never'}</small></span><strong><span className={`pill ${a.enabled ? 'on' : ''}`}>{a.enabled ? 'ON' : 'OFF'}</span><button type="button" className="link-button" onClick={() => run(async () => { await apiFetch(`/api/v1/sms/automations/${a.id}`, { method: 'PATCH', body: JSON.stringify({ enabled: !a.enabled }) }); }, 'Could not update.')}>{a.enabled ? 'Pause' : 'Resume'}</button></strong></div>)}
    </div>
  </div>;
}

function ReportsTab({ campaigns, busy, run, setNotice }: { campaigns: any[]; busy: boolean; run: Run; setNotice: (s: string) => void }) {
  const [open, setOpen] = useState(''); const [report, setReport] = useState<any>(null);
  useEffect(() => { if (open) apiFetch(`/api/v1/sms/campaigns/${open}/report`).then(setReport).catch(e => setNotice(err(e, 'Could not load the report.'))); else setReport(null); }, [open]);
  async function csv(id: string, name: string) {
    try {
      const r = await fetch(`${API}/api/v1/sms/campaigns/${id}/report.csv`, { credentials: 'include' }); if (!r.ok) throw new Error('Download failed.');
      const url = URL.createObjectURL(await r.blob()); const a = document.createElement('a'); a.href = url; a.download = `campaign-${name.replace(/[^\w-]+/g, '-')}-report.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) { setNotice(err(e, 'Download failed.')); }
  }
  return <div className="studio-grid one">
    <div className="payment-list"><div className="eyebrow">CAMPAIGNS</div>
      {campaigns.length === 0 ? <p className="empty-copy">No campaigns yet.</p> : campaigns.slice(0, 30).map(c => <div key={c.id}>
        <div className="payment-row"><CalendarClock size={15} /><span><b>{c.name}</b><small>{c.status === 'scheduled' ? `Next: ${new Date(c.scheduled_at).toLocaleString()} · ${RECUR[c.recurrence] || 'Once'}` : `${c.message_count} messages · ${c.delivered_count} delivered · ${c.failed_count} failed`}{c.run_count > 1 ? ` · sent ${c.run_count} times` : ''}</small></span>
          <strong className="row-actions"><span className="pill on">{c.status}</span>
            <button type="button" className="link-button" onClick={() => setOpen(open === c.id ? '' : c.id)}>{open === c.id ? 'Hide' : 'Report'}</button>
            <button type="button" className="link-button" onClick={() => csv(c.id, c.name)}><Download size={11} /> CSV</button>
            {['draft', 'scheduled'].includes(c.status) && <button type="button" className="link-button" disabled={busy} onClick={() => run(async () => { await apiFetch(`/api/v1/sms/campaigns/${c.id}/cancel`, { method: 'POST' }); return 'Campaign cancelled.'; }, 'Could not cancel.')}>Cancel</button>}
          </strong></div>
        {open === c.id && report && <div className="report-grid">
          {[['Messages', report.totals.messages], ['Pending', report.totals.pending], ['Delivered', report.totals.delivered], ['Failed', report.totals.failed + report.totals.expired], ['Delivery rate', `${report.deliveryRate}%`], ['Median delivery', report.medianDeliverySeconds === null ? '—' : `${report.medianDeliverySeconds}s`]].map(([k, v]) => <div key={k as string}><strong>{v}</strong><span>{k}</span></div>)}
          {report.failureReasons.length > 0 && <p className="seg-count">Top failure reasons: {report.failureReasons.map((f: any) => `${f.code} (${f.n})`).join(', ')}</p>}
          <p className="auth-hint">{report.note}</p>
        </div>}
      </div>)}
    </div>
  </div>;
}

function DeveloperTab({ keys, canKeys, approved, busy, run }: { keys: any[]; canKeys: boolean; approved: any[]; busy: boolean; run: Run }) {
  const [name, setName] = useState(''); const [scopes, setScopes] = useState<string[]>(['sms:send', 'sms:read']); const [secret, setSecret] = useState('');
  const base = API || window.location.origin; const sender = approved[0]?.sender || 'YourBrand';
  if (!canKeys) return <p className="empty-copy">Only organisation admins and developers can manage API keys.</p>;
  return <div className="studio-grid">
    <form className="payment-form" onSubmit={e => { e.preventDefault(); run(async () => { const r = await apiFetch('/api/v1/developer/keys', { method: 'POST', body: JSON.stringify({ name, scopes }) }); setSecret(r.secret); setName(''); return 'Key created. Copy it now — it will not be shown again.'; }, 'Could not create the key.'); }}>
      <div className="eyebrow">NEW API KEY</div>
      <label htmlFor="key-name">Key name</label><input id="key-name" value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Website checkout" required minLength={2} />
      <fieldset className="pick-list"><legend>Permissions</legend>{['sms:send', 'sms:read', 'otp:send', 'otp:verify'].map(s => <label key={s} className="check"><input type="checkbox" checked={scopes.includes(s)} onChange={() => setScopes(scopes.includes(s) ? scopes.filter(x => x !== s) : [...scopes, s])} /> {s}</label>)}</fieldset>
      <button className="auth-button primary" disabled={busy || !scopes.length}><KeyRound size={14} /> Create key</button>
      {secret && <div className="secret-box"><small>Your new key (shown once):</small><code>{secret}</code><button type="button" className="link-button" onClick={() => navigator.clipboard?.writeText(secret)}>Copy</button></div>}
      <div className="eyebrow" style={{ marginTop: 18 }}>YOUR KEYS</div>
      {keys.length === 0 ? <p className="empty-copy">No keys yet.</p> : keys.map(k => <div className="payment-row" key={k.id}><KeyRound size={15} /><span><b>{k.name}</b><small>{k.key_prefix}_… · {k.scopes.join(', ')} · {k.last_used_at ? `used ${new Date(k.last_used_at).toLocaleString()}` : 'never used'}</small></span><strong>{k.revoked_at ? <span className="pill">REVOKED</span> : <button type="button" className="link-button" onClick={() => run(async () => { await apiFetch(`/api/v1/developer/keys/${k.id}`, { method: 'DELETE' }); return 'Key revoked.'; }, 'Could not revoke.')}>Revoke</button>}</strong></div>)}
    </form>
    <div className="payment-form docs">
      <div className="eyebrow">QUICK START</div>
      <p className="auth-hint">Send SMS</p>
      <pre tabIndex={0} aria-label="Example: send SMS">{`curl -X POST ${base}/api/v1/dev/sms/send \\
  -H "Authorization: Bearer YOUR_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"to":["0241234567"],"sender":"${sender}","message":"Hello from the API"}'`}</pre>
      <p className="auth-hint">Check status</p>
      <pre tabIndex={0} aria-label="Example: check status">{`curl ${base}/api/v1/dev/sms/messages/MESSAGE_ID \\
  -H "Authorization: Bearer YOUR_KEY"`}</pre>
      <p className="auth-hint">One-time passwords (6 digits, 5 min, 5 tries)</p>
      <pre tabIndex={0} aria-label="Example: one-time passwords">{`curl -X POST ${base}/api/v1/dev/otp/send -H "Authorization: Bearer YOUR_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"phone":"0241234567","sender":"${sender}"}'
# → {"otpId":"…","status":"sent"}

curl -X POST ${base}/api/v1/dev/otp/verify -H "Authorization: Bearer YOUR_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"otpId":"…","code":"123456"}'
# → {"verified":true}`}</pre>
    </div>
  </div>;
}
