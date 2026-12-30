import { app } from '@azure/functions';
import { requireRole, requireServiceKey } from '../middleware/guards';

import { subscribeToWaitlist } from '../app/subscribe-to-waitlist';
import { CosmosWaitlistRepository, openWaitlistContainer } from '../infra/cosmos-waitlist-repo';
import { waitlistClients } from '../infra/waitlist-clients';

let repository: CosmosWaitlistRepository | undefined;

/** POST /api/waitlist takes only a model ID. Identity comes from Auth0. */
export const waitlistHttp = requireRole('student')(async (
  request,
  context,
  user,
  correlationId
) => {
  const body = await request.json().catch(() => null);
  const modelId = body && typeof body === 'object' && 'modelId' in body ? body.modelId : null;
  if (typeof modelId !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(modelId))
    return { status: 400, jsonBody: { error: 'Provide a valid modelId' } };
  try {
    return await subscribeToWaitlist(
      {
        ...waitlistClients(request.headers.get('authorization')!, user.subject, correlationId),
        repository: () => (repository ??= new CosmosWaitlistRepository(openWaitlistContainer())),
      },
      user.subject,
      modelId
    );
  } catch {
    context.error({ event: 'waitlist_unavailable', correlationId });
    return { status: 503, jsonBody: { error: 'Waitlist temporarily unavailable' } };
  }
});

export const loanEventHttp = requireServiceKey(async () => ({
  status: 501,
  jsonBody: { error: 'Loan notifications are not available yet' },
}));

app.http('subscribeToWaitlist', {
  methods: ['POST'],
  route: 'waitlist',
  authLevel: 'anonymous',
  handler: waitlistHttp,
});

for (const event of ['collected', 'returned']) {
  app.http('loan_' + event, {
    methods: ['POST'],
    route: 'internal/events/' + event,
    authLevel: 'anonymous',
    handler: loanEventHttp,
  });
}
