import './env.js';
import { createApp, pool } from './app.js';
import { startMessagingWorkers } from './messaging.js';

const port = Number(process.env.PORT ?? process.env.API_PORT ?? 4100); // PORT is set by hosts such as Render
const app = createApp();
app.listen(port, '0.0.0.0', () => {
  console.log(`UCP API listening on http://localhost:${port}`);
});
if (process.env.MESSAGING_WORKERS !== 'false') startMessagingWorkers(pool);
