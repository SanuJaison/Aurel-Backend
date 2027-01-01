# Database and file storage

[Model definitions](../src/models/index.ts) use Mongoose timestamps and string IDs generated from MongoDB ObjectIds. Responses expose id. The API derives the owner from the verified session.

| Model | Data and indexes |
| --- | --- |
| AurelUser | Unique normalized email, name, bcrypt password, recovery and app lock hashes, lock method, session version, validated preferences |
| AurelSession | Indexed userId, version, hash of the current unlock grant and TTL expiry. Authentication also checks expiration directly. |
| AurelCategory | userId, name, normalized name, description, icon, color and default flag. A compound unique index prevents duplicate normalized names within an account. |
| AurelItem | userId, title, description, categoryId, tags, notes, location, status, priority, budget, currency, dates, starred flag, cover, media, links, custom fields and custom sort position. Owner-first indexes support common queries. |
| AurelMedia | userId, name, size, kind, MIME type, format, provider, resource and private object key. Indexed by owner and creation time. |

Dates chosen on a calendar use YYYY-MM-DD. The completed status supplies a completion date when one is absent. Reopening clears that date. Category deletion moves any existing entries before removing the category and its saved ordering reference.

A file may be referenced from covers, item attachments, profile photos, wallpaper, the workspace logo, custom icons, notification sounds or fonts. The API checks ownership and type. A library reference blocks deletion. A media record contains a storage key, while the content lives in the configured file store. Database-only backups omit file bytes.

The local MongoDB fallback, cached test binary and uploaded files live under the backend's ignored .aurel directory. The test suites create separate disposable databases and upload directories. Keep uploads and the local data directory when updating dependencies.
