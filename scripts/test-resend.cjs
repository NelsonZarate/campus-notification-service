// Explicit, single-recipient smoke test. Never run as part of CI or npm test.
const { createHash } = require('node:crypto');
const { renderEmail } = require('../dist/src/app/email-templates.js');
const { createEmailProvider } = require('../dist/src/infra/email-provider.js');

async function main() {
  const to = process.env.RESEND_TEST_TO?.trim();
  if (process.argv[2] !== '--send' || !to || !/^[^\s,;<>@]+@[^\s,;<>@]+\.[^\s,;<>@]+$/.test(to)) {
    throw Error('Set RESEND_TEST_TO to your own inbox and pass --send');
  }
  const { Values } = require('../local.settings.json');
  const provider = createEmailProvider({ ...Values, EMAIL_PROVIDER: 'resend' });
  const key = createHash('sha256')
    .update(JSON.stringify([Values.RESEND_FROM_EMAIL, to]))
    .digest('hex');
  const email = renderEmail({
    type: 'WAITLIST_AVAILABLE',
    model: 'Canon EOS R6 (demo)',
    to,
    idempotencyKey: 'campuskit/test-433/v1/' + key,
  });
  const note = 'Delivery test only. This example does not reflect live stock. No action is needed.';
  const result = await provider.send({
    ...email,
    subject: '[Test 4.3.3] ' + email.subject,
    text: note + '\n\n' + email.text,
    html: email.html.replace('</h1>', '</h1><p><strong>' + note + '</strong></p>'),
  });
  console.log('Resend accepted the test. Message ID:', result.id);
}

main().catch(error => {
  console.error(
    'Test failed.',
    error.status ? 'HTTP ' + error.status : 'Check settings, recipient, --send and network access.'
  );
  process.exitCode = 1;
});
