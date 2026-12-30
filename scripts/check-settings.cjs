// Consume the Azure CLI output in memory. Report only known setting names.
const { readFileSync } = require('node:fs');
let settings;
try {
  settings = new Map(JSON.parse(readFileSync(0, 'utf8')).map(({ name, value }) => [name, value]));
} catch {
  console.error('Cannot read Function App settings');
  process.exit(1);
}

const required = [
  'AUTH0_DOMAIN', 'AUTH0_AUDIENCE', 'AUTH0_M2M_CLIENT_ID', 'AUTH0_M2M_CLIENT_SECRET',
  'COSMOS_ENDPOINT', 'COSMOS_KEY', 'INTERNAL_SERVICE_KEY', 'CATALOGUE_SERVICE_URL',
  'EMAIL_PROVIDER', 'RESEND_API_KEY', 'RESEND_FROM_EMAIL',
];
const invalid = required.filter(name => !settings.get(name)?.trim());
if ((settings.get('COSMOS_DATABASE_NAME') || settings.get('COSMOS_DATABASE_ID')) !== 'NotificationDB') {
  invalid.push('COSMOS_DATABASE_NAME');
}
if (settings.get('EMAIL_PROVIDER') !== 'resend') invalid.push('EMAIL_PROVIDER');
if (!settings.get('CATALOGUE_SERVICE_URL')?.startsWith('https://')) invalid.push('CATALOGUE_SERVICE_URL');
if (invalid.length) {
  console.error('Missing or invalid app settings:', ...new Set(invalid));
  process.exitCode = 1;
}
