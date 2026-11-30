# Online preview (Render)

A **test copy** of the platform you can open in a browser without installing anything. It is not production: no real SMS, voice, payment or email provider is connected, and the free database expires after 30 days.

## Shape
- **One web service** serves the portal and the API from the same address. The API serves `apps/web/dist` when `WEB_DIST_DIR` is set, so the portal calls the API same-origin.
- **One PostgreSQL 16 database** (free plan, Frankfurt, the region closest to Ghana).
- Start command `node apps/api/dist/render-start.js`. On every boot it:
  1. as Render's database login (owner with CREATEROLE, **not** a superuser): bootstraps the privilege groups and creates or refreshes the `ucp_api` and `ucp_migrator` logins;
  2. applies migrations as `ucp_migrator` → `ucp_owner`;
  3. applies role hardening (`secure_roles.sql`);
  4. runs database security checks C1–C6 as `ucp_api`. **The server does not start if any check fails.**
  5. starts the API as the restricted `ucp_api` login.

The whole sequence was tested locally against a database configured like Render's: a non-superuser owner with CREATEROLE. That run passed C1–C6, 9/9 browser auth checks and 18/18 account-security checks. A restart also passed. The test found one defect: `secure_roles.sql` tried to re-own pgcrypto's functions, which a managed database forbids. It now skips extension-owned functions.

## Service settings
| Setting | Value |
|---|---|
| Runtime | Node |
| Build command | `npm ci && VITE_API_URL= npm run build` |
| Start command | `node apps/api/dist/render-start.js` |
| `NODE_ENV` | `staging` (keeps dev dependencies for the build; production-only guards stay off) |
| `DATABASE_ADMIN_URL` | the database's **internal** connection string |
| `UCP_API_DB_PASSWORD`, `UCP_MIGRATOR_DB_PASSWORD` | random, 24+ characters |
| `JWT_SECRET` | random, 32+ characters |
| `MFA_ENCRYPTION_KEY` | 32 random bytes, base64-encoded |
| `WEB_DIST_DIR` | `apps/web/dist` |
| `CORS_ORIGINS`, `APP_BASE_URL` | `https://<service>.onrender.com` |
| `COOKIE_SECURE` / `COOKIE_SAME_SITE` / `TRUST_PROXY` | `true` / `lax` / `true` |
| `EMAIL_TRANSPORT` / `EMAIL_OUTBOX_LOG` | `outbox` / `true`: no real email. Verification and reset links appear in the service **Logs** |

## Limits of the free preview
- The service sleeps after about 15 minutes without traffic. The first visit after that takes up to a minute.
- The free database expires after 30 days.
- Email links are only visible in Render's logs until a real email provider is configured.
- The backup drill is not run here. `BYPASSRLS` needs a superuser, which Render's free database does not provide.
