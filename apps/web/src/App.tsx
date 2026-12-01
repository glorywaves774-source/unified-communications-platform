import { useEffect, useState, type FormEvent } from 'react';
import QRCode from 'qrcode';
import { Users, Activity, ArrowUpRight, AudioLines, Blocks, Code2, CreditCard, Headphones, MessageSquareText, Receipt, ShieldCheck, Wallet, Zap, PhoneCall, Radio, Headset, ListChecks } from 'lucide-react';
import { API, apiFetch, resetCsrf, setFlash } from './api';
import { Workspace, type AuthConfig } from './Workspace';

const services = [
  { icon: MessageSquareText, title: 'SMS Messaging', detail: 'Bulk, transactional, scheduled messaging and delivery reporting.', status: 'Planned' },
  { icon: AudioLines, title: 'Voice Communications', detail: 'Voice broadcast, IVR, voice OTP and text-to-speech workflows.', status: 'Foundation' },
  { icon: PhoneCall, title: 'IVR & Call Flows', detail: 'Versioned menus, DTMF routing, queue handoffs and flow simulation.', status: 'M9 Foundation' },
  { icon: Users, title: 'Reseller & White-label', detail: 'Customer portfolios, custom pricing and reseller branding.', status: 'M10 Foundation' },
  { icon: Headphones, title: 'Contact Centre', detail: 'Agent queues, call routing, supervision and service analytics.', status: 'Planned' },
  { icon: Code2, title: 'Developer API', detail: 'Unified APIs, webhooks, keys and developer documentation.', status: 'Planned' },
];


export type AuthState = { user:{email:string;fullName:string;emailVerified:boolean;mfaEnabled:boolean;isPlatformOwner:boolean}; organisations:Array<{id:string;display_name:string;role:string}>; activeOrganisationId:string|null };
// An empty VITE_API_URL means same-origin (portal and API served together, as in the online preview).
export function WalletPanel({auth}:{auth:AuthState}) {
  const [summary,setSummary]=useState<any>(null); const [payments,setPayments]=useState<any[]>([]); const [amount,setAmount]=useState(''); const [provider,setProvider]=useState(''); const [message,setMessage]=useState(''); const [busy,setBusy]=useState(false);
  async function api(path:string,options:RequestInit={}){return apiFetch(path,options);}
  async function load(){try{const [s,p]=await Promise.all([api('/api/v1/billing/summary'),api('/api/v1/payments')]);setSummary(s);setPayments(p.payments)}catch(e){setMessage(e instanceof Error?e.message:'Unable to load billing data.')}}
  useEffect(()=>{load()},[auth.activeOrganisationId]);
  async function createPayment(e:FormEvent){e.preventDefault();setBusy(true);setMessage('');try{const key=crypto.randomUUID();const data=await api('/api/v1/payments',{method:'POST',headers:{'Idempotency-Key':key},body:JSON.stringify({amount:Number(amount),provider})});setMessage(data.message);setAmount('');await load()}catch(e){setMessage(e instanceof Error?e.message:'Could not create payment intent.')}finally{setBusy(false)}}
  return <section className="billing-panel glass">
    <div className="billing-head"><div><div className="eyebrow">SHARED WALLET & BILLING</div><h2>Funding, usage, <em>under control.</em></h2><p>Real ledger-backed balances and payment records. No payment is marked successful until provider confirmation and reconciliation.</p></div><Wallet size={34}/></div>
    <div className="billing-grid">
      <article className="balance-card"><span>Available wallet</span><strong>{summary?.wallet?.currency||'GHS'} {Number(summary?.wallet?.balance||0).toFixed(2)}</strong><small>Low-balance alert: {Number(summary?.wallet?.low_balance_threshold||0).toFixed(2)}</small></article>
      <article className="balance-card"><span>Confirmed funding</span><strong>GHS {Number(summary?.payments?.funded||0).toFixed(2)}</strong><small>{Number(summary?.payments?.pending||0).toFixed(2)} pending</small></article>
      <article className="balance-card"><span>Billed usage</span><strong>GHS {Number(summary?.usage?.usage_spend||0).toFixed(2)}</strong><small>{summary?.usage?.usage_count||0} usage records</small></article>
    </div>
    <div className="billing-lower">
      <form className="payment-form" onSubmit={createPayment}><div className="eyebrow">CREATE FUNDING INTENT</div><label htmlFor="f-amount-ghs-1">Amount (GHS)</label><input id="f-amount-ghs-1" type="number" min="0.01" step="0.01" value={amount} onChange={e=>setAmount(e.target.value)} required/><label htmlFor="f-approved-payment-provider-2">Approved payment provider</label><input id="f-approved-payment-provider-2" value={provider} onChange={e=>setProvider(e.target.value)} placeholder="e.g. configured gateway" required/><button className="auth-button primary" disabled={busy}><CreditCard size={15}/>{busy?'Creating…':'Create payment intent'}</button><p className="auth-hint">This creates a pending intent only. It does not simulate a successful payment.</p></form>
      <div className="payment-list"><div className="eyebrow">RECENT PAYMENTS</div>{payments.length===0?<p className="empty-copy">No payment records yet.</p>:payments.slice(0,5).map(p=><div className="payment-row" key={p.id}><Receipt size={15}/><span><b>{p.reference}</b><small>{p.provider} · {new Date(p.created_at).toLocaleString()}</small></span><strong>{p.currency} {Number(p.amount).toFixed(2)}<small>{p.status}</small></strong></div>)}</div>
    </div>
    {message&&<div className="auth-message">{message}</div>}
  </section>;
}


export function SmsPanel({auth}:{auth:AuthState}) {
  const [contacts,setContacts]=useState<any[]>([]); const [senders,setSenders]=useState<any[]>([]); const [campaigns,setCampaigns]=useState<any[]>([]);
  const [phone,setPhone]=useState(''); const [contactName,setContactName]=useState(''); const [sender,setSender]=useState(''); const [campaignName,setCampaignName]=useState(''); const [message,setMessage]=useState(''); const [notice,setNotice]=useState(''); const [busy,setBusy]=useState(false);
  async function api(path:string,options:RequestInit={}){return apiFetch(path,options);}
  async function load(){try{const [c,s,g]=await Promise.all([api('/api/v1/sms/contacts'),api('/api/v1/sms/sender-ids'),api('/api/v1/sms/campaigns')]);setContacts(c.contacts);setSenders(s.senderIds);setCampaigns(g.campaigns)}catch(e){setNotice(e instanceof Error?e.message:'Unable to load SMS data.')}}
  useEffect(()=>{load()},[auth.activeOrganisationId]);
  async function addContact(e:FormEvent){e.preventDefault();setBusy(true);setNotice('');try{await api('/api/v1/sms/contacts',{method:'POST',body:JSON.stringify({phoneNumber:phone,fullName:contactName,consentStatus:'opted_in',consentSource:'customer_portal'})});setPhone('');setContactName('');setNotice('Contact added with explicit opt-in.');await load()}catch(e){setNotice(e instanceof Error?e.message:'Could not add contact.')}finally{setBusy(false)}}
  async function addSender(e:FormEvent){e.preventDefault();setBusy(true);setNotice('');try{await api('/api/v1/sms/sender-ids',{method:'POST',body:JSON.stringify({sender,purpose:'Customer messaging'})});setSender('');setNotice('Sender ID created as draft. Submit it for review before use.');await load()}catch(e){setNotice(e instanceof Error?e.message:'Could not create sender ID.')}finally{setBusy(false)}}
  async function createCampaign(e:FormEvent){e.preventDefault();setBusy(true);setNotice('');try{const approved=senders.find(x=>x.status==='approved');if(!approved)throw new Error('An approved sender ID is required before a campaign can be created.');if(!contacts.length)throw new Error('Add at least one opted-in contact first.');await api('/api/v1/sms/campaigns',{method:'POST',body:JSON.stringify({name:campaignName,message,senderId:approved.id,contactIds:contacts.filter(c=>c.consent_status!=='opted_out').map(c=>c.id),providerCode:'mock'})});setCampaignName('');setMessage('');setNotice('Campaign created. Queue it from the campaign workflow.');await load()}catch(e){setNotice(e instanceof Error?e.message:'Could not create campaign.')}finally{setBusy(false)}}
  return <section className="sms-panel glass"><div className="billing-head"><div><div className="eyebrow">M4 · SMS ENGINE</div><h2>Messaging, <em>with proof.</em></h2><p>Tenant-scoped contacts, consent, sender IDs, campaigns and delivery states. The local mock provider never pretends that acceptance equals delivery.</p></div><MessageSquareText size={34}/></div><div className="sms-grid"><form className="payment-form" onSubmit={addContact}><div className="eyebrow">ADD CONTACT</div><label htmlFor="f-phone-number-3">Phone number</label><input id="f-phone-number-3" value={phone} onChange={e=>setPhone(e.target.value)} placeholder="+233..." required/><label htmlFor="f-full-name-4">Full name</label><input id="f-full-name-4" value={contactName} onChange={e=>setContactName(e.target.value)} placeholder="Contact name"/><button className="auth-button primary" disabled={busy}>Add opted-in contact</button></form><form className="payment-form" onSubmit={addSender}><div className="eyebrow">SENDER ID</div><label htmlFor="f-sender-name-5">Sender name</label><input id="f-sender-name-5" value={sender} onChange={e=>setSender(e.target.value)} placeholder="YourBrand" required maxLength={11}/><button className="auth-button secondary" disabled={busy}>Create sender request</button><p className="auth-hint">Approval is controlled by the platform review workflow.</p></form><form className="payment-form" onSubmit={createCampaign}><div className="eyebrow">CAMPAIGN</div><label htmlFor="f-campaign-name-6">Campaign name</label><input id="f-campaign-name-6" value={campaignName} onChange={e=>setCampaignName(e.target.value)} required/><label htmlFor="f-message-7">Message</label><textarea id="f-message-7" className="sms-textarea" value={message} onChange={e=>setMessage(e.target.value)} required maxLength={1600}/><button className="auth-button primary" disabled={busy}>Create campaign</button></form></div><div className="sms-summary"><div><strong>{contacts.length}</strong><span>Contacts</span></div><div><strong>{senders.filter(x=>x.status==='approved').length}</strong><span>Approved senders</span></div><div><strong>{campaigns.length}</strong><span>Campaigns</span></div><div><strong>MOCK</strong><span>Provider</span></div></div>{campaigns.length>0&&<div className="payment-list"><div className="eyebrow">RECENT CAMPAIGNS</div>{campaigns.slice(0,5).map(c=><div className="payment-row" key={c.id}><MessageSquareText size={15}/><span><b>{c.name}</b><small>{c.message_count} messages · {c.delivered_count} delivered · {c.failed_count} failed</small></span><strong>{c.status}<small>{c.sender_id}</small></strong></div>)}</div>}{notice&&<div className="auth-message">{notice}</div>}</section>;
}

export function ContactCentrePanel({auth}:{auth:AuthState}) {
  const [queues,setQueues]=useState<any[]>([]); const [agents,setAgents]=useState<any[]>([]); const [items,setItems]=useState<any[]>([]); const [summary,setSummary]=useState<any>(null);
  const [queueName,setQueueName]=useState('Customer Support'); const [agentName,setAgentName]=useState(auth.user.fullName); const [presence,setPresence]=useState('available'); const [notice,setNotice]=useState(''); const [busy,setBusy]=useState(false);
  async function api(path:string,options:RequestInit={}){return apiFetch(path,options);}
  async function load(){try{const [q,a,i,m]=await Promise.all([api('/api/v1/contact-centre/queues'),api('/api/v1/contact-centre/agents'),api('/api/v1/contact-centre/interactions'),api('/api/v1/contact-centre/summary')]);setQueues(q.queues);setAgents(a.agents);setItems(i.interactions);setSummary(m)}catch(e){setNotice(e instanceof Error?e.message:'Unable to load contact centre data.');}}
  useEffect(()=>{load()},[auth.activeOrganisationId]);
  async function createQueue(e:FormEvent){e.preventDefault();setBusy(true);try{await api('/api/v1/contact-centre/queues',{method:'POST',body:JSON.stringify({name:queueName,channel:'voice',strategy:'round_robin'})});setNotice('Queue created.');await load()}catch(e){setNotice(e instanceof Error?e.message:'Could not create queue.')}finally{setBusy(false)}}
  async function registerAgent(e:FormEvent){e.preventDefault();setBusy(true);try{await api('/api/v1/contact-centre/agents/me',{method:'POST',body:JSON.stringify({displayName:agentName})});setNotice('Agent workspace activated.');await load()}catch(e){setNotice(e instanceof Error?e.message:'Could not activate agent workspace.')}finally{setBusy(false)}}
  async function changePresence(value:string){setPresence(value);try{await api('/api/v1/contact-centre/agents/me/presence',{method:'PATCH',body:JSON.stringify({presence:value})});await load()}catch(e){setNotice(e instanceof Error?e.message:'Could not update presence.')}}
  async function joinQueue(id:string){setBusy(true);try{const d=await api(`/api/v1/contact-centre/queues/${id}/join`,{method:'POST'});setNotice(d.message);await load()}catch(e){setNotice(e instanceof Error?e.message:'Could not join queue.')}finally{setBusy(false)}}
  async function claimInteraction(id:string){setBusy(true);try{await api(`/api/v1/contact-centre/interactions/${id}/claim`,{method:'POST'});setNotice('Interaction assigned to your agent workspace.');await load()}catch(e){setNotice(e instanceof Error?e.message:'Could not claim interaction.')}finally{setBusy(false)}}
  async function setInteractionStatus(id:string,status:string){setBusy(true);try{await api(`/api/v1/contact-centre/interactions/${id}`,{method:'PATCH',body:JSON.stringify({status})});setNotice(`Interaction marked ${status.replace('_',' ')}.`);await load()}catch(e){setNotice(e instanceof Error?e.message:'Could not update interaction.')}finally{setBusy(false)}}
  async function createInteraction(){if(!queues.length){setNotice('Create a queue before logging a new interaction.');return;}setBusy(true);try{await api('/api/v1/contact-centre/interactions',{method:'POST',body:JSON.stringify({queueId:queues[0].id,channel:'voice',direction:'inbound',customerName:'New customer enquiry',subject:'Inbound support request',priority:3})});setNotice('Interaction added to the queue. This is a workspace record, not a live carrier call.');await load()}catch(e){setNotice(e instanceof Error?e.message:'Could not create interaction.')}finally{setBusy(false)}}
  return <section className="sms-panel glass"><div className="billing-head"><div><div className="eyebrow">M7 · CONTACT CENTRE & AGENT WORKSPACE</div><h2>Every customer, <em>heard and handled.</em></h2><p>Queue operations, agent presence, interaction assignment and wrap-up records across supported channels. This is an application workflow foundation; no live telephony connection is implied.</p></div><Headset size={34}/></div>
    <div className="sms-summary"><div><strong>{summary?.today?.waiting||0}</strong><span>Waiting</span></div><div><strong>{summary?.today?.in_progress||0}</strong><span>In progress</span></div><div><strong>{summary?.agents?.available||0}</strong><span>Agents available</span></div><div><strong>{summary?.today?.completed||0}</strong><span>Completed today</span></div></div>
    <div className="sms-grid"><form className="payment-form" onSubmit={createQueue}><div className="eyebrow">QUEUE SETUP</div><label htmlFor="f-queue-name-8">Queue name</label><input id="f-queue-name-8" value={queueName} onChange={e=>setQueueName(e.target.value)} required/><button className="auth-button primary" disabled={busy}><ListChecks size={15}/>Create queue</button><p className="auth-hint">Queues are private to the active organisation.</p></form><form className="payment-form" onSubmit={registerAgent}><div className="eyebrow">AGENT PROFILE</div><label htmlFor="f-display-name-9">Display name</label><input id="f-display-name-9" value={agentName} onChange={e=>setAgentName(e.target.value)} required/><button className="auth-button secondary" disabled={busy}><Users size={15}/>Activate my workspace</button><label htmlFor="f-my-presence-10">My presence</label><select id="f-my-presence-10" value={presence} onChange={e=>changePresence(e.target.value)}><option value="available">Available</option><option value="busy">Busy</option><option value="break">Break</option><option value="wrap_up">Wrap-up</option><option value="offline">Offline</option></select></form><div className="payment-form"><div className="eyebrow">INTERACTION INTAKE</div><p className="auth-hint">Create a sample queue record to exercise routing and agent workflows. It does not initiate a call.</p><button className="auth-button primary" disabled={busy||!queues.length} onClick={createInteraction}>Add inbound interaction</button></div></div>
    <div className="sms-grid"><div className="payment-list"><div className="eyebrow">QUEUES</div>{queues.length===0?<p className="empty-copy">No queues configured.</p>:queues.map(q=><div className="payment-row" key={q.id}><ListChecks size={15}/><span><b>{q.name}</b><small>{q.channel} · {q.strategy}</small></span><strong>{q.open_interactions} open<small>{q.agent_count} agents</small><button className="auth-button secondary" disabled={busy} onClick={()=>joinQueue(q.id)}>Join queue</button></strong></div>)}</div><div className="payment-list"><div className="eyebrow">AGENT PRESENCE</div>{agents.length===0?<p className="empty-copy">No agents registered.</p>:agents.map(a=><div className="payment-row" key={a.id}><Users size={15}/><span><b>{a.display_name}</b><small>{a.active_interactions} active interactions</small></span><strong>{a.presence}</strong></div>)}</div></div>
    <div className="payment-list"><div className="eyebrow">RECENT INTERACTIONS</div>{items.length===0?<p className="empty-copy">No interactions have been recorded.</p>:items.slice(0,8).map(i=><div className="payment-row" key={i.id}><Headset size={15}/><span><b>{i.customer_name||i.subject||'Customer interaction'}</b><small>{i.channel} · {i.queue_name||'Unqueued'} · {i.agent_name||'Unassigned'}</small></span><strong>{i.status}<small>Priority {i.priority}</small>{i.status==='waiting'&&!i.agent_name&&<button className="auth-button secondary" disabled={busy} onClick={()=>claimInteraction(i.id)}>Claim</button>}{i.agent_name&&['assigned','active','on_hold'].includes(i.status)&&<button className="auth-button secondary" disabled={busy} onClick={()=>setInteractionStatus(i.id,'active')}>Open</button>}{i.agent_name&&['assigned','active','on_hold','wrap_up'].includes(i.status)&&<button className="auth-button secondary" disabled={busy} onClick={()=>setInteractionStatus(i.id,'completed')}>Complete</button>}</strong></div>)}</div>
    {notice&&<div className="auth-message" role="status">{notice}</div>}</section>;
}

export function VoiceBroadcastPanel({auth}:{auth:AuthState}) {
  const [campaigns,setCampaigns]=useState<any[]>([]); const [contacts,setContacts]=useState<any[]>([]); const [name,setName]=useState(''); const [message,setMessage]=useState(''); const [fromNumber,setFromNumber]=useState(''); const [notice,setNotice]=useState(''); const [busy,setBusy]=useState(false);
  async function api(path:string,options:RequestInit={}){return apiFetch(path,options);}
  async function load(){try{const [c,g]=await Promise.all([api('/api/v1/sms/contacts'),api('/api/v1/voice/broadcasts')]);setContacts(c.contacts.filter((x:any)=>x.consent_status==='opted_in'));setCampaigns(g.campaigns)}catch(e){setNotice(e instanceof Error?e.message:'Unable to load broadcast data.')}}
  useEffect(()=>{load()},[auth.activeOrganisationId]);
  async function create(e:FormEvent){e.preventDefault();setBusy(true);setNotice('');try{const selected=contacts.map(c=>c.id);if(!selected.length)throw new Error('Add at least one opted-in contact first.');const data=await api('/api/v1/voice/broadcasts',{method:'POST',body:JSON.stringify({name,messageText:message,fromNumber,contactIds:selected,voice:'default',languageCode:'en-GH',maxAttempts:2})});await api(`/api/v1/voice/broadcasts/${data.campaign.id}/tts`,{method:'POST'});setName('');setMessage('');setNotice('Campaign created and mock TTS asset attached. Queue it when ready.');await load()}catch(e){setNotice(e instanceof Error?e.message:'Could not create campaign.')}finally{setBusy(false)}}
  async function queue(id:string){setBusy(true);try{const data=await api(`/api/v1/voice/broadcasts/${id}/queue`,{method:'POST'});setNotice(data.message);await load()}catch(e){setNotice(e instanceof Error?e.message:'Could not queue campaign.')}finally{setBusy(false)}}
  return <section className="sms-panel glass"><div className="billing-head"><div><div className="eyebrow">M6 · VOICE BROADCASTING & TTS</div><h2>Speak once. <em>Reach many.</em></h2><p>Consent-aware voice campaigns, TTS asset orchestration and persisted call attempts. This release uses mock providers only.</p></div><Radio size={34}/></div><div className="sms-grid"><form className="payment-form" onSubmit={create}><div className="eyebrow">CREATE BROADCAST</div><label htmlFor="f-campaign-name-11">Campaign name</label><input id="f-campaign-name-11" value={name} onChange={e=>setName(e.target.value)} placeholder="Community announcement" required/><label htmlFor="f-message-12">Message</label><textarea id="f-message-12" value={message} onChange={e=>setMessage(e.target.value)} placeholder="Enter the spoken message…" rows={5} required/><label htmlFor="f-caller-number-13">Caller number</label><input id="f-caller-number-13" value={fromNumber} onChange={e=>setFromNumber(e.target.value)} placeholder="+233..." required/><button className="auth-button primary" disabled={busy}><PhoneCall size={15}/>{busy?'Working…':'Create + generate TTS'}</button><p className="auth-hint">Only contacts with active opt-in consent are eligible. No real calls are placed.</p></form><div className="payment-list"><div className="eyebrow">CAMPAIGN QUEUE</div>{campaigns.length===0?<p className="empty-copy">No voice broadcasts yet.</p>:campaigns.slice(0,8).map(c=><div className="payment-row" key={c.id}><AudioLines size={15}/><span><b>{c.name}</b><small>{c.total_targets} targets · {c.status}</small></span><strong><button className="auth-button secondary" disabled={busy||c.status==='queued'||c.status==='running'||c.status==='completed'||c.status==='cancelled'} onClick={()=>queue(c.id)}>Queue</button></strong></div>)}</div></div>{notice&&<div className="auth-message">{notice}</div>}</section>;
}

export function OmnichannelPanel({auth}:{auth:AuthState}) {
  const [customers,setCustomers]=useState<any[]>([]); const [threads,setThreads]=useState<any[]>([]); const [messages,setMessages]=useState<any[]>([]);
  const [customerName,setCustomerName]=useState(''); const [address,setAddress]=useState(''); const [channel,setChannel]=useState('whatsapp'); const [newMessage,setNewMessage]=useState(''); const [reply,setReply]=useState(''); const [selected,setSelected]=useState(''); const [notice,setNotice]=useState(''); const [busy,setBusy]=useState(false);
  async function api(path:string,options:RequestInit={}){return apiFetch(path,options);}
  async function load(){try{const [c,t,s]=await Promise.all([api('/api/v1/omnichannel/customers'),api('/api/v1/omnichannel/conversations'),api('/api/v1/omnichannel/summary')]);setCustomers(c.customers);setThreads(t.conversations);setSummary(s)}catch(e){setNotice(e instanceof Error?e.message:'Unable to load omnichannel records.')}}
  const [summary,setSummary]=useState<any>(null);
  useEffect(()=>{load()},[auth.activeOrganisationId]);
  async function addCustomer(e:FormEvent){e.preventDefault();setBusy(true);try{await api('/api/v1/omnichannel/customers',{method:'POST',body:JSON.stringify({displayName:customerName,channel,address})});setCustomerName('');setAddress('');setNotice('Customer profile created.');await load()}catch(e){setNotice(e instanceof Error?e.message:'Could not create customer.')}finally{setBusy(false)}}
  async function startThread(e:FormEvent){e.preventDefault();if(!selected)return;setBusy(true);try{await api('/api/v1/omnichannel/conversations',{method:'POST',body:JSON.stringify({customerId:selected,channel,direction:'inbound',subject:`${channel} enquiry`,body:newMessage})});setNewMessage('');setNotice('Conversation created in the unified inbox.');await load()}catch(e){setNotice(e instanceof Error?e.message:'Could not create conversation.')}finally{setBusy(false)}}
  async function openThread(id:string){setSelected(id);try{const d=await api(`/api/v1/omnichannel/conversations/${id}/messages`);setMessages(d.messages)}catch(e){setNotice(e instanceof Error?e.message:'Could not load conversation messages.')}}
  async function sendReply(e:FormEvent){e.preventDefault();if(!selected||!reply.trim())return;setBusy(true);try{const d=await api(`/api/v1/omnichannel/conversations/${selected}/messages`,{method:'POST',body:JSON.stringify({body:reply})});setMessages(v=>[...v,d.message]);setReply('');setNotice(d.notice);await load()}catch(e){setNotice(e instanceof Error?e.message:'Could not record reply.')}finally{setBusy(false)}}
  async function updateStatus(id:string,status:string){try{await api(`/api/v1/omnichannel/conversations/${id}`,{method:'PATCH',body:JSON.stringify({status})});await load()}catch(e){setNotice(e instanceof Error?e.message:'Could not update thread.')}}
  const active=threads.find(t=>t.id===selected);
  return <section className="sms-panel glass"><div className="billing-head"><div><div className="eyebrow">M8 · OMNICHANNEL CUSTOMER THREADS</div><h2>One customer. <em>One conversation history.</em></h2><p>Customer identity and conversation records across SMS, voice, WhatsApp, email and web chat. Replies are recorded in the platform; external delivery is not enabled in this milestone.</p></div><MessageSquareText size={34}/></div>
    <div className="sms-summary"><div><strong>{summary?.customers||0}</strong><span>Customers</span></div><div><strong>{summary?.conversations?.open||0}</strong><span>Open threads</span></div><div><strong>{summary?.conversations?.pending||0}</strong><span>Pending</span></div><div><strong>{summary?.conversations?.resolved||0}</strong><span>Resolved</span></div></div>
    <div className="sms-grid"><form className="payment-form" onSubmit={addCustomer}><div className="eyebrow">CUSTOMER IDENTITY</div><label htmlFor="f-customer-name-14">Customer name</label><input id="f-customer-name-14" value={customerName} onChange={e=>setCustomerName(e.target.value)} required minLength={2}/><label htmlFor="f-channel-15">Channel</label><select id="f-channel-15" value={channel} onChange={e=>setChannel(e.target.value)}><option value="whatsapp">WhatsApp</option><option value="sms">SMS</option><option value="voice">Voice</option><option value="email">Email</option><option value="webchat">Web chat</option></select><label htmlFor="f-channel-address-identifier-16">Channel address / identifier</label><input id="f-channel-address-identifier-16" value={address} onChange={e=>setAddress(e.target.value)} placeholder="Phone, email or channel ID" required/><button className="auth-button primary" disabled={busy}>Create customer</button></form>
    <form className="payment-form" onSubmit={startThread}><div className="eyebrow">START A CONVERSATION</div><label htmlFor="f-customer-17">Customer</label><select id="f-customer-17" value={selected} onChange={e=>setSelected(e.target.value)} required><option value="">Select customer</option>{customers.map(c=><option key={c.id} value={c.id}>{c.display_name}</option>)}</select><label htmlFor="f-channel-18">Channel</label><select id="f-channel-18" value={channel} onChange={e=>setChannel(e.target.value)}><option value="whatsapp">WhatsApp</option><option value="sms">SMS</option><option value="voice">Voice</option><option value="email">Email</option><option value="webchat">Web chat</option></select><label htmlFor="f-opening-message-summary-19">Opening message / summary</label><textarea id="f-opening-message-summary-19" rows={3} value={newMessage} onChange={e=>setNewMessage(e.target.value)} placeholder="Record the first message or call summary"/><button className="auth-button secondary" disabled={busy||!customers.length}>Create thread</button></form></div>
    <div className="sms-grid"><div className="payment-list"><div className="eyebrow">UNIFIED INBOX</div>{threads.length===0?<p className="empty-copy">No customer conversations recorded yet.</p>:threads.map(t=><button type="button" className="payment-row" key={t.id} onClick={()=>openThread(t.id)} style={{width:'100%',textAlign:'left',cursor:'pointer',background:selected===t.id?'rgba(255,255,255,.08)':'transparent',color:'inherit',border:0}}><MessageSquareText size={15}/><span><b>{t.customer_name}</b><small>{t.channel} · {t.last_message||t.subject||'No message yet'}</small></span><strong>{t.status}<small>Priority {t.priority}</small></strong></button>)}</div>
    <div className="payment-list"><div className="eyebrow">CONVERSATION HISTORY</div>{!active?<p className="empty-copy">Select a conversation to view its history.</p>:<><div className="payment-row"><span><b>{active.customer_name}</b><small>{active.channel} · {active.subject||'Customer conversation'}</small></span><strong>{active.status}<select aria-label="Conversation status" value={active.status} onChange={e=>updateStatus(active.id,e.target.value)}><option value="open">Open</option><option value="pending">Pending</option><option value="resolved">Resolved</option><option value="closed">Closed</option></select></strong></div>{messages.map(m=><div className="payment-row" key={m.id}><span><b>{m.direction==='outbound'?'Agent':'Customer'}</b><small>{m.body}</small></span><strong>{m.status}<small>{new Date(m.created_at).toLocaleString()}</small></strong></div>)}<form onSubmit={sendReply}><label htmlFor="f-record-a-reply-20">Record a reply</label><textarea id="f-record-a-reply-20" rows={2} value={reply} onChange={e=>setReply(e.target.value)} required/><button className="auth-button primary" disabled={busy}>Add reply to thread</button></form></>}</div></div>
    {notice&&<div className="auth-message" role="status">{notice}</div>}</section>;
}

export function IvrPanel({auth}:{auth:AuthState}) {
  const [flows,setFlows]=useState<any[]>([]); const [name,setName]=useState('Main customer service'); const [digits,setDigits]=useState('1'); const [selected,setSelected]=useState(''); const [result,setResult]=useState<any>(null); const [notice,setNotice]=useState(''); const [busy,setBusy]=useState(false);
  async function api(path:string,options:RequestInit={}){return apiFetch(path,options);}
  async function load(){try{const data=await api('/api/v1/ivr/flows');setFlows(data.flows);if(!selected&&data.flows.length)setSelected(data.flows[0].id);}catch(e){setNotice(e instanceof Error?e.message:'Unable to load IVR flows.');}}
  useEffect(()=>{load()},[auth.activeOrganisationId]);
  async function create(e:FormEvent){e.preventDefault();setBusy(true);setNotice('');const definition={startNodeId:'start',nodes:[{id:'start',type:'start',nextNodeId:'menu'},{id:'menu',type:'menu',prompt:'Welcome. Press 1 for customer service.',options:{'1':'end'},timeoutNextNodeId:'end'},{id:'end',type:'hangup',prompt:'Thank you.'}]};try{const data=await api('/api/v1/ivr/flows',{method:'POST',body:JSON.stringify({name,description:'Initial IVR menu flow',definition})});setNotice(data.notice);setName('');await load();setSelected(data.flow.id);}catch(e){setNotice(e instanceof Error?e.message:'Could not create flow.')}finally{setBusy(false)}}
  async function publish(){if(!selected)return;setBusy(true);try{const detail=await api(`/api/v1/ivr/flows/${selected}`);const def=detail.flow.draft_definition;const data=await api(`/api/v1/ivr/flows/${selected}/publish`,{method:'POST',body:JSON.stringify({definition:def})});setNotice(`Published version ${data.version.version}.`);await load();}catch(e){setNotice(e instanceof Error?e.message:'Could not publish flow.')}finally{setBusy(false)}}
  async function simulate(){if(!selected)return;setBusy(true);try{const data=await api(`/api/v1/ivr/flows/${selected}/simulate`,{method:'POST',body:JSON.stringify({digits})});setResult(data);setNotice(data.notice);}catch(e){setNotice(e instanceof Error?e.message:'Simulation failed.')}finally{setBusy(false)}}
  return <section className="sms-panel glass"><div className="billing-head"><div><div className="eyebrow">M9 · IVR & CALL FLOWS</div><h2>Design the <em>caller journey.</em></h2><p>Versioned IVR flow definitions with menus, DTMF routing, queue and transfer handoff nodes, voicemail and hang-up actions. Simulations do not place calls.</p></div><PhoneCall size={34}/></div>
    <div className="sms-grid"><form className="payment-form" onSubmit={create}><div className="eyebrow">NEW FLOW</div><label htmlFor="f-flow-name-21">Flow name</label><input id="f-flow-name-21" value={name} onChange={e=>setName(e.target.value)} required minLength={2}/><button className="auth-button primary" disabled={busy}>Create starter flow</button><p className="auth-hint">Creates a draft with a welcome menu and a sample DTMF option. Edit the flow definition through the API before production use.</p></form><div className="payment-list"><div className="eyebrow">FLOW LIBRARY</div>{flows.length===0?<p className="empty-copy">No IVR flows yet.</p>:<><label htmlFor="f-select-flow-22">Select flow</label><select id="f-select-flow-22" value={selected} onChange={e=>setSelected(e.target.value)}>{flows.map(f=><option key={f.id} value={f.id}>{f.name} · {f.status} · v{f.active_version}</option>)}</select><div className="hero-actions"><button className="auth-button secondary" onClick={publish} disabled={busy||!selected}>Publish version</button></div></>}</div></div>
    <div className="sms-grid"><form className="payment-form" onSubmit={e=>{e.preventDefault();simulate()}}><div className="eyebrow">FLOW SIMULATOR</div><label htmlFor="f-dtmf-digits-to-simulate-23">DTMF digits to simulate</label><input id="f-dtmf-digits-to-simulate-23" value={digits} onChange={e=>setDigits(e.target.value.replace(/[^0-9*#]/g,'').slice(0,32))} maxLength={32}/><button className="auth-button primary" disabled={busy||!selected}>Run simulation</button></form><div className="payment-list"><div className="eyebrow">EXECUTION TRACE</div>{!result?<p className="empty-copy">Publish a flow and run a simulation to inspect the execution trace.</p>:result.steps.map((step:any,i:number)=><div className="payment-row" key={`${step.nodeId}-${i}`}><span><b>{step.nodeType} · {step.nodeId}</b><small>{step.details?.prompt||step.outcome}</small></span><strong>{step.outcome}</strong></div>)}</div></div>
    {notice&&<div className="auth-message" role="status">{notice}</div>}
  </section>;
}


export function ResellerPanel({auth}:{auth:AuthState}) {
  const [profile,setProfile]=useState<any>(null); const [customers,setCustomers]=useState<any[]>([]); const [summary,setSummary]=useState<any>(null); const [rules,setRules]=useState<any[]>([]);
  const [legalName,setLegalName]=useState(''); const [contactEmail,setContactEmail]=useState(auth.user.email); const [organisationName,setOrganisationName]=useState(''); const [ownerUserId,setOwnerUserId]=useState('');
  const [serviceCode,setServiceCode]=useState('sms'); const [cost,setCost]=useState(''); const [price,setPrice]=useState(''); const [brandName,setBrandName]=useState(''); const [supportEmail,setSupportEmail]=useState(''); const [customDomain,setCustomDomain]=useState(''); const [notice,setNotice]=useState(''); const [busy,setBusy]=useState(false);
  async function api(path:string,options:RequestInit={}){return apiFetch(path,options);}
  async function load(){try{const [p,s]=await Promise.all([api('/api/v1/reseller/profile'),api('/api/v1/reseller/summary')]);setProfile(p.profile);setSummary(s);if(p.profile){setBrandName(p.profile.brand_name||'');setSupportEmail(p.profile.support_email||'');setCustomDomain(p.profile.custom_domain||'');}if(p.profile?.status==='active'){const [c,r]=await Promise.all([api('/api/v1/reseller/customers'),api('/api/v1/reseller/pricing')]);setCustomers(c.customers);setRules(r.rules);}}catch(e){setNotice(e instanceof Error?e.message:'Reseller information could not be loaded.');}}
  useEffect(()=>{load()},[auth.activeOrganisationId]);
  async function apply(e:FormEvent){e.preventDefault();setBusy(true);try{const d=await api('/api/v1/reseller/apply',{method:'POST',body:JSON.stringify({legalName,contactEmail})});setProfile(d.profile);setNotice(d.message);await load();}catch(e){setNotice(e instanceof Error?e.message:'Application failed.')}finally{setBusy(false)}}
  async function addCustomer(e:FormEvent){e.preventDefault();setBusy(true);try{const d=await api('/api/v1/reseller/customers',{method:'POST',body:JSON.stringify({organisationName,ownerUserId})});setNotice(d.message);setOrganisationName('');setOwnerUserId('');await load();}catch(e){setNotice(e instanceof Error?e.message:'Customer onboarding failed.')}finally{setBusy(false)}}
  async function addRule(e:FormEvent){e.preventDefault();setBusy(true);try{const d=await api('/api/v1/reseller/pricing',{method:'POST',body:JSON.stringify({serviceCode,currency:'GHS',upstreamCostMinor:Number(cost),customerPriceMinor:Number(price)})});setNotice('Pricing rule saved. Prices are stored in pesewas (minor units).');setRules([d.rule,...rules]);setCost('');setPrice('');}catch(e){setNotice(e instanceof Error?e.message:'Pricing rule could not be saved.')}finally{setBusy(false)}}
  async function saveBrand(e:FormEvent){e.preventDefault();setBusy(true);try{const d=await api('/api/v1/reseller/branding',{method:'PATCH',body:JSON.stringify({brandName,supportEmail,customDomain})});setProfile(d.profile);setNotice(d.message);}catch(e){setNotice(e instanceof Error?e.message:'Brand settings could not be saved.')}finally{setBusy(false)}}
  return <section className="sms-panel glass"><div className="billing-head"><div><div className="eyebrow">M10 · RESELLER & WHITE-LABEL</div><h2>Build your <em>communications business.</em></h2><p>Manage a downstream customer portfolio, define reseller price rules and configure your customer-facing brand. Each customer organisation retains its own isolated tenant data.</p></div><Users size={34}/></div>
    {!profile?<form className="payment-form" onSubmit={apply}><div className="eyebrow">RESELLER APPLICATION</div><label htmlFor="f-legal-business-name-24">Legal business name</label><input id="f-legal-business-name-24" value={legalName} onChange={e=>setLegalName(e.target.value)} required minLength={2}/><label htmlFor="f-business-contact-email-25">Business contact email</label><input id="f-business-contact-email-25" type="email" value={contactEmail} onChange={e=>setContactEmail(e.target.value)} required/><button className="auth-button primary" disabled={busy}>Submit reseller application</button><p className="auth-hint">Applications require Platform Owner review. Reseller tools remain locked until approval.</p></form>:<>
      <div className="sms-summary"><div><strong>{profile.status}</strong><span>Application status</span></div><div><strong>{summary?.customers?.total??0}</strong><span>Customer organisations</span></div><div><strong>{summary?.activePricingRules??0}</strong><span>Active price rules</span></div><div><strong>{profile.brand_name||'Default'}</strong><span>Portal brand</span></div></div>
      {profile.status!=='active'?<div className="auth-message">Your reseller application is {profile.status}. Customer onboarding and pricing controls unlock after approval by the platform owner.</div>:<>
      <div className="sms-grid"><form className="payment-form" onSubmit={addCustomer}><div className="eyebrow">ONBOARD CUSTOMER</div><label htmlFor="f-customer-organisation-26">Customer organisation</label><input id="f-customer-organisation-26" value={organisationName} onChange={e=>setOrganisationName(e.target.value)} required minLength={2}/><label htmlFor="f-existing-account-owner-user--27">Existing account owner user ID</label><input id="f-existing-account-owner-user--27" value={ownerUserId} onChange={e=>setOwnerUserId(e.target.value)} required/><button className="auth-button primary" disabled={busy}>Create customer organisation</button><p className="auth-hint">The owner must already have an active platform account. This action creates a separate tenant and links it to your reseller portfolio.</p></form>
      <form className="payment-form" onSubmit={addRule}><div className="eyebrow">CUSTOM PRICING</div><label htmlFor="f-service-28">Service</label><select id="f-service-28" value={serviceCode} onChange={e=>setServiceCode(e.target.value)}><option value="sms">SMS</option><option value="voice">Voice</option><option value="voice_broadcast">Voice broadcast</option><option value="otp">OTP</option></select><label htmlFor="f-upstream-cost-pesewas-29">Upstream cost (pesewas)</label><input id="f-upstream-cost-pesewas-29" type="number" min="0" step="1" value={cost} onChange={e=>setCost(e.target.value)} required/><label htmlFor="f-customer-price-pesewas-30">Customer price (pesewas)</label><input id="f-customer-price-pesewas-30" type="number" min="0" step="1" value={price} onChange={e=>setPrice(e.target.value)} required/><button className="auth-button secondary" disabled={busy}>Save price rule</button><p className="auth-hint">Customer price must be at least the upstream cost. Rules are configuration only until connected to billing rating.</p></form></div>
      <form className="payment-form" onSubmit={saveBrand}><div className="eyebrow">WHITE-LABEL BRAND SETTINGS</div><label htmlFor="f-brand-name-31">Brand name</label><input id="f-brand-name-31" value={brandName} onChange={e=>setBrandName(e.target.value)} maxLength={120}/><label htmlFor="f-support-email-32">Support email</label><input id="f-support-email-32" type="email" value={supportEmail} onChange={e=>setSupportEmail(e.target.value)}/><label htmlFor="f-custom-domain-33">Custom domain</label><input id="f-custom-domain-33" value={customDomain} onChange={e=>setCustomDomain(e.target.value)} placeholder="portal.example.com"/><button className="auth-button secondary" disabled={busy}>Save brand settings</button><p className="auth-hint">Domain verification, DNS, TLS certificates and hostname routing are not automated in this milestone.</p></form>
      <div className="payment-list"><div className="eyebrow">CUSTOMER PORTFOLIO</div>{customers.length===0?<p className="empty-copy">No customer organisations have been onboarded.</p>:customers.map(c=><div className="payment-row" key={c.id}><span><b>{c.display_name}</b><small>{c.slug}</small></span><strong>{c.status}</strong></div>)}</div>
      <div className="payment-list"><div className="eyebrow">PRICING RULES</div>{rules.length===0?<p className="empty-copy">No reseller pricing rules configured.</p>:rules.map(r=><div className="payment-row" key={r.id}><span><b>{r.service_code.toUpperCase()}</b><small>Upstream: {r.upstream_cost_minor} {r.currency} minor units</small></span><strong>{r.customer_price_minor} {r.currency} minor units</strong></div>)}</div>
      </>}
    </>}{notice&&<div className="auth-message" role="status">{notice}</div>}</section>;
}

type View='login'|'register'|'forgot'|'reset'|'mfa';
const toAuthState=(data:any):AuthState=>({user:{email:data.user.email,fullName:data.user.fullName,emailVerified:Boolean(data.user.emailVerified),mfaEnabled:Boolean(data.user.mfaEnabled),isPlatformOwner:Boolean(data.user.isPlatformOwner)},organisations:data.organisations||(data.organisation?[data.organisation]:[]),activeOrganisationId:data.activeOrganisationId||data.organisation?.id||null});
/** Reads and immediately removes single-use tokens from the address bar (keeps them out of history and referrers). */
function takeUrlToken(name:string):string|null{const url=new URL(window.location.href);const value=url.searchParams.get(name);if(value){url.searchParams.delete(name);window.history.replaceState(null,'',url.pathname+url.search+url.hash);}return value;}

export function SecurityPanel({auth,onChange}:{auth:AuthState;onChange:(patch:Partial<AuthState['user']>)=>void}) {
  const [status,setStatus]=useState<{enabled:boolean;recoveryCodesRemaining:number}|null>(null);
  const [step,setStep]=useState<'idle'|'password'|'scan'|'codes'|'disable'|'regen'>('idle');
  const [password,setPassword]=useState(''); const [code,setCode]=useState(''); const [useRecovery,setUseRecovery]=useState(false);
  const [setup,setSetup]=useState<{secret:string;otpauthUri:string;qr:string}|null>(null);
  const [codes,setCodes]=useState<string[]>([]);
  const [pw,setPw]=useState({current:'',next:'',confirm:''});
  const [message,setMessage]=useState(''); const [pwMessage,setPwMessage]=useState(''); const [busy,setBusy]=useState(false);
  const post=(path:string,body:unknown)=>apiFetch(path,{method:'POST',body:JSON.stringify(body)});
  async function load(){try{setStatus(await apiFetch('/api/v1/auth/mfa'))}catch(e){setMessage(e instanceof Error?e.message:'Could not load security settings.')}}
  useEffect(()=>{load()},[]);
  const reset=()=>{setStep('idle');setPassword('');setCode('');setUseRecovery(false);setSetup(null)};
  async function run(fn:()=>Promise<void>){setBusy(true);setMessage('');try{await fn()}catch(e){setMessage(e instanceof Error?e.message:'Request failed.')}finally{setBusy(false)}}
  const startSetup=(e:FormEvent)=>{e.preventDefault();run(async()=>{const d=await post('/api/v1/auth/mfa/setup',{password});const qr=await QRCode.toDataURL(d.otpauthUri,{margin:1,width:220});setSetup({...d,qr});setPassword('');setStep('scan')})};
  const enable=(e:FormEvent)=>{e.preventDefault();run(async()=>{const d=await post('/api/v1/auth/mfa/enable',{code:code.trim()});setCodes(d.recoveryCodes);setCode('');setSetup(null);setStep('codes');onChange({mfaEnabled:true});await load()})};
  const disable=(e:FormEvent)=>{e.preventDefault();run(async()=>{await post('/api/v1/auth/mfa/disable',useRecovery?{password,recoveryCode:code}:{password,code:code.trim()});reset();onChange({mfaEnabled:false});await load();setMessage('Two-step sign-in is off.')})};
  const regen=(e:FormEvent)=>{e.preventDefault();run(async()=>{const d=await post('/api/v1/auth/mfa/recovery-codes',{code:code.trim()});setCodes(d.recoveryCodes);setCode('');setStep('codes');await load()})};
  function downloadCodes(){const blob=new Blob([`Recovery codes for ${auth.user.email}\nEach code works once.\n\n${codes.join('\n')}\n`],{type:'text/plain'});const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='recovery-codes.txt';a.click();URL.revokeObjectURL(a.href);}
  async function changePassword(e:FormEvent){e.preventDefault();setPwMessage('');if(pw.next!==pw.confirm){setPwMessage('The new passwords do not match.');return;}setBusy(true);try{const d=await post('/api/v1/auth/password/change',{currentPassword:pw.current,newPassword:pw.next});setPw({current:'',next:'',confirm:''});setPwMessage(d.message)}catch(err){setPwMessage(err instanceof Error?err.message:'Could not change password.')}finally{setBusy(false)}}
  const codeInput=(id:string)=><><label htmlFor={id}>{useRecovery?'Recovery code':'6-digit code from your authenticator app'}</label><input id={id} value={code} onChange={e=>setCode(e.target.value)} inputMode={useRecovery?'text':'numeric'} autoComplete="one-time-code" pattern={useRecovery?undefined:'[0-9]{6}'} maxLength={useRecovery?14:6} required/></>;
  return <section className="billing-panel glass security-panel" aria-labelledby="security-heading">
    <div className="billing-head"><div><div className="eyebrow">ACCOUNT SECURITY</div><h2 id="security-heading">Protect your <em>sign-in.</em></h2><p>Two-step sign-in with an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password and others), single-use recovery codes and password changes.</p></div><ShieldCheck size={34}/></div>
    <div className="billing-lower">
      <div className="payment-form">
        <div className="eyebrow">TWO-STEP SIGN-IN</div>
        <p className="security-status"><span className={status?.enabled?'pill on':'pill'}>{status?.enabled?'On':'Off'}</span>{status?.enabled?` ${status.recoveryCodesRemaining} recovery codes left`:' Your account is protected by password only.'}</p>
        {step==='idle'&&(status?.enabled
          ?<div className="security-actions"><button className="auth-button secondary" onClick={()=>setStep('regen')}>New recovery codes</button><button className="auth-button secondary" onClick={()=>setStep('disable')}>Turn off</button></div>
          :<button className="auth-button primary" onClick={()=>setStep('password')}>Turn on two-step sign-in</button>)}
        {step==='password'&&<form onSubmit={startSetup}><label htmlFor="mfa-password">Confirm your password</label><input id="mfa-password" type="password" value={password} onChange={e=>setPassword(e.target.value)} autoComplete="current-password" required/><div className="security-actions"><button className="auth-button primary" disabled={busy}>Continue</button><button type="button" className="auth-button secondary" onClick={reset}>Cancel</button></div></form>}
        {step==='scan'&&setup&&<form onSubmit={enable}><p>1. Scan this QR code with your authenticator app.</p><img className="mfa-qr" src={setup.qr} alt="QR code for your authenticator app"/><p>Can't scan? Enter this key manually:</p><code className="mfa-secret" aria-label="Setup key">{setup.secret.match(/.{1,4}/g)?.join(' ')}</code><p>2. Enter the 6-digit code the app shows.</p>{codeInput('mfa-enable-code')}<div className="security-actions"><button className="auth-button primary" disabled={busy}>Turn on</button><button type="button" className="auth-button secondary" onClick={reset}>Cancel</button></div></form>}
        {step==='codes'&&<div><p><strong>Save these recovery codes now.</strong> Each works once if you lose your phone. They will not be shown again.</p><ol className="recovery-codes" aria-label="Recovery codes">{codes.map(c=><li key={c}><code>{c}</code></li>)}</ol><div className="security-actions"><button className="auth-button secondary" onClick={downloadCodes}>Download .txt</button><button className="auth-button primary" onClick={()=>{setCodes([]);reset()}}>I have saved them</button></div></div>}
        {step==='disable'&&<form onSubmit={disable}><label htmlFor="mfa-off-password">Password</label><input id="mfa-off-password" type="password" value={password} onChange={e=>setPassword(e.target.value)} autoComplete="current-password" required/>{codeInput('mfa-off-code')}<button type="button" className="link-button" onClick={()=>{setUseRecovery(!useRecovery);setCode('')}}>{useRecovery?'Use authenticator code instead':'Use a recovery code instead'}</button><div className="security-actions"><button className="auth-button primary" disabled={busy}>Turn off</button><button type="button" className="auth-button secondary" onClick={reset}>Cancel</button></div></form>}
        {step==='regen'&&<form onSubmit={regen}>{codeInput('mfa-regen-code')}<p className="auth-hint">Your current recovery codes stop working immediately.</p><div className="security-actions"><button className="auth-button primary" disabled={busy}>Create new codes</button><button type="button" className="auth-button secondary" onClick={reset}>Cancel</button></div></form>}
        {message&&<div className="auth-message" role="status">{message}</div>}
      </div>
      <form className="payment-form" onSubmit={changePassword}>
        <div className="eyebrow">CHANGE PASSWORD</div>
        <label htmlFor="pw-current">Current password</label><input id="pw-current" type="password" value={pw.current} onChange={e=>setPw({...pw,current:e.target.value})} autoComplete="current-password" required/>
        <label htmlFor="pw-new">New password</label><input id="pw-new" type="password" value={pw.next} onChange={e=>setPw({...pw,next:e.target.value})} autoComplete="new-password" minLength={12} maxLength={128} required/>
        <label htmlFor="pw-confirm">Confirm new password</label><input id="pw-confirm" type="password" value={pw.confirm} onChange={e=>setPw({...pw,confirm:e.target.value})} autoComplete="new-password" minLength={12} maxLength={128} required/>
        <button className="auth-button primary" disabled={busy}>Change password</button>
        <p className="auth-hint">Other signed-in devices are signed out. You'll get an email confirming the change.</p>
        {pwMessage&&<div className="auth-message" role="status">{pwMessage}</div>}
      </form>
    </div>
  </section>;
}

/** Platform Owner: which real services are connected (email, SMS, payments, production mode, monitoring, backups). */
export function GoLiveChecklist() {
  const [data,setData]=useState<any>(null); const [error,setError]=useState('');
  useEffect(()=>{apiFetch('/api/v1/admin/readiness').then(setData).catch(e=>setError(e instanceof Error?e.message:'Could not load the checklist.'))},[]);
  const done=data?data.items.filter((i:any)=>i.ok).length:0;
  return <section className="billing-panel glass golive-panel" aria-labelledby="golive-heading">
    <div className="billing-head"><div><div className="eyebrow">PLATFORM OWNER · TECHNICAL GO-LIVE</div><h2 id="golive-heading">Real services <em>connected?</em></h2><p>What Textora is actually using right now. Settings are entered in the hosting dashboard; this list only shows whether they are present, never their values.</p></div><ShieldCheck size={34}/></div>
    {error&&<p className="form-message" role="alert">{error}</p>}
    {!data?(!error&&<p className="empty-copy">Loading…</p>):<>
      <p className="golive-summary"><strong>{done} of {data.items.length}</strong> ready · running in <b>{data.environment}</b> mode{data.ready?' · ready for production':''}</p>
      <ul className="golive-items">{data.items.map((i:any)=><li key={i.key} className={i.ok?'ok':'todo'}>
        <span className={i.ok?'pill on':'pill'}>{i.ok?'Ready':'To do'}</span>
        <div><b>{i.label}</b> <span className="golive-area">{i.area}</span><p>{i.detail}</p>{!i.ok&&i.action&&<p className="golive-action">{i.action}</p>}</div>
      </li>)}</ul>
    </>}
  </section>;
}

const COMPLIANCE_STATUS:Record<string,string>={not_started:'Not started',in_preparation:'In preparation',submitted:'Submitted',under_review:'Under review',approved:'Approved',rejected:'Rejected',not_applicable:'Not applicable'};
export function CompliancePanel() {
  const [data,setData]=useState<any>(null); const [selected,setSelected]=useState<string>(''); const [detail,setDetail]=useState<any>(null);
  const [form,setForm]=useState<any>({}); const [ev,setEv]=useState({title:'',documentReference:'',documentSha256:''}); const [act,setAct]=useState({description:'',owner:'',dueDate:''});
  const [message,setMessage]=useState(''); const [busy,setBusy]=useState(false);
  const send=(method:string,path:string,body:unknown)=>apiFetch(path,{method,body:JSON.stringify(body)});
  async function load(){try{setData(await apiFetch('/api/v1/admin/compliance'))}catch(e){setMessage(e instanceof Error?e.message:'Could not load the register.')}}
  async function open(id:string,keepMessage=false){setSelected(id);if(!keepMessage)setMessage('');try{const d=await apiFetch(`/api/v1/admin/compliance/${id}`);setDetail(d);const r=d.requirement;setForm({status:r.status,referenceNumber:r.reference_number||'',submittedAt:r.submitted_at?.slice(0,10)||'',approvedAt:r.approved_at?.slice(0,10)||'',expiresAt:r.expires_at?.slice(0,10)||'',responsibleOfficer:r.responsible_officer||'',notes:r.notes||''})}catch(e){setMessage(e instanceof Error?e.message:'Could not open requirement.')}}
  useEffect(()=>{load()},[]);
  async function run(fn:()=>Promise<void>,ok:string){setBusy(true);setMessage('');try{await fn();await load();if(selected)await open(selected,true);setMessage(ok)}catch(e){setMessage(e instanceof Error?e.message:'Request failed.')}finally{setBusy(false)}}
  const save=(e:FormEvent)=>{e.preventDefault();run(async()=>{await send('PATCH',`/api/v1/admin/compliance/${selected}`,form)},'Requirement updated.')};
  const addEvidence=(e:FormEvent)=>{e.preventDefault();run(async()=>{await send('POST',`/api/v1/admin/compliance/${selected}/evidence`,ev);setEv({title:'',documentReference:'',documentSha256:''})},'Evidence recorded.')};
  const addAction=(e:FormEvent)=>{e.preventDefault();run(async()=>{await send('POST',`/api/v1/admin/compliance/${selected}/actions`,act);setAct({description:'',owner:'',dueDate:''})},'Action added.')};
  const toggle=(a:any)=>run(async()=>{await send('PATCH',`/api/v1/admin/compliance/actions/${a.id}`,{status:a.status==='done'?'open':'done'})},'Action updated.');
  const s=data?.summary;
  const pill=(r:any)=>r.expired?<span className="pill">Expired</span>:<span className={r.status==='approved'?'pill on':r.status==='not_started'||r.status==='rejected'?'pill':'pill progress'}>{COMPLIANCE_STATUS[r.status]}</span>;
  return <section className="billing-panel glass compliance-panel" aria-labelledby="compliance-heading">
    <div className="billing-head"><div><div className="eyebrow">PLATFORM OWNER · REGULATORY READINESS</div><h2 id="compliance-heading">Launch only when <em>it's lawful.</em></h2><p>Licences, registrations and agreements needed before commercial operation in Ghana. Nothing is marked approved without a reference number, an approval date and recorded evidence. A working prototype is not regulatory approval.</p></div><ShieldCheck size={34}/></div>
    {s&&<div className="billing-grid compliance-tiles">
      <article className="balance-card"><span>Launch blockers</span><strong>{s.launchBlockers}</strong><small>{data.readyForCommercialLaunch?'Ready for commercial launch':'Not ready for commercial launch'}</small></article>
      <article className="balance-card"><span>Approved</span><strong>{s.approved} / {s.total}</strong><small>{s.inProgress} in progress · {s.notStarted} not started</small></article>
      <article className="balance-card"><span>Attention</span><strong>{s.expiringSoon+s.expired+s.overdueActions}</strong><small>{s.expiringSoon} expiring in 60 days · {s.expired} expired · {s.overdueActions} overdue actions</small></article>
    </div>}
    <div className="compliance-layout">
      <div className="payment-form compliance-list"><div className="eyebrow">REQUIREMENTS</div>
        {!data?<p className="empty-copy">Loading…</p>:<ul className="compliance-items">{data.requirements.map((r:any)=><li key={r.id}><button type="button" className={selected===r.id?'compliance-item selected':'compliance-item'} onClick={()=>open(r.id)} aria-current={selected===r.id?'true':undefined}><span className="compliance-title">{r.title}</span><span className="compliance-meta">{pill(r)}<span>{r.authority}</span>{r.expires_at&&<span>expires {r.expires_at.slice(0,10)}</span>}{r.open_actions>0&&<span>{r.open_actions} open action{r.open_actions>1?'s':''}</span>}{r.overdue_actions>0&&<span className="overdue">{r.overdue_actions} overdue</span>}</span></button></li>)}</ul>}
      </div>
      <div className="payment-form compliance-detail">
        {!detail?<p className="empty-copy">Select a requirement to record progress, evidence and next actions.</p>:<>
          <div className="eyebrow">{detail.requirement.code}</div><h3 className="compliance-h3">{detail.requirement.title}</h3><p>{detail.requirement.description}</p>
          <form onSubmit={save} className="compliance-form">
            <label htmlFor="cr-status">Status</label><select id="cr-status" value={form.status} onChange={e=>setForm({...form,status:e.target.value})}>{Object.entries(COMPLIANCE_STATUS).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select>
            <label htmlFor="cr-ref">Reference / licence number</label><input id="cr-ref" value={form.referenceNumber} onChange={e=>setForm({...form,referenceNumber:e.target.value})} maxLength={120}/>
            <div className="compliance-dates">
              <div><label htmlFor="cr-submitted">Submitted</label><input id="cr-submitted" type="date" value={form.submittedAt} onChange={e=>setForm({...form,submittedAt:e.target.value})}/></div>
              <div><label htmlFor="cr-approved">Approved</label><input id="cr-approved" type="date" value={form.approvedAt} onChange={e=>setForm({...form,approvedAt:e.target.value})}/></div>
              <div><label htmlFor="cr-expires">Expires</label><input id="cr-expires" type="date" value={form.expiresAt} onChange={e=>setForm({...form,expiresAt:e.target.value})}/></div>
            </div>
            <label htmlFor="cr-officer">Responsible officer</label><input id="cr-officer" value={form.responsibleOfficer} onChange={e=>setForm({...form,responsibleOfficer:e.target.value})} maxLength={120}/>
            <label htmlFor="cr-notes">Notes</label><textarea id="cr-notes" value={form.notes} onChange={e=>setForm({...form,notes:e.target.value})} maxLength={2000}/>
            <button className="auth-button primary" disabled={busy}>Save requirement</button>
          </form>
          <div className="eyebrow compliance-sub">EVIDENCE ({detail.evidence.length})</div>
          {detail.evidence.length>0&&<ul className="compliance-sublist">{detail.evidence.map((e:any)=><li key={e.id}><strong>{e.title}</strong> · {e.document_reference}{e.document_sha256&&<code> sha256 {e.document_sha256.slice(0,12)}…</code>}</li>)}</ul>}
          <form onSubmit={addEvidence} className="compliance-form">
            <label htmlFor="ev-title">Document title</label><input id="ev-title" value={ev.title} onChange={e=>setEv({...ev,title:e.target.value})} required minLength={3} maxLength={200}/>
            <label htmlFor="ev-ref">Where it is kept</label><input id="ev-ref" value={ev.documentReference} onChange={e=>setEv({...ev,documentReference:e.target.value})} placeholder="e.g. Compliance drive / NCA / licence-2026.pdf" required minLength={3} maxLength={500}/>
            <label htmlFor="ev-sha">SHA-256 of the file (optional)</label><input id="ev-sha" value={ev.documentSha256} onChange={e=>setEv({...ev,documentSha256:e.target.value})} maxLength={64}/>
            <button className="auth-button secondary" disabled={busy}>Record evidence</button>
          </form>
          <div className="eyebrow compliance-sub">ACTIONS</div>
          {detail.actions.length>0&&<ul className="compliance-sublist">{detail.actions.map((a:any)=><li key={a.id}><label className="compliance-check"><input type="checkbox" checked={a.status==='done'} onChange={()=>toggle(a)} disabled={busy}/><span className={a.status==='done'?'done':''}>{a.description}</span></label>{a.owner&&<span> · {a.owner}</span>}{a.due_date&&<span> · due {a.due_date.slice(0,10)}</span>}</li>)}</ul>}
          <form onSubmit={addAction} className="compliance-form">
            <label htmlFor="act-desc">Next action</label><input id="act-desc" value={act.description} onChange={e=>setAct({...act,description:e.target.value})} required minLength={3} maxLength={500}/>
            <div className="compliance-dates">
              <div><label htmlFor="act-owner">Owner</label><input id="act-owner" value={act.owner} onChange={e=>setAct({...act,owner:e.target.value})} maxLength={120}/></div>
              <div><label htmlFor="act-due">Due</label><input id="act-due" type="date" value={act.dueDate} onChange={e=>setAct({...act,dueDate:e.target.value})}/></div>
            </div>
            <button className="auth-button secondary" disabled={busy}>Add action</button>
          </form>
          {detail.history.length>0&&<details className="compliance-history"><summary>History ({detail.history.length})</summary><ul>{detail.history.map((h:any,i:number)=><li key={i}>{new Date(h.occurred_at).toLocaleString()} · {h.action.replace('compliance.','').replace(/[._]/g,' ')}</li>)}</ul></details>}
        </>}
        {message&&<div className="auth-message" role="status">{message}</div>}
      </div>
    </div>
  </section>;
}

type Membership={id:string;display_name:string;role:string};
function AuthPanel({auth,setAuth,setMemberships,memberships,config}:{auth:AuthState|null;setAuth:(a:AuthState|null)=>void;memberships:Membership[];setMemberships:(m:Membership[])=>void;config:AuthConfig}) {
  const [view,setView]=useState<View>('login');
  const [email,setEmail]=useState(''); const [password,setPassword]=useState(''); const [confirm,setConfirm]=useState('');
  const [fullName,setFullName]=useState(''); const [organisationName,setOrganisationName]=useState('');
  const [message,setMessage]=useState(''); const [busy,setBusy]=useState(false);
  const [challenge,setChallenge]=useState(''); const [mfaCode,setMfaCode]=useState(''); const [useRecovery,setUseRecovery]=useState(false);
  const [resetToken,setResetToken]=useState('');
  async function call(path:string,body?:unknown){return apiFetch(path,{method:body?'POST':'GET',...(body?{body:JSON.stringify(body)}:{})});}
  async function refreshMe(){const data=await apiFetch('/api/v1/auth/me');setAuth(toAuthState(data));setMemberships(data.organisations);return data;}
  useEffect(()=>{
    const verify=takeUrlToken('verify_email'); const reset=takeUrlToken('reset_password');
    (async()=>{
      if(verify){try{await call('/api/v1/auth/email/verify',{token:verify});setMessage('Email address verified. Thank you.');setFlash('Email address verified. Thank you.')}catch(e){setMessage(e instanceof Error?e.message:'Verification failed.')}}
      if(reset){setResetToken(reset);setView('reset');setMessage('Choose a new password.')}
      try{await refreshMe()}catch{}
    })();
  },[]);
  function signedIn(data:any,note:string){setAuth(toAuthState(data));setMemberships(data.organisations||[data.organisation]);setMessage(note);setPassword('');setChallenge('');setMfaCode('');call('/api/v1/organisations').then(d=>setMemberships(d.organisations)).catch(()=>{});}
  async function submit(e:FormEvent){e.preventDefault();setBusy(true);setMessage('');try{
    if(view==='register'){const data=await call('/api/v1/auth/register',{email,password,fullName,organisationName});signedIn(data,!config.emailVerificationRequired?'Account created.':data.verificationEmailSent===false?'Account created, but the verification email could not be sent. Use "Resend" below.':'Account created. Check your inbox to verify your email address.');}
    else{const data=await call('/api/v1/auth/login',{email,password});if(data.mfaRequired){setChallenge(data.challengeToken);setView('mfa');setPassword('');setMessage('');}else signedIn(data,'Signed in successfully.');}
  }catch(err){setMessage(err instanceof Error?err.message:'Authentication failed.')}finally{setBusy(false)}}
  async function submitMfa(e:FormEvent){e.preventDefault();setBusy(true);setMessage('');try{const data=await call('/api/v1/auth/mfa/verify',useRecovery?{challengeToken:challenge,recoveryCode:mfaCode}:{challengeToken:challenge,code:mfaCode.trim()});setView('login');signedIn(data,'Signed in successfully.')}catch(err){const msg=err instanceof Error?err.message:'Verification failed.';setMessage(msg);if(/expired|too many|already used/i.test(msg)){setView('login');setChallenge('')}}finally{setBusy(false)}}
  async function submitForgot(e:FormEvent){e.preventDefault();setBusy(true);setMessage('');try{const d=await call('/api/v1/auth/password/forgot',{email});setMessage(d.message)}catch(err){setMessage(err instanceof Error?err.message:'Request failed.')}finally{setBusy(false)}}
  async function submitReset(e:FormEvent){e.preventDefault();if(password!==confirm){setMessage('The passwords do not match.');return;}setBusy(true);setMessage('');try{const d=await call('/api/v1/auth/password/reset',{token:resetToken,password});setResetToken('');setPassword('');setConfirm('');setView('login');setMessage(d.message)}catch(err){setMessage(err instanceof Error?err.message:'Reset failed.')}finally{setBusy(false)}}
  async function resend(){setBusy(true);try{const d=await call('/api/v1/auth/email/resend',{});setMessage(d.message)}catch(err){setMessage(err instanceof Error?err.message:'Could not resend.')}finally{setBusy(false)}}
  async function switchOrg(id:string){if(!auth)return;setBusy(true);try{await call(`/api/v1/organisations/${id}/switch`,{});setAuth({...auth,activeOrganisationId:id});setMessage('Organisation switched.')}catch(err){setMessage(err instanceof Error?err.message:'Switch failed.')}finally{setBusy(false)}}
  async function logout(){if(auth){try{await apiFetch('/api/v1/auth/logout',{method:'POST'})}catch{}}resetCsrf();setAuth(null);setMemberships([]);setView('login');setMessage('You have signed out.')}
  const go=(v:View)=>{setView(v);setMessage('');setPassword('');setConfirm('')};
  const status=message&&<div className="auth-message" role="status">{message}</div>;
  const signedInCard=auth&&<><div className="auth-top"><div><div className="eyebrow">AUTHENTICATED SESSION</div><h3>Welcome, {auth.user.fullName}</h3><p>{auth.user.email}</p></div><button className="auth-button secondary" onClick={logout}>Sign out</button></div>
    {!auth.user.emailVerified&&<div className="verify-banner" role="alert"><strong>Verify your email address.</strong> We sent a link to {auth.user.email}. Your workspace unlocks once it's verified.<div className="security-actions"><button className="auth-button secondary" onClick={resend} disabled={busy}>Resend email</button><button className="auth-button secondary" onClick={()=>refreshMe().then(d=>setMessage(d.user.emailVerified?'Email verified.':'Not verified yet.')).catch(()=>{})} disabled={busy}>I've verified</button></div></div>}
    <label htmlFor="auth-active-org">Active organisation</label><select id="auth-active-org" value={auth.activeOrganisationId||''} onChange={e=>switchOrg(e.target.value)} disabled={busy||!auth.user.emailVerified}><option value="" disabled>Select organisation</option>{memberships.map(o=><option key={o.id} value={o.id}>{o.display_name}{o.role?` · ${o.role.replace(/_/g,' ')}`:''}</option>)}</select>
    <div className="auth-message" role="status">{message||'Your session is active.'}</div></>;
  const tabs=<div className="auth-tabs"><button className={view==='login'?'selected':''} onClick={()=>go('login')}>Sign in</button><button className={view==='register'?'selected':''} onClick={()=>go('register')}>Create account</button></div>;
  let card;
  if(auth) card=signedInCard;
  else if(view==='mfa') card=<form onSubmit={submitMfa}><div className="eyebrow">TWO-STEP SIGN-IN</div><p>{useRecovery?'Enter one of your recovery codes.':'Enter the 6-digit code from your authenticator app.'}</p><label htmlFor="mfa-code">{useRecovery?'Recovery code':'Authentication code'}</label><input id="mfa-code" value={mfaCode} onChange={e=>setMfaCode(e.target.value)} inputMode={useRecovery?'text':'numeric'} autoComplete="one-time-code" pattern={useRecovery?undefined:'[0-9]{6}'} maxLength={useRecovery?14:6} autoFocus required/><button className="auth-button primary" disabled={busy}>{busy?'Checking…':'Verify and sign in'}</button><button type="button" className="link-button" onClick={()=>{setUseRecovery(!useRecovery);setMfaCode('')}}>{useRecovery?'Use authenticator code instead':'Lost your phone? Use a recovery code'}</button><button type="button" className="link-button" onClick={()=>{go('login');setChallenge('')}}>Cancel</button>{status}</form>;
  else if(view==='forgot') card=<form onSubmit={submitForgot}><div className="eyebrow">RESET PASSWORD</div><p>Enter your account email. If an account exists, we'll send a reset link valid for 30 minutes.</p><label htmlFor="forgot-email">Email address</label><input id="forgot-email" type="email" value={email} onChange={e=>setEmail(e.target.value)} autoComplete="email" required/><button className="auth-button primary" disabled={busy}>Send reset link</button><button type="button" className="link-button" onClick={()=>go('login')}>Back to sign in</button>{status}</form>;
  else if(view==='reset') card=<form onSubmit={submitReset}><div className="eyebrow">CHOOSE A NEW PASSWORD</div><label htmlFor="reset-password">New password</label><input id="reset-password" type="password" value={password} onChange={e=>setPassword(e.target.value)} autoComplete="new-password" minLength={12} maxLength={128} required/><label htmlFor="reset-confirm">Confirm new password</label><input id="reset-confirm" type="password" value={confirm} onChange={e=>setConfirm(e.target.value)} autoComplete="new-password" minLength={12} maxLength={128} required/><button className="auth-button primary" disabled={busy||!resetToken}>Set new password</button><p className="auth-hint">All signed-in devices will be signed out.</p>{status}</form>;
  else card=<>{tabs}<form onSubmit={submit}>{view==='register'&&<><label htmlFor="auth-full-name">Full name</label><input id="auth-full-name" value={fullName} onChange={e=>setFullName(e.target.value)} autoComplete="name" required minLength={2}/><label htmlFor="auth-organisation">Organisation name</label><input id="auth-organisation" value={organisationName} onChange={e=>setOrganisationName(e.target.value)} required minLength={2}/></>}<label htmlFor="auth-email">Email address</label><input id="auth-email" type="email" value={email} onChange={e=>setEmail(e.target.value)} autoComplete="email" required/><label htmlFor="auth-password">Password</label><input id="auth-password" type="password" value={password} onChange={e=>setPassword(e.target.value)} autoComplete={view==='login'?'current-password':'new-password'} minLength={12} maxLength={128} required/><button className="auth-button primary" disabled={busy}>{busy?'Please wait…':view==='login'?'Sign in securely':'Create organisation account'}</button>{view==='login'&&<button type="button" className="link-button" onClick={()=>go('forgot')}>Forgot password?</button>}{status}</form><p className="auth-hint">Passwords require 12 to 128 characters.{config.emailVerificationRequired?' New accounts verify their email address before using the workspace.':''}</p></>;
  return <>
    <section id="account" className="auth-section reveal"><div className="auth-intro"><div className="eyebrow">SECURE CUSTOMER ACCESS</div><h2>One identity.<br/><em>Every organisation.</em></h2><p>Register your organisation or sign in to manage your Textora workspace.</p></div><div className="auth-card glass">{card}</div></section>
  </>;
}

/** Sections glide in as they scroll into view. Without JavaScript, or with "reduce motion", everything is simply shown. */
function useReveal(active:boolean){
  useEffect(()=>{
    if(!active) return;
    const reduce=window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const els=Array.from(document.querySelectorAll<HTMLElement>('.reveal'));
    if(reduce||!('IntersectionObserver' in window)){els.forEach(e=>e.classList.add('in'));return;}
    document.documentElement.classList.add('js-motion');
    const io=new IntersectionObserver(entries=>entries.forEach(e=>{if(e.isIntersecting){e.target.classList.add('in');io.unobserve(e.target);}}),{threshold:.12,rootMargin:'0px 0px -40px 0px'});
    els.forEach(e=>io.observe(e));
    return ()=>io.disconnect();
  },[active]);
}

function App() {
  const [apiStatus, setApiStatus] = useState('Checking API');
  const [auth,setAuth]=useState<AuthState|null>(null); const [memberships,setMemberships]=useState<Membership[]>([]);
  const [config,setConfig]=useState<AuthConfig>({emailVerificationRequired:true,emailConnected:false,environment:''});
  const [checked,setChecked]=useState(false);
  useEffect(() => {
    fetch(`${API}/health`).then(r => r.ok ? r.json() : Promise.reject())
      .then(data => setApiStatus(data.status === 'ok' ? 'API online' : 'API unavailable'))
      .catch(() => setApiStatus('API not connected'));
    fetch(`${API}/api/v1/auth/config`).then(r=>r.ok?r.json():null).then(c=>{if(c)setConfig(c)}).catch(()=>{});
    // Skip the session check when arriving from an email link: the auth panel handles those first.
    const fromEmail=/[?&](verify_email|reset_password)=/.test(window.location.search);
    (fromEmail?Promise.resolve():apiFetch('/api/v1/auth/me').then(d=>{setAuth(toAuthState(d));setMemberships(d.organisations||[]);}).catch(()=>{})).finally(()=>setChecked(true));
  }, []);
  async function logout(){try{await apiFetch('/api/v1/auth/logout',{method:'POST'})}catch{} resetCsrf(); setAuth(null); setMemberships([]); window.history.replaceState(null,'',window.location.pathname); }
  const ready=Boolean(auth&&(auth.user.emailVerified||!config.emailVerificationRequired)&&auth.activeOrganisationId);
  useReveal(checked&&!ready);
  if(!checked) return <main className="shell app-loading" aria-busy="true"><p>Loading…</p></main>;
  if(ready&&auth) return <Workspace auth={auth} setAuth={setAuth} memberships={memberships} config={config} onLogout={logout}/>;
  return <main className="shell">
    <nav className="nav glass">
      <a className="brand" href="#"><span className="brand-mark"><Zap size={19}/></span><span>TEXT<span className="brand-light">ORA</span><small>COMMUNICATIONS PLATFORM</small></span></a>
      <div className="nav-links"><a href="#platform">Platform</a><a href="#architecture">Architecture</a><a href="#status">Build status</a></div>
      <div className="nav-right"><span className="environment"><i/> DEVELOPMENT PREVIEW</span><a className="button primary nav-signin" href="#account">Sign in</a></div>
    </nav>
    <section className="hero">
      <div className="hero-copy">
        <div className="eyebrow"><span/> GHANA-FIRST · AFRICA-READY</div>
        <h1>Every conversation.<br/><em>One platform.</em></h1>
        <p className="lead">Textora is a unified communications platform for messaging, voice, cloud telephony and customer engagement — built to scale across Ghana and Africa.</p>
        <div className="hero-actions"><a className="button primary" href="#account">Sign in or create account <ArrowUpRight size={17}/></a><a className="button secondary" href="#platform">Explore platform</a></div>
        <div className="hero-foot"><span><ShieldCheck size={15}/> Security-led foundation</span><span><Activity size={15}/> Modular architecture</span></div>
      </div>
      <div className="orbital" aria-hidden="true">
        <div className="orbit orbit-one"/><div className="orbit orbit-two"/><div className="core"><Zap size={38}/><b>TEXTORA</b><small>ONE PLATFORM</small></div>
        <div className="node node-sms"><MessageSquareText/><span>SMS</span></div><div className="node node-voice"><AudioLines/><span>VOICE</span></div><div className="node node-api"><Code2/><span>API</span></div><div className="node node-wallet"><Wallet/><span>WALLET</span></div>
      </div>
    </section>
    <section className="metrics reveal">
      <div><strong>01</strong><span>Shared customer identity</span></div><div><strong>01</strong><span>Unified billing foundation</span></div><div><strong>04</strong><span>Core service domains</span></div><div><strong>GH</strong><span>Initial market focus</span></div>
    </section>
    <section id="platform" className="section">
      <div className="section-heading reveal"><div><div className="eyebrow">THE PLATFORM</div><h2>Communications, <em>connected.</em></h2></div><p>Independent service modules share one customer experience, API ecosystem and billing foundation.</p></div>
      <div className="service-grid">{services.map(({icon: Icon,title,detail,status},i) => <article className="service glass reveal tilt" style={{"--i":i} as any} key={title}><div className="service-icon"><Icon size={22}/></div><div className="service-status">{status}</div><h3>{title}</h3><p>{detail}</p><span className="service-link">In development <ArrowUpRight size={14}/></span></article>)}</div>
    </section>
    <section id="architecture" className="architecture glass reveal">
      <div><div className="eyebrow">SHARED PLATFORM SERVICES</div><h2>One core.<br/><em>Many channels.</em></h2><p>Identity, tenant boundaries, wallet, billing, API gateway, audit and analytics are designed as shared platform capabilities.</p></div>
      <div className="stack">
        <div className="stack-row channels">{['SMS','VOICE','IVR','CONTACT CENTRE','OMNICHANNEL'].map((c,i)=><span key={c} style={{"--i":i} as any}>{c}</span>)}</div>
        <div className="stack-arrow" aria-hidden="true"><i/></div><div className="stack-row gateway"><Blocks size={17}/> API GATEWAY & WORKFLOW ORCHESTRATION</div>
        <div className="stack-arrow" aria-hidden="true"><i/></div><div className="stack-row shared">{['IDENTITY & TENANTS','WALLET & BILLING','ANALYTICS & AUDIT'].map((c,i)=><span key={c} style={{"--i":i} as any}>{c}</span>)}</div>
        <div className="stack-arrow" aria-hidden="true"><i/></div><div className="stack-row infra">POSTGRESQL <b>·</b> REDIS <b>·</b> PROVIDER ADAPTERS</div>
      </div>
    </section>
    <section id="status" className="status-panel reveal">
      <div><div className="eyebrow">DEVELOPMENT ENVIRONMENT</div><h2>Foundation status</h2><p>v1.8.3: a new look (ice white, deep teal, soft peach) with motion and depth; virtual numbers with call forwarding and opening hours, plus two-way SMS, USSD apps and mobile-money payment collection (test mode), on top of bulk SMS, voice, contact centre and billing.</p></div>
      <div className="status-list"><div><span className="status-dot good"/><span>Portal shell</span><b>Available</b></div><div><span className="status-dot good"/><span>API service</span><b>{apiStatus}</b></div><div><span className="status-dot pending"/><span>Database schema</span><b>Migration included</b></div><div><span className="status-dot pending"/><span>SMS / voice carrier links</span><b>Not connected</b></div></div>
    </section>
    <AuthPanel auth={auth} setAuth={setAuth} memberships={memberships} setMemberships={setMemberships} config={config}/>
    <footer><div className="brand small-brand"><span className="brand-mark"><Zap size={16}/></span><span>TEXT<span className="brand-light">ORA</span><small>COMMUNICATIONS PLATFORM</small></span></div><span>Stage 12 · M11 · v1.8.3</span></footer>
  </main>;
}
export default App;
