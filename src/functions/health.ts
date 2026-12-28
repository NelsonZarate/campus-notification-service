import { app } from '@azure/functions';

/** Check that the Functions host can serve requests without contacting Cosmos DB or Resend. */
app.http('notificationHealth', {
  methods: ['GET'],
  route: 'health',
  authLevel: 'anonymous',
  handler: async () => ({
    status: 200,
    jsonBody: { service: 'campus-notification-service', status: 'ok' },
  }),
});
