import { app } from '@azure/functions';
import { requireRole, requireServiceKey } from '../middleware/guards';

// Tasks 4.2 and 4.4 will replace these responses. Never acknowledge unsaved work.
export const waitlistHttp = requireRole('student')(() => ({
  status: 501,
  jsonBody: { error: 'Waitlist subscriptions are not available yet' },
}));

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
