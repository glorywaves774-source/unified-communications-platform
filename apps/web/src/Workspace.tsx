import { useEffect, useState, type ReactNode } from 'react';
import { BadgeCent, Building2, Database, PhoneIncoming, CheckCircle2, Circle, Code2, Headset, Inbox, LayoutDashboard, LogOut, Menu, MessageSquareText, Phone, PhoneCall, Settings, ShieldCheck, Wallet, X, Zap } from 'lucide-react';
import { apiFetch, clearFlash, peekFlash } from './api';
import { CompliancePanel, ContactCentrePanel, GoLiveChecklist, IvrPanel, OmnichannelPanel, ResellerPanel, SecurityPanel, SmsPanel, VoiceBroadcastPanel, WalletPanel, type AuthState } from './App';
import { MessagingStudio } from './MessagingStudio';
import { TwoWayPanel, UssdPanel } from './EngagementPanels';
import { PaymentsPanel } from './PaymentsPanel';
import { NumberPoolPanel, NumbersPanel } from './NumbersPanel';

export type AuthConfig = { emailVerificationRequired: boolean; emailConnected: boolean; environment: string };
type Section = { id: string; label: string; icon: any; ownerOnly?: boolean; title: string; intro: string };
const SECTIONS: Section[] = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard, title: 'Dashboard', intro: 'Your organisation at a glance.' },
  { id: 'messaging', label: 'Bulk SMS', icon: MessageSquareText, title: 'Bulk SMS', intro: 'Sender IDs, contacts, campaigns, templates, automations, reports and the developer API.' },
  { id: 'inbox', label: 'Inbox & keywords', icon: Inbox, title: 'Two-way SMS', intro: 'Short codes, keywords, automatic replies and your SMS inbox.' },
  { id: 'numbers', label: 'Virtual numbers', icon: PhoneIncoming, title: 'Virtual numbers', intro: 'Business phone numbers: call forwarding, opening hours, voicemail and texts.' },
  { id: 'ussd', label: 'USSD apps', icon: Phone, title: 'USSD apps', intro: 'Build and test USSD menus.' },
  { id: 'payments', label: 'Payments', icon: BadgeCent, title: 'Payments', intro: 'Invoices, payment links, QR codes and mobile-money collections.' },
  { id: 'voice', label: 'Voice & IVR', icon: PhoneCall, title: 'Voice & IVR', intro: 'Voice broadcasts and call flows.' },
  { id: 'contact-centre', label: 'Contact centre', icon: Headset, title: 'Contact centre', intro: 'Queues, agents and customer conversations across channels.' },
  { id: 'billing', label: 'Wallet & billing', icon: Wallet, title: 'Wallet & billing', intro: 'Prepaid balance, funding and usage.' },
  { id: 'reseller', label: 'Reseller', icon: Building2, title: 'Reseller & white-label', intro: 'Serve your own customers under your brand.' },
  { id: 'settings', label: 'Settings & security', icon: Settings, title: 'Settings & security', intro: 'Your account, two-step sign-in and organisations.' },
  { id: 'number-pool', label: 'Number pool', icon: Database, ownerOnly: true, title: 'Number pool', intro: 'The phone numbers the platform holds and rents to customers.' },
  { id: 'compliance', label: 'Compliance', icon: ShieldCheck, ownerOnly: true, title: 'Compliance register', intro: 'Licences and approvals needed before commercial launch.' },
];
const current = () => { const id = window.location.hash.replace(/^#\/?/, ''); return SECTIONS.some(s => s.id === id) ? id : 'dashboard'; };

export function Workspace({ auth, setAuth, memberships, config, onLogout }: { auth: AuthState; setAuth: (a: AuthState) => void; memberships: Array<{ id: string; display_name: string; role: string }>; config: AuthConfig; onLogout: () => void }) {
  const [section, setSection] = useState(current()); const [navOpen, setNavOpen] = useState(false); const [switching, setSwitching] = useState(false); const [flash, setFlashMsg] = useState(peekFlash);
  useEffect(() => { clearFlash(); }, []);
  useEffect(() => { const f = () => { setSection(current()); setNavOpen(false); window.scrollTo(0, 0); }; window.addEventListener('hashchange', f); return () => window.removeEventListener('hashchange', f); }, []);
  useEffect(() => { const s = SECTIONS.find(x => x.id === section); document.title = `${s?.title || 'Dashboard'} · Textora`; }, [section]);
  const visible = SECTIONS.filter(s => !s.ownerOnly || auth.user.isPlatformOwner);
  const sec = visible.find(s => s.id === section) || visible[0];
  const org = memberships.find(o => o.id === auth.activeOrganisationId);
  async function switchOrg(id: string) { setSwitching(true); try { await apiFetch(`/api/v1/organisations/${id}/switch`, { method: 'POST', body: '{}' }); setAuth({ ...auth, activeOrganisationId: id }); } finally { setSwitching(false); } }

  let body: ReactNode;
  switch (sec.id) {
    case 'dashboard': body = <Dashboard auth={auth} />; break;
    case 'messaging': body = <><SmsPanel auth={auth} /><MessagingStudio auth={auth} /></>; break;
    case 'inbox': body = <TwoWayPanel auth={auth} />; break;
    case 'ussd': body = <UssdPanel auth={auth} />; break;
    case 'numbers': body = <NumbersPanel auth={auth} />; break;
    case 'number-pool': body = <NumberPoolPanel />; break;
    case 'payments': body = <PaymentsPanel auth={auth} />; break;
    case 'voice': body = <><VoiceBroadcastPanel auth={auth} /><IvrPanel auth={auth} /></>; break;
    case 'contact-centre': body = <><ContactCentrePanel auth={auth} /><OmnichannelPanel auth={auth} /></>; break;
    case 'billing': body = <WalletPanel auth={auth} />; break;
    case 'reseller': body = <ResellerPanel auth={auth} />; break;
    case 'settings': body = <SecurityPanel auth={auth} onChange={patch => setAuth({ ...auth, user: { ...auth.user, ...patch } })} />; break;
    case 'compliance': body = <><GoLiveChecklist /><CompliancePanel /></>; break;
  }

  return <div className="app-shell">
    <a className="skip-link" href="#main">Skip to content</a>
    <aside className={`app-nav ${navOpen ? 'open' : ''}`} aria-label="Main menu">
      <a className="brand" href="#/dashboard"><span className="brand-mark"><Zap size={17} /></span><span>TEXT<span className="brand-light">ORA</span></span></a>
      <nav><ul>{visible.map(({ id, label, icon: Icon }) => <li key={id}><a href={`#/${id}`} aria-current={sec.id === id ? 'page' : undefined}><Icon size={16} /> {label}</a></li>)}</ul></nav>
      <button type="button" className="nav-signout" onClick={onLogout}><LogOut size={15} /> Sign out</button>
    </aside>
    <div className="app-main">
      <header className="app-top">
        <button type="button" className="nav-toggle" aria-label={navOpen ? 'Close menu' : 'Open menu'} aria-expanded={navOpen} onClick={() => setNavOpen(!navOpen)}>{navOpen ? <X size={18} /> : <Menu size={18} />}</button>
        <div className="app-title"><h1>{sec.title}</h1><p>{sec.intro}</p></div>
        <div className="app-user">
          <label htmlFor="org-switch" className="sr-only">Organisation</label>
          {memberships.length > 1 ? <select id="org-switch" value={auth.activeOrganisationId || ''} disabled={switching} onChange={e => switchOrg(e.target.value)}>{memberships.map(o => <option key={o.id} value={o.id}>{o.display_name}</option>)}</select> : <span className="org-name">{org?.display_name}</span>}
          <span className="user-chip" title={auth.user.email}>{auth.user.fullName.split(' ').map(p => p[0]).slice(0, 2).join('').toUpperCase()}</span>
        </div>
      </header>
      {!config.emailConnected && <div className="preview-banner" role="note"><strong>Preview mode.</strong> Email isn't connected yet{config.emailVerificationRequired ? '' : ', so email confirmation and password-reset emails are switched off'}. SMS, USSD and payments use test providers: nothing reaches real phones or wallets.</div>}
      {flash && <div className="flash" role="status"><span>{flash}</span><button type="button" className="link-button" onClick={() => setFlashMsg('')}>Dismiss</button></div>}
      <main id="main" className="app-content" tabIndex={-1}><div key={sec.id} className="page-enter">{body}</div></main>
    </div>
  </div>;
}

function Dashboard({ auth }: { auth: AuthState }) {
  const [d, setD] = useState<any>({});
  useEffect(() => {
    const s = (p: Promise<any>) => p.catch(() => null);
    Promise.all(['/api/v1/billing/summary', '/api/v1/sms/sender-ids', '/api/v1/sms/contacts?limit=100', '/api/v1/sms/campaigns', '/api/v1/sms/inbox', '/api/v1/collect/insights', '/api/v1/ussd/apps', '/api/v1/sms/groups', '/api/v1/numbers'].map(u => s(apiFetch(u))))
      .then(([bill, snd, con, cmp, inb, pay, ussd, grp, num]) => setD({ bill, snd, con, cmp, inb, pay, ussd, grp, num }));
  }, [auth.activeOrganisationId]);
  const approved = d.snd?.senderIds?.filter((x: any) => x.status === 'approved').length || 0;
  const steps = [
    { done: (d.snd?.senderIds?.length || 0) > 0, label: 'Request a sender ID (your brand name on SMS)', href: '#/messaging' },
    { done: approved > 0, label: 'Get the sender ID approved', href: '#/messaging' },
    { done: (d.con?.contacts?.length || 0) > 0, label: 'Add or import contacts', href: '#/messaging' },
    { done: (d.cmp?.campaigns?.length || 0) > 0, label: 'Send your first campaign', href: '#/messaging' },
    { done: (d.num?.numbers?.length || 0) > 0, label: 'Get a business phone number', href: '#/numbers' },
    { done: (d.ussd?.apps?.length || 0) > 0, label: 'Build a USSD menu', href: '#/ussd' },
    { done: (d.pay?.successfulPayments || 0) + (d.pay?.pendingPayments || 0) > 0, label: 'Create an invoice or payment link', href: '#/payments' },
  ];
  const tiles: Array<[string, string, string]> = [
    ['Wallet balance', `${d.bill?.wallet?.currency || 'GHS'} ${Number(d.bill?.wallet?.balance || 0).toFixed(2)}`, '#/billing'],
    ['Contacts', d.con ? `${d.con.contacts.length}${d.con.contacts.length === 100 ? '+' : ''}` : '—', '#/messaging'],
    ['Campaigns', String(d.cmp?.campaigns?.length ?? '—'), '#/messaging'],
    ['Unread texts', String(d.inb?.unread ?? '—'), '#/inbox'],
    ['Collected', `GHS ${Number(d.pay?.collected || 0).toFixed(2)}`, '#/payments'],
    ['Virtual numbers', String(d.num?.numbers?.length ?? '—'), '#/numbers'],
  ];
  return <>
    <p className="greeting">Welcome, {auth.user.fullName}</p>
    <div className="dash-tiles">{tiles.map(([k, v, href], i) => <a key={k} className="dash-tile glass tilt" data-tilt="8" style={{ '--i': i } as any} href={href}><span>{k}</span><strong>{v}</strong></a>)}</div>
    <div className="dash-grid">
      <section className="glass dash-card tilt" data-tilt="3" aria-labelledby="getting-started"><div className="eyebrow">GETTING STARTED</div><h2 id="getting-started">{steps.filter(s => s.done).length} of {steps.length} done</h2>
        <ol className="checklist">{steps.map(s => <li key={s.label}>{s.done ? <CheckCircle2 size={16} className="ok" aria-label="Done" /> : <Circle size={16} aria-label="Not done" />}<a href={s.href}>{s.label}</a></li>)}</ol></section>
      <section className="glass dash-card tilt" data-tilt="3" aria-labelledby="recent-campaigns"><div className="eyebrow">RECENT CAMPAIGNS</div><h2 id="recent-campaigns" className="sr-only">Recent campaigns</h2>
        {d.cmp?.campaigns?.length ? d.cmp.campaigns.slice(0, 5).map((c: any) => <div className="payment-row" key={c.id}><MessageSquareText size={15} /><span><b>{c.name}</b><small>{c.message_count} messages · {c.delivered_count} delivered</small></span><strong>{c.status}</strong></div>) : <p className="empty-copy">No campaigns yet. <a href="#/messaging">Create one</a>.</p>}</section>
      <section className="glass dash-card tilt" data-tilt="3" aria-labelledby="recent-texts"><div className="eyebrow">LATEST TEXTS IN</div><h2 id="recent-texts" className="sr-only">Latest texts</h2>
        {d.inb?.messages?.length ? d.inb.messages.slice(0, 5).map((m: any) => <div className="payment-row" key={m.id}><Inbox size={15} /><span><b>{m.full_name || m.from_number}</b><small>“{m.body.slice(0, 60)}”</small></span><strong>{new Date(m.received_at).toLocaleDateString()}</strong></div>) : <p className="empty-copy">No texts yet. <a href="#/inbox">Set up a keyword</a>.</p>}</section>
      <section className="glass dash-card tilt" data-tilt="3" aria-labelledby="dev-api"><div className="eyebrow">DEVELOPERS</div><h2 id="dev-api"><Code2 size={16} /> API & OTP</h2><p className="empty-copy">Create API keys and copy code samples under <a href="#/messaging">Bulk SMS → Developer API</a>.</p></section>
    </div>
  </>;
}
