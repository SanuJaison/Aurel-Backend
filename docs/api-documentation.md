# Aurel API

Paths below are relative to `/api`. Send JSON unless the operation uploads files. Send `X-Aurel: web` on browser mutations and use the same-origin session cookie. API errors use `{error: {code, message}}`. Successful reads and writes use `{data: ...}`. Deletions, logout and reordering use status 204. A file response contains bytes.

## Accounts

| Method and route | Input and result |
| --- | --- |
| GET /health | Startup readiness |
| POST /auth/register | name, email and password. Creates an account and default categories. Returns user and a new recoveryCode. |
| POST /auth/login | email and password. Returns user. |
| GET /auth/me | Current user or null |
| PUT /auth/profile | Only name is editable. Requests containing an email field are rejected. |
| PUT /auth/preferences | Full preferences object. Missing fields receive defaults. |
| PUT /auth/password | Signed-in session, password and confirmPassword. Values must match and differ from the stored password. Rotates sessions and recovery code. |
| PUT /auth/code | currentPassword. Rotates the recovery code and sessions. |
| POST /auth/reset | email, code and new password in password. Returns a replacement code and session. |
| POST /auth/logout | Revokes the current session |
| GET /account/export | Portable JSON with the profile, preferences, categories, items and file metadata |

Keep the recovery code private. The server stores a hash and cannot display a lost code. While signed in, use the current password to issue a new one.

## Journal

| Method and route | Behavior |
| --- | --- |
| GET /categories | Category records with total and completed counts |
| POST /categories | Create a category with name, description, icon and color |
| PUT /categories/:id | Update those four fields |
| DELETE /categories/:id | For a populated category, provide replacement with another category ID |
| GET /items | Filtered page with items, total, more and counts by status |
| GET /items/:id | Fetch a single entry |
| POST /items | Create an entry |
| PUT /items/:id | Replace editable fields |
| PATCH /items/:id | Update selected fields |
| PATCH /items/:id/status | Update status |
| PATCH /items/:id/priority | Update priority |
| PUT /items/order | Send ids in the desired order for the loaded prefix of the unfiltered Custom order list |
| DELETE /items/:id | Remove an entry and retain its library files |
| GET /dashboard/summary | Counts, tags, priorities, statuses, high priority entries and reminders |
| GET /dashboard/recent | Last six created entries. Set updated=true for edits. |
| GET /dashboard/upcoming | Next six dated items. Set days to filter by a window with up to 100 results. |

GET /items accepts q, category, priority, tag, status, pending, starred, sort, page and limit. Pages start at 1. The default page size is 24 and maximum is 100. See [shared schemas](../shared/index.ts) for required fields, sort names and valid values. The client builds a new record with [blank](../../frontend/src/core.ts).

## Media

| Method and route | Behavior |
| --- | --- |
| GET /media | List the account library |
| POST /media/upload | Multipart files under files. Set type to image, media, font or audio. |
| GET /media/:id | Authenticated byte stream with range support for local files |
| PUT /media/:id | Multipart file under file. Replace all uses with a file of the same kind. |
| DELETE /media/:id | Remove an unreferenced file |

Uploads accept up to 15 files of 100 MB each. Notification clips accept MP3 or WAV up to 2 MB and stay local. Fonts are limited to 10 MB. Images include PNG, JPEG, GIF, WebP and AVIF. Videos include MP4, MOV and WebM. A browser must support the particular video codec. Fonts include WOFF, WOFF2, TTF and OTF. Raw SVG is converted in the client before upload.

Expect 400 for invalid fields, 401 for an expired session, 403 for disallowed requests, 404 for missing or inaccessible records, 409 for conflicts, 413 for overly large uploads and 429 for rate limiting.
