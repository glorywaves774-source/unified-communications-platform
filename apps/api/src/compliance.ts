import type express from 'express';
import type { Pool } from 'pg';
import { readinessReport } from './readiness.js';
import { adapters } from './messaging.js';
import { collectAdapters } from './engagement.js';

/**
 * Regulatory and commercial readiness register (master spec §14). Platform Owner only.
 * Every change is written to the append-only audit log. Approval requires a
 * reference number, an approval date and at least one evidence record (also
 * enforced by database constraints and a trigger in migration 017).
 */
type Handler = (req: express.Request, res: express.Response) => Promise<any>;
const STATUSES = ['not_started', 'in_preparation', 'submitted', 'under_review', 'approved', 'rejected', 'not_applicable'];
const isDate = (v: unknown) => v === null || (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)));
const str = (v: unknown, max: number) => v === null || (typeof v === 'string' && v.trim().length <= max);
const UUID = /^[0-9a-f-]{36}$/i;

export function mountCompliance(app: express.Express, db: Pool, authenticate: express.RequestHandler, asyncRoute: (fn: Handler) => express.RequestHandler) {
  const ownerOnly: express.RequestHandler = (req, res, next) => {
    if (!req.auth?.isPlatformOwner) { res.status(403).json({ error: 'forbidden', message: 'Platform Owner access is required.' }); return; }
    next();
  };
  const listSql = `
    SELECT r.*,
      (SELECT count(*)::int FROM compliance_evidence e WHERE e.requirement_id=r.id) AS evidence_count,
      (SELECT count(*)::int FROM compliance_actions a WHERE a.requirement_id=r.id AND a.status='open') AS open_actions,
      (SELECT count(*)::int FROM compliance_actions a WHERE a.requirement_id=r.id AND a.status='open' AND a.due_date < current_date) AS overdue_actions,
      (r.status='approved' AND r.expires_at IS NOT NULL AND r.expires_at < current_date) AS expired,
      (r.status='approved' AND r.expires_at IS NOT NULL AND r.expires_at >= current_date AND r.expires_at < current_date + 60) AS expiring_soon
    FROM compliance_requirements r`;

  // Technical go-live checklist: which real services are connected. Reports presence only, never secret values.
  app.get('/api/v1/admin/readiness', authenticate, ownerOnly, (_req, res) => {
    res.json(readinessReport({ sms: Object.keys(adapters), payments: Object.keys(collectAdapters) }));
  });

  app.get('/api/v1/admin/compliance', authenticate, ownerOnly, asyncRoute(async (_req, res) => {
    const rows = (await db.query(`${listSql} ORDER BY r.blocks_launch DESC, r.category, r.code`)).rows;
    const active = rows.filter(r => r.status !== 'not_applicable');
    const summary = {
      total: rows.length,
      approved: rows.filter(r => r.status === 'approved' && !r.expired).length,
      inProgress: rows.filter(r => ['in_preparation', 'submitted', 'under_review'].includes(r.status)).length,
      notStarted: rows.filter(r => r.status === 'not_started').length,
      rejected: rows.filter(r => r.status === 'rejected').length,
      expired: rows.filter(r => r.expired).length,
      expiringSoon: rows.filter(r => r.expiring_soon).length,
      overdueActions: rows.reduce((n, r) => n + r.overdue_actions, 0),
      // Launch readiness: every launch-blocking, applicable requirement approved and unexpired.
      launchBlockers: active.filter(r => r.blocks_launch && !(r.status === 'approved' && !r.expired)).length,
    };
    res.json({ summary, requirements: rows, readyForCommercialLaunch: summary.launchBlockers === 0 });
  }));

  app.get('/api/v1/admin/compliance/:id', authenticate, ownerOnly, asyncRoute(async (req, res) => {
    if (!UUID.test(req.params.id)) return res.status(404).json({ error: 'requirement_not_found' });
    const r = (await db.query(`${listSql} WHERE r.id=$1`, [req.params.id])).rows[0];
    if (!r) return res.status(404).json({ error: 'requirement_not_found' });
    const [evidence, actions, history] = await Promise.all([
      db.query('SELECT id,title,document_reference,document_sha256,created_at FROM compliance_evidence WHERE requirement_id=$1 ORDER BY created_at', [r.id]),
      db.query('SELECT id,description,owner,due_date,status,created_at,completed_at FROM compliance_actions WHERE requirement_id=$1 ORDER BY status, due_date NULLS LAST, created_at', [r.id]),
      db.query(`SELECT action,metadata,occurred_at FROM audit_events WHERE resource_type='compliance_requirement' AND resource_id=$1 ORDER BY occurred_at DESC LIMIT 50`, [r.id]),
    ]);
    res.json({ requirement: r, evidence: evidence.rows, actions: actions.rows, history: history.rows });
  }));

  app.patch('/api/v1/admin/compliance/:id', authenticate, ownerOnly, asyncRoute(async (req, res) => {
    if (!UUID.test(req.params.id)) return res.status(404).json({ error: 'requirement_not_found' });
    const b = req.body || {};
    const fields: Record<string, unknown> = {};
    if ('status' in b) { if (!STATUSES.includes(b.status)) return res.status(400).json({ error: 'validation_error', message: 'Unknown status.' }); fields.status = b.status; }
    for (const [k, col] of [['referenceNumber', 'reference_number'], ['responsibleOfficer', 'responsible_officer']] as const) {
      if (k in b) { if (!str(b[k], 120)) return res.status(400).json({ error: 'validation_error', message: `${k} is too long.` }); fields[col] = b[k] === null || b[k].trim() === '' ? null : b[k].trim(); }
    }
    if ('notes' in b) { if (!str(b.notes, 2000)) return res.status(400).json({ error: 'validation_error', message: 'Notes are too long.' }); fields.notes = b.notes; }
    for (const [k, col] of [['submittedAt', 'submitted_at'], ['approvedAt', 'approved_at'], ['expiresAt', 'expires_at']] as const) {
      if (k in b) { const v = b[k] === '' ? null : b[k]; if (!isDate(v)) return res.status(400).json({ error: 'validation_error', message: `${k} must be a date (YYYY-MM-DD).` }); fields[col] = v; }
    }
    if (!Object.keys(fields).length) return res.status(400).json({ error: 'validation_error', message: 'Nothing to update.' });
    const cols = Object.keys(fields);
    try {
      const r = await db.query(`UPDATE compliance_requirements SET ${cols.map((c, i) => `${c}=$${i + 2}`).join(',')} WHERE id=$1 RETURNING *`, [req.params.id, ...cols.map(c => fields[c])]);
      if (!r.rowCount) return res.status(404).json({ error: 'requirement_not_found' });
      await auditCompliance(req, r.rows[0].id, 'compliance.requirement.updated', { changed: cols, status: r.rows[0].status });
      res.json({ requirement: r.rows[0] });
    } catch (e: any) {
      if (e.code === '23514') {
        const message = /evidence/.test(e.message) ? 'Add at least one evidence record before marking this approved.'
          : e.constraint === 'approved_needs_reference' ? 'An approval needs a reference number and an approval date.'
          : e.constraint === 'not_applicable_needs_reason' ? 'Explain in the notes (at least 20 characters) why this does not apply.'
          : e.constraint === 'expiry_after_approval' ? 'The expiry date must be after the approval date.' : 'These values are not allowed together.';
        return res.status(400).json({ error: 'compliance_rule', message });
      }
      throw e;
    }
  }));

  app.post('/api/v1/admin/compliance/:id/evidence', authenticate, ownerOnly, asyncRoute(async (req, res) => {
    if (!UUID.test(req.params.id)) return res.status(404).json({ error: 'requirement_not_found' });
    const { title, documentReference, documentSha256 } = req.body || {};
    if (typeof title !== 'string' || title.trim().length < 3 || title.length > 200) return res.status(400).json({ error: 'validation_error', message: 'Evidence title is required.' });
    if (typeof documentReference !== 'string' || documentReference.trim().length < 3 || documentReference.length > 500) return res.status(400).json({ error: 'validation_error', message: 'Say where the document is kept.' });
    const sha = typeof documentSha256 === 'string' && documentSha256.trim() ? documentSha256.trim().toLowerCase() : null;
    if (sha && !/^[0-9a-f]{64}$/.test(sha)) return res.status(400).json({ error: 'validation_error', message: 'SHA-256 must be 64 hexadecimal characters.' });
    const exists = await db.query('SELECT 1 FROM compliance_requirements WHERE id=$1', [req.params.id]);
    if (!exists.rowCount) return res.status(404).json({ error: 'requirement_not_found' });
    const r = await db.query(`INSERT INTO compliance_evidence(requirement_id,title,document_reference,document_sha256,added_by) VALUES($1,$2,$3,$4,$5) RETURNING *`,
      [req.params.id, title.trim(), documentReference.trim(), sha, req.auth!.userId]);
    await auditCompliance(req, req.params.id, 'compliance.evidence.added', { evidenceId: r.rows[0].id, title: title.trim() });
    res.status(201).json({ evidence: r.rows[0] });
  }));

  app.post('/api/v1/admin/compliance/:id/actions', authenticate, ownerOnly, asyncRoute(async (req, res) => {
    if (!UUID.test(req.params.id)) return res.status(404).json({ error: 'requirement_not_found' });
    const { description, owner, dueDate } = req.body || {};
    if (typeof description !== 'string' || description.trim().length < 3 || description.length > 500) return res.status(400).json({ error: 'validation_error', message: 'Describe the action.' });
    if (!str(owner ?? null, 120)) return res.status(400).json({ error: 'validation_error', message: 'Owner is too long.' });
    const due = dueDate === '' || dueDate === undefined ? null : dueDate;
    if (!isDate(due)) return res.status(400).json({ error: 'validation_error', message: 'Due date must be YYYY-MM-DD.' });
    const exists = await db.query('SELECT 1 FROM compliance_requirements WHERE id=$1', [req.params.id]);
    if (!exists.rowCount) return res.status(404).json({ error: 'requirement_not_found' });
    const r = await db.query(`INSERT INTO compliance_actions(requirement_id,description,owner,due_date) VALUES($1,$2,$3,$4) RETURNING *`,
      [req.params.id, description.trim(), owner?.trim() || null, due]);
    await auditCompliance(req, req.params.id, 'compliance.action.added', { actionId: r.rows[0].id });
    res.status(201).json({ action: r.rows[0] });
  }));

  app.patch('/api/v1/admin/compliance/actions/:actionId', authenticate, ownerOnly, asyncRoute(async (req, res) => {
    if (!UUID.test(req.params.actionId)) return res.status(404).json({ error: 'action_not_found' });
    const status = req.body?.status;
    if (!['open', 'done'].includes(status)) return res.status(400).json({ error: 'validation_error', message: 'Status must be open or done.' });
    const r = await db.query(`UPDATE compliance_actions SET status=$2, completed_at=CASE WHEN $2='done' THEN now() ELSE NULL END WHERE id=$1 RETURNING *`, [req.params.actionId, status]);
    if (!r.rowCount) return res.status(404).json({ error: 'action_not_found' });
    await auditCompliance(req, r.rows[0].requirement_id, `compliance.action.${status === 'done' ? 'completed' : 'reopened'}`, { actionId: r.rows[0].id });
    res.json({ action: r.rows[0] });
  }));

  async function auditCompliance(req: express.Request, requirementId: string, action: string, metadata: Record<string, unknown>) {
    await db.query(`INSERT INTO audit_events(tenant_id,actor_user_id,action,resource_type,resource_id,metadata,ip_address,user_agent)
      VALUES(NULL,$1,$2,'compliance_requirement',$3,$4,$5,$6)`,
      [req.auth!.userId, action, requirementId, JSON.stringify(metadata), req.ip, req.get('user-agent') || null]);
  }
}
