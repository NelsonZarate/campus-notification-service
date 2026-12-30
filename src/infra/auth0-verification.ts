export class VerificationConfigError extends Error {}
let cached: { token: string; until: number; client: string; origin: string } | undefined;

/** Request a verification job using the server's confidential Auth0 application. */
export async function queueVerification(subject: string) {
  const {
    AUTH0_DOMAIN,
    AUTH0_M2M_CLIENT_ID: client,
    AUTH0_M2M_CLIENT_SECRET: secret,
  } = process.env;
  const domain = AUTH0_DOMAIN?.trim();
  if (!domain || !/^[a-z0-9.-]+$/i.test(domain) || !client || !secret)
    throw new VerificationConfigError('Verification unavailable');
  const origin = 'https://' + domain;
  const audience = origin + '/api/v2/';
  const post = (url: string, data: object, bearer?: string) =>
    fetch(url, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(6000),
      headers: {
        'Content-Type': 'application/json',
        ...(bearer ? { Authorization: 'Bearer ' + bearer } : {}),
      },
      body: JSON.stringify(data),
    });
  if (
    !cached ||
    cached.until <= Date.now() ||
    cached.client !== client ||
    cached.origin !== origin
  ) {
    const response = await post(origin + '/oauth/token', {
      client_id: client,
      client_secret: secret,
      audience,
      grant_type: 'client_credentials',
      scope: 'update:users',
    });
    if (!response.ok) throw Error('Management API unavailable');
    const data = await response.json();
    if (typeof data.access_token !== 'string' || !data.access_token) throw Error('Missing token');
    cached = {
      client,
      origin,
      token: data.access_token,
      until: Date.now() + Math.max(0, Number(data.expires_in || 0) - 60) * 1000,
    };
  }
  const response = await post(
    audience + 'jobs/verification-email',
    { user_id: subject },
    cached.token
  );
  if (response.status === 401) cached = undefined;
  if (response.status === 429) return 'limited';
  if (!response.ok || !(await response.json()).id) throw Error('Verification request failed');
  return 'queued';
}
