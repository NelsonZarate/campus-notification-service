# Campus Notification Service

Azure Functions v4 on Node.js 22 handles the device waitlist for Campus Device Loan.
Tasks 4.1.1 and 4.1.2 cover local startup and the storage adapter.
The public subscription endpoint and email delivery are separate tasks.

## Run locally

Use Node.js 22.13 or later in the Node 22 series and npm. Run `npm ci`.
If local.settings.json is missing, copy local.settings.example.json to that
name. Keep the local file out of Git. Do not copy credentials into test output.

Run `npm start` and open http://localhost:7073/api/health in a browser.
Expect HTTP 200 and `{"service":"campus-notification-service","status":"ok"}`.
This confirms liveness only. It does not open a database or send email.

## Verify

Run `npm run verify` for type checking, ESLint, Vitest and a build.
Run `npm run test:ci` for coverage and JUnit output in coverage/.
The tests simulate the Cosmos SDK. They check repeated and concurrent joins,
isolation by student and model, rejoining after notification, query scope
and failure handling. They do not prove Azure credentials or connectivity.

## Waitlist storage

Terraform in campus-loan-service defines NotificationDB and the
WaitlistSubscriptions container with partition key `/modelId`.
The adapter uses COSMOS_ENDPOINT, COSMOS_KEY and COSMOS_DATABASE_NAME.
COSMOS_DATABASE_ID is supported for local settings. The database must be
NotificationDB. The service never creates cloud resources at startup.

Use `new CosmosWaitlistRepository(openWaitlistContainer())` when wiring
the subscription handler. Supply the verified student identity to subscribe.
The document ID is a stable hash of model ID and student ID. Cosmos enforces
one ID per partition. A conflicting create reads the existing entry and
returns created=false if it is still waiting. A closed entry can be reopened
with its current ETag. This reuses the record and starts a new waiting period.
listWaiting queries one model partition in order of creation.

## Access checks for tasks 3.3.1, 3.3.3 and 3.4.2

Azure Functions delegates authentication to the application middleware.
Use the Auth0 tenant hostname without a URL scheme in AUTH0_DOMAIN. Set
AUTH0_AUDIENCE to the API identifier. AUTH0_ROLES_CLAIM defaults to the
audience without its trailing slash followed by /roles. Never use a client
secret or an ID token in place of an access token.

| POST path | Required credential | Rejected request |
| --- | --- | --- |
| /api/waitlist | Auth0 bearer access token with the student role | 401 for missing or invalid credentials, 403 for a valid identity without student |
| /api/internal/events/collected | x-service-key | 401 for missing or invalid keys |
| /api/internal/events/returned | x-service-key | 401 for missing or invalid keys |

For the internal routes, configure INTERNAL_SERVICE_KEY to match the calling
Loan Service in the same environment. Keep it in private backend settings.
A missing or placeholder server key returns 503. Verification infrastructure
failures also return 503. Do not send internal keys to the browser or commit
them to Git. GET /api/health is public.

At this stage an authorised request returns 501. No subscriptions are saved
and no emails are sent until the handlers for tasks 4.2 and 4.4 are added.

Run `npm run verify` for offline tests with signed local JWTs and temporary
keys. To check the local Functions host, run `npm start` and in another shell run

```bash
curl -i -X POST http://localhost:7073/api/waitlist
curl -i -X POST http://localhost:7073/api/internal/events/collected
curl -i -X POST http://localhost:7073/api/internal/events/returned -H 'x-service-key: invalid'
```

With a configured service key all three requests should return 401.
For the Catalogue counterpart, run `npm test -- src/middleware/require-service-key.test.ts src/functions/internal-units-http.test.ts` in its repository.
