import { HttpRequest, InvocationContext } from '@azure/functions';
import { vi, it, expect, afterEach } from 'vitest';
import { verificationHttp } from './verification-http';
vi.mock('../middleware/verify-access-token', () => ({
  createVerifier: () => async (value: string | null) =>
    value ? { subject: value, roles: [] } : null,
}));
const http = vi.fn();
function send(id: string, secret = 'offline') {
  vi.stubGlobal('fetch', http);
  vi.stubEnv('AUTH0_DOMAIN', 'test.example.org');
  vi.stubEnv('AUTH0_M2M_CLIENT_ID', 'test');
  vi.stubEnv('AUTH0_M2M_CLIENT_SECRET', secret);
  return verificationHttp(
    new HttpRequest({
      method: 'POST',
      url: 'http://localhost/api/account/verification-email',
      headers: { authorization: id },
      body: { string: '{"user_id":"auth0|other"}' },
    }),
    new InvocationContext({ logHandler: () => {} })
  );
}
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  http.mockReset();
});
it('only queues for the current subject and throttles repeats', async () => {
  http
    .mockResolvedValueOnce(Response.json({ sub: 'auth0|one', email_verified: false }))
    .mockResolvedValueOnce(Response.json({ access_token: 'test' }))
    .mockResolvedValueOnce(Response.json({ id: 'job' }));
  expect((await send('auth0|one')).status).toBe(202);
  expect(http.mock.calls[2][0]).toBe('https://test.example.org/api/v2/jobs/verification-email');
  expect(JSON.parse(http.mock.calls[2][1].body)).toEqual({ user_id: 'auth0|one' });
  expect((await send('auth0|one')).status).toBe(429);
  expect(http).toHaveBeenCalledTimes(3);
});
it('blocks missing tokens and external accounts', async () => {
  expect((await send('')).status).toBe(401);
  expect((await send('google|test')).status).toBe(403);
  expect(http).not.toHaveBeenCalled();
});
it('does not send for verified accounts', async () => {
  http.mockResolvedValueOnce(
    Response.json({ sub: 'auth0|two', email: 'student@example.org', email_verified: true })
  );
  expect((await send('auth0|two')).status).toBe(200);
  expect(http).toHaveBeenCalledTimes(1);
});
it('does not acknowledge a provider failure', async () => {
  http
    .mockResolvedValueOnce(Response.json({ sub: 'auth0|three', email_verified: false }))
    .mockResolvedValueOnce(new Response(null, { status: 403 }));
  expect((await send('auth0|three')).status).toBe(503);
});
it('reports missing management credentials before requesting an email', async () => {
  for (let i = 0; i < 2; i++) {
    http.mockResolvedValueOnce(Response.json({ sub: 'auth0|missing', email_verified: false }));
    expect(await send('auth0|missing', '')).toMatchObject({
      status: 503,
      jsonBody: { code: 'VERIFICATION_NOT_CONFIGURED' },
    });
  }
  expect(http).toHaveBeenCalledTimes(2);
});
