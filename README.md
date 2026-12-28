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
