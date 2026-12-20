# Connecting other systems to CATS

CATS describes its own API at **/api/docs** (readable page) and **/api/openapi.json** (OpenAPI 3.0, for Postman, Insomnia or code generators). The description is built from the running server, so it always matches the version you have installed. About four in five routes currently show a summary derived from the route name rather than a hand-written one; these are marked `x-summary-derived`.

## Two ways for a system to sign in
Both are created by a Global Admin under **Security and integrations**. Both are read-only, see one organisational unit and everything beneath it, can be given an expiry date, and can be revoked instantly. They can read assets, reports, the organisation tree, categories, analytics and the calendar.

**API key**: send `X-API-Key: cats_…` with each request.

**OAuth 2.0 client credentials** (preferred; the secret is not sent on every call):
```
curl -X POST https://YOUR-CATS/api/oauth/token \
  -d grant_type=client_credentials -d client_id=cats-… -d client_secret=…
→ {"access_token":"…","token_type":"Bearer","expires_in":900}

curl https://YOUR-CATS/api/assets -H "Authorization: Bearer <access_token>"
```
You can also send the client ID and secret as HTTP Basic authentication. Request a new token when `expires_in` runs out. Ten wrong secrets in a minute lock that client out for a minute. Revoking a client stops tokens it has already issued.

## Good practice
- Send an `Idempotency-Key` header on any write so a retried call never does the work twice.
- Errors look like `{"error":{"code":"…","message":"…"}}`; OAuth token errors use the standard `{"error":"invalid_client",…}` form.
- Rate limit: `API_RATE_LIMIT_PER_MIN` requests a minute per key or client (default 300).
- Webhooks (signed with HMAC-SHA256) push changes to you instead of you polling; see Security and integrations.
