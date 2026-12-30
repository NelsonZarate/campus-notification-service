# Campus Notification Service

Azure Functions v4 on Node.js 22 handles the device waitlist for Campus Device Loan.
Tasks 4.1.1 and 4.1.2 cover local startup and the storage adapter.
Task 4.2 adds student subscriptions. Email delivery is still pending.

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

The handler opens the Cosmos repository on the first valid subscription.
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

Authorised internal event requests require a valid JSON body. See Loan events below.

## Join a waitlist

Send `POST /api/waitlist` with a student bearer token and JSON `{"modelId":"eos-r6"}`.
Set CATALOGUE_SERVICE_URL to the Catalogue origin (default http://localhost:7071).
Use the deployed HTTPS origin in Azure. The API checks stock via GET /api/devices
and retrieves the same student's verified email from Auth0 /userinfo using the
access token. Request openid, profile and email scopes at login.

Expect 201 for a new subscription and 200 with the same id and createdAt on
a repeat while out of stock. The response includes modelId and status.
Invalid input returns 400, an unverified profile 403, an unknown model 404,
available stock 409 and dependency failures 503. Joining does not send email.
Stock is checked at request time and can change before the Cosmos write.

Run `npm run verify` for offline tests with signed local JWTs and temporary
keys. To check the local Functions host, run `npm start` and in another shell run

```bash
curl -i -X POST http://localhost:7073/api/waitlist
curl -i -X POST http://localhost:7073/api/internal/events/collected
curl -i -X POST http://localhost:7073/api/internal/events/returned -H 'x-service-key: invalid'
```

With a configured service key all three requests should return 401.
For the Catalogue counterpart, run `npm test -- src/middleware/require-service-key.test.ts src/functions/internal-units-http.test.ts` in its repository.

## Auth0 verification

Enable Verification Email (using Link) in Auth0 email templates for database
signups. Test with a new address you control. Check Monitoring > Logs for
failed notifications. Signup does not call the resend endpoint.

For manual retries authorise a dedicated Machine to Machine application for
Auth0 Management API with only update:users. This permission allows user
updates across the tenant. Keep AUTH0_M2M_CLIENT_ID and AUTH0_M2M_CLIENT_SECRET
in private Notification settings only. Restart the Functions host after editing.
Use the tenant domain for AUTH0_DOMAIN. Never put secrets in Vite or Git.

POST /api/account/verification-email requires a CampusKit bearer token.
Only the authenticated database account can request its own link. A 202
confirms queuing, not delivery. A 200 means already verified. Throttling
is per account per worker for 60 seconds. Use a shared limiter before scaling.

## Transactional emails (4.3.1 and 4.3.2)

Run `npm run verify` for offline tests. Run `npm run preview:emails` from
this directory and open the HTML or text files in `dist/email-preview/`.
The preview always uses fake delivery and sample data, even with live credentials.

Use `renderEmail(event)` to build both formats. Collection uses the due date
from Loan, with UK local time. Each waitlist recipient needs a separate
message. Pass a stable, opaque idempotency key per event and recipient.
Retry transient failures with the same key and identical content. Resend
keeps keys for 24 hours. The fake keeps them for the lifetime of the instance.
An accepted message ID alone does not confirm delivery.

Configure the following in local.settings.json under Values, or in the
Notification Function App settings. Never commit keys or expose them in Vite.

- EMAIL_PROVIDER selects fake (offline) or resend (HTTPS). Set it explicitly.
- RESEND_API_KEY is a dedicated sending key restricted to the verified domain.
- RESEND_FROM_EMAIL is a plain sender address on that domain, without a display name.

For task 4.3.3, use a mailbox you control and check both the Resend delivery
event and the inbox. The preview does not exercise live delivery. The internal event handlers use the configured provider. Auth0 verification
uses a separate API and does not use this provider.

## Task 4.3.3 — live delivery check

Use a verified sender domain and a sending key in private local.settings.json.
In Bash, run the following from the Notification repository with your own inbox.

```bash
read -r -p "Your test inbox: " RESEND_TEST_TO
RESEND_TEST_TO="$RESEND_TEST_TO" npm run test:resend -- --send
unset RESEND_TEST_TO
```

This command selects Resend for one labelled sample availability alert only.
The app can stay in fake mode. It uses no student records or live stock.
Repeating the same test for the same sender and recipient reuses the same
idempotency key within Resend's 24-hour window. Check the message ID in
Resend, then confirm the subject and sample content in the receiving mailbox.
Keep screenshots free of API keys and private addresses.

## Loan events (4.4)

Only Loan Service should call these endpoints. Supply x-service-key and
x-correlation-id server-side. Derive studentEmail from a verified borrower
profile and reuse the stored loan fields on retries. Never accept a recipient
from the staff browser. The Loan client is separate work in task 2B.4.

POST /api/internal/events/collected

```json
{
  "loanId": "loan-1", "assetTag": "CAM-01",
  "studentEmail": "student@example.org", "studentName": "Alex",
  "collectedAt": "2026-12-30T10:00:00Z", "dueDate": "2027-01-01T09:00:00Z"
}
```

POST /api/internal/events/returned

```json
{
  "loanId": "loan-1", "assetTag": "CAM-01",
  "studentEmail": "student@example.org", "studentName": "Alex",
  "returnedAt": "2026-12-31T14:00:00Z", "releasePending": false,
  "modelId": "eos-r6", "model": "Canon EOS R6"
}
```

studentName and the display name model are optional. Send the return event
only after Catalogue confirms release. Notification trusts that confirmation.
Only subscriptions waiting for that model at or before returnedAt qualify.
Each student gets a separate message. A successful provider response records
notified and notifiedAt with an ETag check. This means accepted for sending,
not guaranteed inbox delivery.

Expect 401 for a wrong key, 400 for invalid input, 200 on success and 503
on incomplete processing. Check borrowerAccepted, alertsAccepted, failed
and preview. Retry the original payload for transient failures within the
24-hour Resend key window. A retry can repeat a call to Resend, but it uses
the same borrower key per loan event and the same alert key per subscription
version. No permanent delivery ledger is maintained.

Run npm run verify to test simulated writes, concurrent updates and partial
failures. With EMAIL_PROVIDER=fake the HTTP routes simulate delivery and
read the Test queue on return without updating it. For a live trial use an
isolated test model with only consenting inboxes. Confirm both the receipt
and each alert, check status and notifiedAt in NotificationDB and replay
the event. Confirm no second email arrives. Do not send sample events to a
model with other users waiting.

## Notification CI/CD (6.2.3)

Pull requests into main run Node 22 checks, a production dependency audit,
offline tests with JUnit and coverage, and a TypeScript build. The ZIP contains
host.json, package metadata, compiled functions and production dependencies.
No live email or Azure credentials are needed to verify a PR.

A push to main publishes the verified ZIP to Test via OIDC. For a manual run
select **Notification CI/CD** on main. The default checks option only verifies.
Selecting staging runs Test then Staging. Selecting production runs Test,
Staging and Production in order using the same ZIP. Each promotion requires
a successful previous deployment and smoke checks. Configure required reviewers
and main-only deployment branches on both higher environments before promotion.
The guard checks for reviewers before GitHub can create a missing environment.

Each GitHub environment needs AZURE_CLIENT_ID, AZURE_TENANT_ID and
AZURE_SUBSCRIPTION_ID as secrets and AZURE_FUNCTIONAPP_NAME as a variable.
Use a separate federated identity with Website Contributor on the matching
Function App. The Terraform suffix for production is prod. The workflow
expects func-notif-<suffix>-<student_id> in rg-campus-loan-<suffix>.

Set the runtime credentials on the Function App separately. Before publishing,
the workflow checks the settings listed in scripts/check-settings.cjs including
the HTTPS Catalogue URL, NotificationDB, Auth0 Machine-to-Machine credentials
and Resend sender and key. Missing settings stop publication. The check cannot
verify credential validity. Keep local.settings.json out of Git and the ZIP.

Run the same probes locally with the Functions host running.

```bash
APP_URL=http://localhost:7073 node scripts/smoke.cjs
```

Health must return 200. Anonymous requests to the waitlist, verification and
both internal event routes must return 401 with the expected challenge and
correlation ID. These probes cannot confirm real email delivery. After the
Test deployment, repeat the two-student handover with controlled inboxes and
confirm the subscription changes to notified.
