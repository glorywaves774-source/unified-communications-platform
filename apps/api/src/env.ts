import { config } from 'dotenv';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// npm workspaces run scripts with apps/api as the working directory, so the
// default `dotenv/config` would miss the repository-root .env that the setup
// guide creates. Load the root file explicitly (works from src/ and dist/).
// Real environment variables always take precedence over .env values.
const here = dirname(fileURLToPath(import.meta.url));
config({ path: resolve(here, '../../../.env') });
config(); // optional apps/api/.env override for advanced setups
