# Aurel backend

Run `npm run dev` in this folder for Nodemon and TypeScript. Start the [frontend](../frontend/README.md) separately. No root command or workspace installation is needed. Use Node 22.18 or later and `npm ci` on a fresh checkout.

## Configuration

The application reads only `backend/.env` for project configuration. Keep it private. For a new setup, copy [.env.example](.env.example) to .env, choose a unique random JWT_SECRET with at least 32 characters, and add your MONGODB_URI. Preserve an existing .env. Restart the backend after editing it.

| Setting | Behavior |
| --- | --- |
| MONGODB_URI | Use the configured MongoDB database. Include the desired database name. A blank value uses the persistent local engine in `.aurel/data`. The first run may need to download the binary. |
| JWT_SECRET | Signs revocable sessions. Changing it invalidates existing cookies. |
| MEDIA_STORAGE | Defaults to local storage under `.aurel/uploads`. Files need to stay with the backend even when the database is remote. |
| STORAGE_DIR | Optional replacement for the local media directory. |
| CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET | Used only for the optional Cloudinary provider. Set MEDIA_STORAGE to cloudinary to enable authenticated image and video storage. Fonts and notification sounds stay local. Changing providers affects new uploads. |

The API binds to loopback. The Vite proxy already matches the default backend port. Media reads require an authenticated session. Back up both database and file storage before moving a local installation.

## Checks

- `npm run build` runs TypeScript validation. `npm start` runs the TypeScript entry directly without the watcher.
- `npm test` runs API integration checks against an isolated MongoDB instance and temporary uploads.
- `npm run test:browser` exercises the built web application in headless Chrome. Build the frontend first and have Chrome installed. Test screenshots go into `.aurel/screenshots`.

Both test suites supply their own database and secret, ignoring your .env. The test MongoDB binary is cached in `.aurel/mongodb`.

[API reference](docs/api-documentation.md) · [Database](docs/database-schema.md) · [Future clients](docs/mobile-integration-guide.md) · [Architecture](../frontend/docs/architecture.md)
