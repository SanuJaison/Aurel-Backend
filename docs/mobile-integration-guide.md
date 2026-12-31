# Future native client

The current delivery is the responsive web app. A separate native app can use the same [API](api-documentation.md) and [contracts](../shared/index.ts).

A native client sends `X-Aurel: mobile` when creating a session. Login, registration and recovery return a token for this client. Store it in platform-protected storage and send `Authorization: Bearer <token>` on protected calls including media reads. Replace the token after password or recovery changes. On a 401 clear private cached data and return to sign-in. Sessions last 12 hours. Use logout to revoke the current session.

Honor the saved category order and check the more flag for additional pages. Preserve all preference fields when updating just one value. Upload multipart files using the same field names as the browser. Do not ship database, JWT signing or Cloudinary secrets in any client.

The local development backend is bound to the computer. Supporting remote devices would require a separately configured secure deployment.
