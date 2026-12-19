# MyPayLink integration API (v1)

Read-only API that lets Adiken's other products (LUXit.app, MyOrder.fun) read a
tenant's MyPayLink data. Version header: `X-MyPayLink-Api-Version: 2026-12-17`.

## Auth
A tenant admin creates a product API key in MyPayLink (Settings → API keys). The
key (`pk_...`) is shown once. The other product sends it on every call:

```
X-API-Key: pk_...
# or
Authorization: Bearer pk_...
```

Keys are matched by SHA-256 hash. Disabled or revoked keys get 403 `KEY_DISABLED`.
Accounts that are suspended, cancelled or whose trial has expired get 403
`ACCOUNT_INACTIVE`. Rate limit: 120 requests a minute per key.

LUXit's built-in "MyPayLink" integration fields map as: API Base URL =
`https://<host>/api`, Account ID = `accountId` from `/v1/integration/account`,
API Key = the `pk_` key.

## Endpoints
All are `GET`, scoped to the key's company, and paged with `limit` (default 50,
max 200) and `offset`. List responses are `{ data, limit, offset, hasMore }`.

| Path | Returns |
|---|---|
| `/api/v1/integration/account` | `accountId`, `name`, `subscriptionStatus`, `apiVersion`, `keyProduct` |
| `/api/v1/integration/workers` | id, names, work email, worker type, status, job title, department, employee number, hire and termination dates |
| `/api/v1/integration/customers` | id, names, type, email, phone, billing email, status, timestamps |
| `/api/v1/integration/invoices?status=` | id, number, customer, status, dates, currency, total, paid, due |

Never returned: pay rates, SSNs, birth dates, home addresses, PINs, bank details,
tax ids, notes.

## Events out
For push updates, a tenant can also set a webhook in MyPayLink; events are signed
with `X-PayLink-Signature` (HMAC-SHA256 of the body) — see `server/integrationEvents.ts`.
Events in: `POST /api/webhooks/product-events` (engagement events, existing).
