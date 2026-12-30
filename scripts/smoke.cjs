// Anonymous probes must never create a subscription or send an email.
const base = new URL(process.env.APP_URL);
if (base.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(base.hostname)) {
  throw new Error('Expected an HTTPS deployment URL');
}

async function check(path, scheme) {
  const method = scheme ? 'POST' : 'GET';
  const correlation = crypto.randomUUID();
  for (let attempt = 1; attempt <= 8; attempt++) {
    const response = await fetch(new URL('/api/' + path, base), {
      method,
      headers: { 'x-correlation-id': correlation },
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    }).catch(() => null);
    const status = response?.status;
    if (status === (scheme ? 401 : 200)) {
      const body = await response.json();
      const valid = scheme
        ? body.error === 'Unauthorised' &&
          response.headers.get('www-authenticate') === scheme &&
          response.headers.get('x-correlation-id') === correlation
        : body.service === 'campus-notification-service' && body.status === 'ok';
      if (!valid) throw new Error('Unexpected response for ' + path);
      console.log(method, path, status, 'passed');
      return;
    }
    const transient = !response || status === 404 || status === 429 || status >= 500;
    if (!transient || attempt === 8) {
      throw new Error(method + ' ' + path + ' failed: ' + (status ?? 'network error'));
    }
    await new Promise(resolve => setTimeout(resolve, 5000));
  }
}

async function main() {
  await check('health');
  await check('waitlist', 'Bearer');
  await check('account/verification-email', 'Bearer');
  await check('internal/events/collected', 'ServiceKey');
  await check('internal/events/returned', 'ServiceKey');
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
