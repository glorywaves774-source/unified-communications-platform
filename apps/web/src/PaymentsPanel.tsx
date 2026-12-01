import { useEffect, useState, type FormEvent } from 'react';
import QRCode from 'qrcode';
import { BadgeCent, Copy, FileText, Link2, QrCode, Send } from 'lucide-react';
import { API, apiFetch } from './api';
import type { AuthState } from './App';

const err = (e: unknown, f: string) => (e instanceof Error ? e.message : f);
const ghs = (v: unknown) => `GHS ${Number(v || 0).toLocaleString('en-GH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const STATUS: Record<string, string> = { open: 'Unpaid', partially_paid: 'Part paid', paid: 'Paid', cancelled: 'Cancelled', pending: 'Waiting for approval', successful: 'Successful', failed: 'Failed' };
const NET: Record<string, string> = { mtn: 'MTN MoMo', telecel: 'Telecel Cash', airteltigo: 'AirtelTigo Money' };

function QrButton({ url, label }: { url: string; label: string }) {
  const [src, setSrc] = useState('');
  return <>{src ? <img className="qr" src={src} alt={`QR code for ${label}`} width={132} height={132} /> : <button type="button" className="link-button" onClick={() => QRCode.toDataURL(url, { margin: 1, width: 264 }).then(setSrc)}><QrCode size={11} /> QR code</button>}</>;
}

export function PaymentsPanel({ auth }: { auth: AuthState }) {
  const [tab, setTab] = useState<'overview' | 'invoices' | 'links' | 'payments'>('overview');
  const [invoices, setInvoices] = useState<any[]>([]); const [links, setLinks] = useState<any[]>([]); const [payments, setPayments] = useState<any[]>([]);
  const [insights, setInsights] = useState<any>(null); const [provider, setProvider] = useState('mock');
  const [notice, setNotice] = useState(''); const [busy, setBusy] = useState(false);
  async function load() {
    const s = (p: Promise<any>) => p.catch(() => null);
    const [i, l, p, x] = await Promise.all(['/api/v1/collect/invoices', '/api/v1/collect/links', '/api/v1/collect/payments', '/api/v1/collect/insights'].map(u => s(apiFetch(u))));
    if (i) setInvoices(i.invoices); if (l) setLinks(l.links); if (p) { setPayments(p.payments); setProvider(p.provider); } if (x) setInsights(x);
  }
  useEffect(() => { load(); }, [auth.activeOrganisationId]);
  async function run(fn: () => Promise<string | void>, f: string) { setBusy(true); setNotice(''); try { const m = await fn(); await load(); if (m) setNotice(m); } catch (e) { setNotice(err(e, f)); } finally { setBusy(false); } }
  const copy = (url: string) => navigator.clipboard?.writeText(url).then(() => setNotice('Link copied.'));
  const [inv, setInv] = useState({ customerName: '', customerPhone: '', description: '', amount: '', allowInstallments: false, minInstallment: '', dueDate: '' });
  const [lk, setLk] = useState({ title: '', description: '', amount: '' });

  return <section className="sms-panel glass" aria-labelledby="pay-title">
    <div className="billing-head"><div><div className="eyebrow">COLLECT PAYMENTS</div><h2 id="pay-title">Get paid by <em>mobile money.</em></h2>
      <p>Send invoices (with instalments if you like), share payment links and QR codes, or take payments inside a USSD menu. Customers pay with MTN MoMo, Telecel Cash or AirtelTigo Money, and get an SMS receipt.</p></div><BadgeCent size={34} /></div>
    {provider === 'mock' && <p className="studio-warning">Test mode: no real money moves. Payment prompts go to the built-in test provider, and you confirm them yourself under "Payments". Real collection needs a payment partner and Bank of Ghana clearance (tracked in the compliance register).</p>}
    <div className="studio-tabs" role="tablist" aria-label="Payment sections">
      {([['overview', 'Overview'], ['invoices', 'Invoices'], ['links', 'Payment links'], ['payments', 'Payments']] as const).map(([id, l]) => <button key={id} role="tab" type="button" aria-selected={tab === id} className={tab === id ? 'selected' : ''} onClick={() => { setTab(id); setNotice(''); }}>{l}</button>)}
    </div>
    {tab === 'overview' && insights && <div>
      <div className="report-grid">
        {[['Collected', ghs(insights.collected)], ['Successful', insights.successfulPayments], ['Waiting', insights.pendingPayments], ['Success rate', `${insights.successRate}%`], ['Outstanding invoices', ghs(insights.invoices.outstanding)], ['Overdue invoices', insights.invoices.overdue]].map(([k, v]) => <div key={k as string}><strong>{v}</strong><span>{k}</span></div>)}
      </div>
      <div className="studio-grid">
        <div className="payment-list"><div className="eyebrow">LAST 14 DAYS</div><div className="bars" role="img" aria-label={`Daily collections for the last 14 days, total ${ghs(insights.daily.reduce((a: number, d: any) => a + d.amount, 0))}`}>
          {(() => { const max = Math.max(1, ...insights.daily.map((d: any) => d.amount)); return insights.daily.map((d: any) => <div key={d.day} title={`${d.day}: ${ghs(d.amount)}`}><i style={{ height: `${Math.max(2, d.amount / max * 100)}%` }} /><small>{d.day.slice(8)}</small></div>); })()}
        </div></div>
        <div className="payment-list"><div className="eyebrow">BY NETWORK</div>{insights.byNetwork.length ? insights.byNetwork.map((n: any) => <div className="payment-row" key={n.network}><span /><span><b>{n.name}</b><small>{n.n} payment{n.n === 1 ? '' : 's'}</small></span><strong>{ghs(n.amount)}</strong></div>) : <p className="empty-copy">No payments yet.</p>}</div>
        <div className="payment-list"><div className="eyebrow">TOP CUSTOMERS</div>{insights.topPayers.length ? insights.topPayers.map((p: any) => <div className="payment-row" key={p.payer_phone}><span /><span><b>{p.payer_name || p.payer_phone}</b><small>{p.payments} payment{p.payments === 1 ? '' : 's'}</small></span><strong>{ghs(p.total)}</strong></div>) : <p className="empty-copy">No payments yet.</p>}
          <p className="seg-count">{insights.uniquePayers} customers · {insights.returningPayers} paid more than once</p></div>
      </div>
    </div>}
    {tab === 'invoices' && <div className="studio-grid">
      <form className="payment-form" onSubmit={(e: FormEvent) => { e.preventDefault(); run(async () => { const r = await apiFetch('/api/v1/collect/invoices', { method: 'POST', body: JSON.stringify({ ...inv, amount: Number(inv.amount), minInstallment: inv.minInstallment ? Number(inv.minInstallment) : null, dueDate: inv.dueDate || null, customerPhone: inv.customerPhone || null }) }); setInv({ customerName: '', customerPhone: '', description: '', amount: '', allowInstallments: false, minInstallment: '', dueDate: '' }); return `Invoice ${r.invoice.invoice_number} created.`; }, 'Could not create the invoice.'); }}>
        <div className="eyebrow">NEW INVOICE</div>
        <label htmlFor="inv-name">Customer name</label><input id="inv-name" value={inv.customerName} onChange={e => setInv({ ...inv, customerName: e.target.value })} required minLength={2} />
        <label htmlFor="inv-phone">Customer phone (to text the invoice)</label><input id="inv-phone" value={inv.customerPhone} onChange={e => setInv({ ...inv, customerPhone: e.target.value })} placeholder="024…" />
        <label htmlFor="inv-desc">What it's for</label><input id="inv-desc" value={inv.description} onChange={e => setInv({ ...inv, description: e.target.value })} required minLength={2} />
        <label htmlFor="inv-amount">Amount (GHS)</label><input id="inv-amount" type="number" min="1" step="0.01" value={inv.amount} onChange={e => setInv({ ...inv, amount: e.target.value })} required />
        <label htmlFor="inv-due">Due date</label><input id="inv-due" type="date" value={inv.dueDate} onChange={e => setInv({ ...inv, dueDate: e.target.value })} />
        <label className="check"><input type="checkbox" checked={inv.allowInstallments} onChange={e => setInv({ ...inv, allowInstallments: e.target.checked })} /> Let the customer pay in instalments</label>
        {inv.allowInstallments && <><label htmlFor="inv-min">Smallest instalment (GHS)</label><input id="inv-min" type="number" min="1" step="0.01" value={inv.minInstallment} onChange={e => setInv({ ...inv, minInstallment: e.target.value })} /></>}
        <button className="auth-button primary" disabled={busy}><FileText size={14} /> Create invoice</button>
      </form>
      <div className="payment-list" style={{ gridColumn: 'span 2' }}><div className="eyebrow">INVOICES</div>
        {invoices.length === 0 ? <p className="empty-copy">No invoices yet.</p> : invoices.map(i => <div className="payment-row" key={i.id}><FileText size={15} /><span><b>{i.invoice_number} · {i.customer_name}</b><small>{i.description} · {ghs(i.amount_paid)} of {ghs(i.amount)} paid{i.due_date ? ` · due ${String(i.due_date).slice(0, 10)}` : ''}{i.sent_at ? ' · texted' : ''}</small></span>
          <strong className="row-actions"><span className={`pill ${i.status === 'paid' ? 'on' : ''}`}>{STATUS[i.status]}</span>
            <button type="button" className="link-button" onClick={() => copy(i.pay_url)}><Copy size={11} /> Link</button><QrButton url={i.pay_url} label={i.invoice_number} />
            {i.customer_phone && ['open', 'partially_paid'].includes(i.status) && <button type="button" className="link-button" disabled={busy} onClick={() => run(async () => { await apiFetch(`/api/v1/collect/invoices/${i.id}/send`, { method: 'POST' }); return `Invoice texted to ${i.customer_phone}.`; }, 'Could not text the invoice.')}><Send size={11} /> Text it</button>}
            {i.status === 'open' && <button type="button" className="link-button" disabled={busy} onClick={() => run(async () => { await apiFetch(`/api/v1/collect/invoices/${i.id}/cancel`, { method: 'POST' }); return 'Invoice cancelled.'; }, 'Could not cancel.')}>Cancel</button>}</strong></div>)}
      </div>
    </div>}
    {tab === 'links' && <div className="studio-grid">
      <form className="payment-form" onSubmit={(e: FormEvent) => { e.preventDefault(); run(async () => { await apiFetch('/api/v1/collect/links', { method: 'POST', body: JSON.stringify({ ...lk, amount: lk.amount ? Number(lk.amount) : null }) }); setLk({ title: '', description: '', amount: '' }); return 'Payment link created. Share it or print the QR code.'; }, 'Could not create the link.'); }}>
        <div className="eyebrow">NEW PAYMENT LINK</div>
        <label htmlFor="lk-title">Title</label><input id="lk-title" value={lk.title} onChange={e => setLk({ ...lk, title: e.target.value })} placeholder="Sunday offering" required minLength={2} />
        <label htmlFor="lk-desc">Description (optional)</label><input id="lk-desc" value={lk.description} onChange={e => setLk({ ...lk, description: e.target.value })} />
        <label htmlFor="lk-amount">Fixed amount (GHS) — leave empty to let people choose</label><input id="lk-amount" type="number" min="1" step="0.01" value={lk.amount} onChange={e => setLk({ ...lk, amount: e.target.value })} />
        <button className="auth-button primary" disabled={busy}><Link2 size={14} /> Create link</button>
      </form>
      <div className="payment-list" style={{ gridColumn: 'span 2' }}><div className="eyebrow">PAYMENT LINKS</div>
        {links.length === 0 ? <p className="empty-copy">No payment links yet.</p> : links.map(l => <div className="payment-row" key={l.id}><Link2 size={15} /><span><b>{l.title}</b><small>{l.amount ? ghs(l.amount) : 'Customer chooses amount'} · {l.payments} payment{l.payments === 1 ? '' : 's'} · {ghs(l.collected)} collected</small></span>
          <strong className="row-actions"><span className={`pill ${l.active ? 'on' : ''}`}>{l.active ? 'ON' : 'OFF'}</span>
            <button type="button" className="link-button" onClick={() => copy(l.pay_url)}><Copy size={11} /> Link</button><QrButton url={l.pay_url} label={l.title} />
            <button type="button" className="link-button" onClick={() => run(async () => { await apiFetch(`/api/v1/collect/links/${l.id}`, { method: 'PATCH', body: JSON.stringify({ active: !l.active }) }); }, 'Failed.')}>{l.active ? 'Switch off' : 'Switch on'}</button></strong></div>)}
      </div>
    </div>}
    {tab === 'payments' && <div className="payment-list"><div className="eyebrow">PAYMENTS</div>
      {payments.length === 0 ? <p className="empty-copy">No payments yet.</p> : payments.map(p => <div className="payment-row" key={p.id}><BadgeCent size={15} /><span><b>{ghs(p.amount)} · {p.payer_name || p.payer_phone}</b><small>{NET[p.network]} · {p.invoice_number || p.link_title || 'USSD'} · {new Date(p.created_at).toLocaleString()} · ref {p.provider_reference}{p.receipt_message_id ? ' · receipt sent' : ''}</small></span>
        <strong className="row-actions"><span className={`pill ${p.status === 'successful' ? 'on' : ''}`}>{STATUS[p.status]}</span>
          {p.status === 'pending' && p.provider_code === 'mock' && <><button type="button" className="link-button" disabled={busy} onClick={() => run(async () => { await apiFetch(`/api/v1/collect/payments/${p.id}/simulate`, { method: 'POST', body: JSON.stringify({ outcome: 'successful' }) }); return 'Test payment marked successful.'; }, 'Failed.')}>Test: approve</button>
            <button type="button" className="link-button" disabled={busy} onClick={() => run(async () => { await apiFetch(`/api/v1/collect/payments/${p.id}/simulate`, { method: 'POST', body: JSON.stringify({ outcome: 'failed' }) }); return 'Test payment marked declined.'; }, 'Failed.')}>Test: decline</button></>}</strong></div>)}
    </div>}
    {notice && <div className="auth-message" role="status">{notice}</div>}
  </section>;
}

/** Public page customers open from an invoice/payment link or QR code. No sign-in. */
export function PayPage({ code }: { code: string }) {
  const [info, setInfo] = useState<any>(null); const [error, setError] = useState('');
  const [phone, setPhone] = useState(''); const [network, setNetwork] = useState(''); const [amount, setAmount] = useState(''); const [name, setName] = useState('');
  const [state, setState] = useState<'form' | 'waiting' | 'successful' | 'failed'>('form'); const [msg, setMsg] = useState(''); const [ref, setRef] = useState(''); const [busy, setBusy] = useState(false);
  const load = () => fetch(`${API}/api/v1/public/pay/${code}`).then(async r => { const d = await r.json(); if (!r.ok) throw new Error(d.message || 'Not found'); setInfo(d); }).catch(e => setError(err(e, 'Not found')));
  useEffect(() => { load(); }, [code]);
  useEffect(() => {
    if (state !== 'waiting' || !ref) return;
    const t = setInterval(async () => { const r = await fetch(`${API}/api/v1/public/pay/${code}/status/${ref}`).then(x => x.json()).catch(() => null); if (r && r.status !== 'pending') { setState(r.status); clearInterval(t); load(); } }, 3000);
    return () => clearInterval(t);
  }, [state, ref]);
  async function pay(e: FormEvent) {
    e.preventDefault(); setBusy(true); setMsg('');
    try {
      const r = await fetch(`${API}/api/v1/public/pay/${code}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone, network: network || undefined, amount: info.fixedAmount ?? Number(amount), name }) });
      const d = await r.json(); if (!r.ok) throw new Error(d.message || 'Payment could not start.');
      setRef(d.reference); setMsg(d.message); setState('waiting');
    } catch (e) { setMsg(err(e, 'Payment could not start.')); } finally { setBusy(false); }
  }
  return <main className="shell unsubscribe"><section className="auth-card glass pay-card tilt" data-tilt="3" aria-live="polite">
    {error ? <><h1>Payment page not found</h1><p>{error}</p></> : !info ? <p>Loading…</p> : <>
      <div className="eyebrow">{info.organisation}</div>
      <h1>{info.title}</h1>{info.description && <p>{info.description}</p>}
      {info.kind === 'invoice' && <p className="pay-amounts">Total {ghs(info.amount)} · Paid {ghs(info.amountPaid)} · <b>Due {ghs(info.amountDue)}</b></p>}
      {info.testMode && <p className="studio-warning">Test mode — no real money will move.</p>}
      {state === 'successful' ? <><h2 className="pop-in">Payment received <span className="tick" aria-hidden="true">✓</span></h2><p>Thank you. A receipt has been sent by SMS. Reference {ref}.</p></>
        : state === 'failed' ? <><h2>Payment not completed</h2><p>The payment was declined or timed out.</p><button className="auth-button primary" onClick={() => { setState('form'); setMsg(''); }}>Try again</button></>
          : state === 'waiting' ? <><h2>Check your phone</h2><p>{msg}</p><p className="auth-hint">This page updates automatically.</p></>
            : !info.payable ? <p>{info.status === 'paid' ? 'This invoice has been paid in full. Thank you.' : 'This payment page is closed.'}</p>
              : <form onSubmit={pay}>
                <label htmlFor="pay-phone">Mobile money number</label><input id="pay-phone" value={phone} onChange={e => setPhone(e.target.value)} placeholder="024 123 4567" inputMode="tel" autoComplete="tel" required />
                <label htmlFor="pay-net">Network</label><select id="pay-net" value={network} onChange={e => setNetwork(e.target.value)}><option value="">Detect from number</option>{info.networks.map((n: any) => <option key={n.code} value={n.code}>{n.name}</option>)}</select>
                {info.fixedAmount === null && <><label htmlFor="pay-amount">Amount (GHS)</label><input id="pay-amount" type="number" min={info.minAmount} max={info.maxAmount} step="0.01" value={amount} onChange={e => setAmount(e.target.value)} required /></>}
                <label htmlFor="pay-name">Your name (optional)</label><input id="pay-name" value={name} onChange={e => setName(e.target.value)} autoComplete="name" />
                <button className="auth-button primary" disabled={busy}>{busy ? 'Starting…' : `Pay ${info.fixedAmount !== null ? ghs(info.fixedAmount) : ''} with mobile money`}</button>
                {msg && <div className="auth-message" role="alert">{msg}</div>}
                <p className="auth-hint">You'll get a prompt on your phone. Approve it with your mobile money PIN. Never share your PIN with anyone.</p>
              </form>}
    </>}
  </section></main>;
}
