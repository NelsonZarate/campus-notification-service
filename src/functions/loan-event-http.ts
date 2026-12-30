import { app } from '@azure/functions';
import { notifyLoan, type LoanEvent, type NotificationDependencies } from '../app/notify-loan';
import { CosmosWaitlistRepository, openWaitlistContainer } from '../infra/cosmos-waitlist-repo';
import { createEmailProvider } from '../infra/email-provider';
import { requireServiceKey } from '../middleware/guards';

function text(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length <= 254 && !!value.trim() && !/[\r\n]/.test(value)
  );
}
function timestamp(value: unknown): value is string {
  return (
    text(value) &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d\d:\d\d)$/.test(value) &&
    Number.isFinite(Date.parse(value))
  );
}

function parse(kind: LoanEvent['kind'], body: unknown): LoanEvent | undefined {
  if (!body || typeof body !== 'object') return;
  const {
    loanId,
    assetTag,
    studentEmail,
    studentName,
    modelId,
    model,
    collectedAt,
    dueDate,
    returnedAt,
    releasePending,
  } = body as Record<string, unknown>;
  if (
    !text(loanId) ||
    !text(assetTag) ||
    !text(studentEmail) ||
    !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(studentEmail) ||
    (studentName !== undefined && !text(studentName))
  )
    return;
  const borrower = { loanId, assetTag, studentEmail, studentName };
  if (kind === 'collected') {
    if (timestamp(collectedAt) && timestamp(dueDate))
      return { ...borrower, kind, collectedAt, dueDate };
    return;
  }
  if (
    !timestamp(returnedAt) ||
    releasePending !== false ||
    !text(modelId) ||
    !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(modelId) ||
    (model !== undefined && !text(model))
  )
    return;
  return { ...borrower, kind, returnedAt, modelId, model, releasePending };
}

let repository: CosmosWaitlistRepository | undefined;
function dependencies(): NotificationDependencies {
  return {
    email: createEmailProvider(),
    preview: process.env.EMAIL_PROVIDER === 'fake',
    waitlist: () => (repository ??= new CosmosWaitlistRepository(openWaitlistContainer())),
  };
}

/** Authenticate before reading the event. The route determines which notification is allowed. */
export function createLoanEventHandler(kind: LoanEvent['kind'], resolve = dependencies) {
  return requireServiceKey(async (req, ctx, correlationId) => {
    const event = parse(kind, await req.json().catch(() => null));
    if (!event) return { status: 400, jsonBody: { error: 'Invalid ' + kind + ' event' } };
    try {
      const result = await notifyLoan(event, resolve());
      const log = { event: 'loan_notification', kind, correlationId, ...result };
      if (result.failed) ctx.error(log);
      else ctx.log(log);
      return { status: result.failed ? 503 : 200, jsonBody: result };
    } catch {
      ctx.error({ event: 'loan_notification_unavailable', kind, correlationId });
      return { status: 503, jsonBody: { error: 'Notification service unavailable' } };
    }
  });
}

for (const kind of ['collected', 'returned'] as const) {
  app.http('loan_' + kind, {
    methods: ['POST'],
    route: 'internal/events/' + kind,
    authLevel: 'anonymous',
    handler: createLoanEventHandler(kind),
  });
}
