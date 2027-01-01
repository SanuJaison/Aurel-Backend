# Future native client

The current delivery is the responsive web app. A separate native app can use the same [API](api-documentation.md) and [contracts](../shared/index.ts).

A native client sends `X-Aurel: mobile` when creating a session. Login, registration and recovery return a token for this client. Store it in platform-protected storage and send `Authorization: Bearer <token>` on protected calls including media reads. Replace the token after password or recovery changes. On a 401 clear private cached data and return to sign-in. Sessions last 12 hours. Use logout to revoke the current session.

On every launch or resume, call `GET /auth/me`. Set up a missing lock with `PUT /auth/lock` or verify it with `POST /auth/unlock`. Send the returned in-memory grant in `X-Aurel-Unlock` alongside your bearer token. On backgrounding, call `POST /auth/lock`, discard the grant even offline and hide private content. Lock setup and changes rotate the bearer token. A 423 requires unlocking again.

Honor the saved category order and check the more flag for additional pages. Preserve all preference fields when updating just one value. Upload multipart files using the same field names as the browser. Do not ship database, JWT signing or Cloudinary secrets in any client.

The local development backend is bound to the computer. Supporting remote devices would require a separately configured secure deployment.
