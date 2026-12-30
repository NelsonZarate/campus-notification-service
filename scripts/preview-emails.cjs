// Offline only. Use the same templates and fake transport as the service tests.
const { mkdirSync, writeFileSync } = require('node:fs');
const { renderEmail } = require('../dist/src/app/email-templates.js');
const { FakeEmailProvider } = require('../dist/src/infra/email-provider.js');

async function preview() {
  const provider = new FakeEmailProvider();
  const events = [
    {
      type: 'LOAN_PICKED_UP',
      assetTag: 'CAM-01',
      collectedAt: '2026-12-30T10:00:00Z',
      dueDate: '2027-01-01T09:00:00Z',
    },
    { type: 'LOAN_RETURNED', assetTag: 'CAM-01', returnedAt: '2026-12-31T14:00:00Z' },
    { type: 'WAITLIST_AVAILABLE', model: 'Canon EOS R6' },
  ];
  mkdirSync('dist/email-preview', { recursive: true });
  for (const event of events) {
    await provider.send(
      renderEmail({
        ...event,
        to: 'student@example.org',
        studentName: 'Alex',
        idempotencyKey: event.type,
      })
    );
  }
  for (const message of provider.messages) {
    const path = 'dist/email-preview/' + message.idempotencyKey;
    writeFileSync(path + '.html', message.html);
    writeFileSync(path + '.txt', message.text);
    console.log(path + ' (.html and .txt)');
  }
}
preview().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
