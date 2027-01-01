# Aurel backend

Run `npm run dev` in this folder for Nodemon and TypeScript. Start the [frontend](https://github.com/SanuJaison/Aurel) separately. Use Node 22.18 or later and `npm ci` on a fresh checkout.

## Messages and session refresh

User inbox routes require an unlocked session. Administrator inbox routes require the completed admin lock. Each recipient has a separate conversation. One-way announcements reject replies on the server. Deleting a user removes that user's conversations. The two browser apps poll their own unread counts while active.

A web unlock issues a separate single-use refresh ticket. Redeeming a ticket requires the same active cookie and rotates both the ticket and the private access grant. A manual lock revokes them. Refresh does not extend the session.

## Optional admin site

The separate admin build uses its own same-origin `/api/admin` proxy. To provision the dedicated administrator, configure the backend's `MONGODB_URI` and run `npm run seed:admin` once in a private terminal. It creates `admin@aurel.com` with a random temporary password, stores a bcrypt hash and prints the password once. It never overwrites an existing account. Do not run this command during builds or log the output.

Set `ADMIN_USER_ID` to the ID from the seed command. Leave it blank to disable admin access. In production also set `ADMIN_ORIGIN` to the admin site's exact HTTPS origin. Keep `WEB_ORIGIN` for the separate user app. A previously designated regular account with a configured lock can still use the two-step flow.

The password starts a five-minute challenge. On the next screen, set up an app lock or enter the existing lock to open the directory. Choose **Security** to replace the temporary password or change the lock. Credential changes revoke other sessions. Admin sessions last 30 minutes. Access events expire after 90 days. The directory shows unlocked activity within 75 seconds, basic sign-in details, user content and any historical location and device reports. Updated web and mobile clients send only a presence heartbeat. Treat location and device labels as informational only.

Verified administrators can read workspaces through the GET-only journal router. Account moderation uses a separate endpoint. Ban invalidates all sessions. Permanent deletion removes stored files and the account's own records. If file cleanup fails, the account remains inaccessible until an administrator retries deletion. Shared templates and the audit trail remain. Inform users of the access policy before enabling it. This permission does not expose authentication secrets.

After building the frontend, run `npm run test:installed` to test installable assets, offline startup, category covers and date entry. When the sibling admin build is available, this also tests the admin site. These tests use isolated accounts.

## Deploy the API on Render

1. In Render, choose **New → Blueprint** and connect **SanuJaison/Aurel-Backend** on `main`. The [Blueprint](render.yaml) defines one free web service. Leave the root directory empty. The repository itself is the backend.
2. Enter `MONGODB_URI` and `WEB_ORIGIN` when prompted. Use your frontend's exact origin, such as `http://localhost:5173` for local Vite. Render generates a separate `JWT_SECRET` and supplies `PORT`. Keep credentials in Render's environment settings.
3. If Atlas restricts connections, allow the service's [outbound IP ranges](https://render.com/docs/outbound-ip-addresses) in Atlas Network Access. Open the service URL for the API status page. Use `/api/health` for the Render health check. The sign-in screen belongs to the separate frontend.
4. To enable private uploads, set `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY` and `CLOUDINARY_API_SECRET` together in the Render service's environment. Remove any old `MEDIA_STORAGE=local` override. Local `.env` files stay off GitHub.
5. For local Vite with the hosted API, set `API_TARGET` to the service's HTTPS origin in the frontend's `.env.local` and restart Vite. For a hosted frontend, proxy `/api/*` through the website, including the path, cookies, origin and range headers. Set `WEB_ORIGIN` to the site's HTTPS origin. Sessions use secure, same-site cookies in production.

For a manual Node web service, use `npm ci --include=dev && npm run build`, `npm start` and health check `/api/health`. Set `NODE_ENV=production`, a random `JWT_SECRET` of at least 32 characters, `MONGODB_URI` and `WEB_ORIGIN`.

Render's [default disk is ephemeral](https://render.com/docs/disks). The API blocks local file operations there unless you explicitly set `STORAGE_DIR`. For disk storage, attach a persistent disk to the paid API service and set `STORAGE_DIR` to its absolute mount path. A second API service is unnecessary.

**Existing files** stay with their original provider. MongoDB holds references and metadata only. Back up the local uploads before switching environments. If the hosted API uses the same database, previously local files will need to be migrated or copied to a persistent disk with their keys preserved.

## Configuration

Environment variables take precedence over local `.env` values. For a new local setup, copy [.env.example](.env.example) to `.env`, choose a unique random JWT_SECRET with at least 32 characters, and add your MONGODB_URI. Preserve an existing `.env` and keep it private.

| Setting | Behavior |
| --- | --- |
| PORT | API port. The example uses 3000. With no setting, local installs fall back to 4100. |
| WEB_ORIGIN | Browser origin allowed for production requests. Local development also permits loopback origins. |
| MONGODB_URI | Include the desired database name. Required in production. In development a blank value uses the persistent local engine in `.aurel/data`. The first run may need to download the binary. |
| JWT_SECRET | Signs revocable sessions. Changing it invalidates existing cookies. |
| MEDIA_STORAGE | Optional override. Leave unset for automatic selection. With all three credentials the API uses Cloudinary. Without credentials local development uses `.aurel/uploads`. A partial configuration stops startup. |
| STORAGE_DIR | Optional replacement for the local media directory. |
| CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET | Backend-only credentials for authenticated images, videos, notification sounds and fonts. The API checks ownership and streams each file without disclosing its signed URL. |

Locally the API binds to loopback. The sibling Vite project reads the port at startup. On Render the API listens on all interfaces using the platform port.

## Checks

- `npm run build` runs TypeScript validation. `npm start` runs the TypeScript entry directly without the watcher.
- `npm test` runs API integration checks against isolated MongoDB instances and temporary uploads. Cloudinary network calls are mocked.
- `npm run test:browser` exercises the built web application in headless Chrome. Build the frontend first and have Chrome installed. Test screenshots go into `.aurel/screenshots`.

Both test suites supply their own database and secret, ignoring your .env. The test MongoDB binary is cached in `.aurel/mongodb`.

[API reference](docs/api-documentation.md) · [Database](docs/database-schema.md) · [Future clients](docs/mobile-integration-guide.md) · [Architecture](https://github.com/SanuJaison/Aurel/blob/main/docs/architecture.md)
