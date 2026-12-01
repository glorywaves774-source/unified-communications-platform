import './env.js';
import { createApp, pool } from './app.js';
import { startMessagingWorkers } from './messaging.js';
import { startPaymentWorkers } from './engagement.js';

const port = Number(process.env.PORT ?? process.env.API_PORT ?? 4100); // PORT is set by hosts such as Render
const app = createApp();
app.listen(port, '0.0.0.0', () => {
  console.log(`UCP API listening on http://localhost:${port}`);
});
if (process.env.MESSAGING_WORKERS !== 'false') { startMessagingWorkers(pool); startPaymentWorkers(pool); }
// Preview only: a few clearly labelled TEST numbers so the virtual-number screens can be tried.
// They are free, never dialled and refused in production.
if (process.env.PREVIEW_TEST_NUMBERS === 'true' && process.env.NODE_ENV !== 'production') {
  const test = [
    ...['+233300000101', '+233300000102', '+233300000103', '+233300000104'].map(e => [e, 'geographic', 'Greater Accra', ['voice', 'sms']]),
    ...['+233320000101', '+233320000102'].map(e => [e, 'geographic', 'Ashanti', ['voice']]),
    ...['+233800000101', '+233800000102'].map(e => [e, 'toll_free', null, ['voice']]),
  ];
  Promise.all(test.map(([e, t, r, c]) => pool.query(`INSERT INTO number_inventory(e164,number_type,region,capabilities,source,is_test) VALUES($1,$2,$3,$4,'Preview test number',true) ON CONFLICT (e164) DO NOTHING`, [e, t, r, c])))
    .then(() => console.log('[preview] test numbers available'))
    .catch(e => console.error('[preview] could not add test numbers:', e.message));
}

