# Aurel backend

Run `npm run dev` in this folder for Nodemon and TypeScript. Start the [frontend](https://github.com/SanuJaison/Aurel) separately. Use Node 22.18 or later and `npm ci` on a fresh checkout.

## Optional read-only admin site

The separate admin build uses the same API through its own same-origin `/api/admin` proxy. Leave `ADMIN_USER_ID` blank to disable admin access. To enable it, choose an existing account with an app lock and copy its immutable ID from **Settings → Privacy & access**. Set that ID in the backend environment. In production also set `ADMIN_ORIGIN` to the exact HTTPS origin of the admin site. Keep `WEB_ORIGIN` for the user app.

The authorized administrator signs in with a password and the separate app lock. Admin sessions last 30 minutes. Access events expire after 90 days. The directory includes device summaries recorded on sign-in and unlock, optional rounded location snapshots and user content. Inform users of the access policy before enabling it. This permission does not expose authentication secrets.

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
