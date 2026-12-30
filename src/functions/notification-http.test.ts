import { HttpRequest, HttpResponse, InvocationContext, type HttpHandler } from '@azure/functions';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { requireRole, requireServiceKey } from '../middleware/guards';
import { createVerifier, type VerifyAccessToken } from '../middleware/verify-access-token';
import { waitlistHttp } from './notification-http';
import { createLoanEventHandler } from './loan-event-http';

// Use real signature and claim checks with local public keys in place of the network resolver.
const local = vi.hoisted(() => ({ verify: vi.fn<VerifyAccessToken>() }));
vi.mock('../middleware/verify-access-token', async importOriginal => {
  const actual = await importOriginal<typeof import('../middleware/verify-access-token')>();
  return {
    ...actual,
    createVerifier: (...args: Parameters<typeof createVerifier>) =>
      args.length ? actual.createVerifier(...args) : local.verify,
  };
});

const env = {
  AUTH0_DOMAIN: 'tenant.example.org',
  AUTH0_AUDIENCE: 'https://api.campus-device-loan',
};
const claim = env.AUTH0_AUDIENCE + '/roles';
const secret = 'offline-test-key';
let sign: (claims?: Record<string, unknown>, wrongKey?: boolean) => Promise<string>;

beforeAll(async () => {
  const { SignJWT, generateKeyPair, exportJWK, createLocalJWKSet } = await import('jose');
  const pair = await generateKeyPair('RS256');
  const other = await generateKeyPair('RS256');
  const jwks = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: 'test' }] });
  local.verify.mockImplementation(createVerifier(env, jwks));
  sign = async (claims = {}, wrongKey = false) => {
    const jwt = await new SignJWT({
      sub: 'auth0|student1',
      iss: 'https://tenant.example.org/',
      aud: env.AUTH0_AUDIENCE,
      exp: Math.floor(Date.now() / 1000) + 300,
      [claim]: ['student'],
      ...claims,
    })
      .setProtectedHeader({ alg: 'RS256', kid: 'test' })
      .sign(wrongKey ? other.privateKey : pair.privateKey);
    return 'Bearer ' + jwt;
  };
});
afterEach(() => vi.unstubAllEnvs());

async function post(handler: HttpHandler, headers: Record<string, string> = {}, path = 'waitlist') {
  const req = new HttpRequest({
    method: 'POST',
    url: 'http://localhost:7073/api/' + path,
    headers: { 'x-correlation-id': 'demo', 'x-role': 'student', ...headers },
    body: { string: '{"studentId":"spoof","roles":["student"]}' },
  });
  const result = await handler(req, new InvocationContext({ logHandler: () => {} }));
  const response = new HttpResponse(result);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(response.headers.get('x-correlation-id')).toBe('demo');
  return response;
}

it.each(['', 'Basic abc', 'Bearer invalid'])(
  'rejects invalid credentials (%s) even with a service key',
  async authorization => {
    vi.stubEnv('INTERNAL_SERVICE_KEY', secret);
    const response = await post(waitlistHttp, { authorization, 'x-service-key': secret });
    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toBe('Bearer');
  }
);
it.each([
  { iss: 'https://other.example.org/' },
  { aud: 'another API' },
  { exp: 1 },
  { exp: undefined },
  { sub: ' ' },
  { nbf: 4102444800 },
])('rejects invalid JWT claims %j', async claims => {
  expect((await post(waitlistHttp, { authorization: await sign(claims) })).status).toBe(401);
});
it('rejects a signature from an unexpected key', async () => {
  expect((await post(waitlistHttp, { authorization: await sign({}, true) })).status).toBe(401);
});
it.each([['staff'], [], undefined, 'student'].map(roles => ({ roles })))(
  'requires the student role in the configured claim: $roles',
  async ({ roles }) => {
    const authorization = await sign({ [claim]: roles, roles: ['student'] });
    expect((await post(waitlistHttp, { authorization })).status).toBe(403);
  }
);
it('authorises a student and rejects missing modelId', async () => {
  const authorization = await sign();
  expect((await post(waitlistHttp, { authorization })).status).toBe(400);
  const handler = vi.fn(() => ({ status: 204 }));
  await post(requireRole('student')(handler), { authorization });
  expect(handler).toHaveBeenCalledExactlyOnceWith(
    expect.anything(),
    expect.anything(),
    {
      subject: 'auth0|student1',
      roles: ['student'],
    },
    'demo'
  );
});
it('fails closed if the verifier is unavailable', async () => {
  local.verify.mockRejectedValueOnce(new Error('private details'));
  const response = await post(waitlistHttp);
  expect(response.status).toBe(503);
  expect(await response.text()).not.toContain('private');
});

for (const event of ['collected', 'returned'] as const) {
  const loanEventHttp = createLoanEventHandler(event);
  const path = 'internal/events/' + event;
  it.each([undefined, '', 'wrong', 'offline-test-keX'])(
    event + ' rejects missing or invalid keys %# even with a JWT',
    async key => {
      vi.stubEnv('INTERNAL_SERVICE_KEY', secret);
      const response = await post(
        loanEventHttp,
        { authorization: await sign(), ...(key === undefined ? {} : { 'x-service-key': key }) },
        path
      );
      expect(response.status).toBe(401);
      expect(response.headers.get('www-authenticate')).toBe('ServiceKey');
      expect(await response.text()).not.toContain(secret);
    }
  );
  it(event + ' checks the request body after authentication', async () => {
    vi.stubEnv('INTERNAL_SERVICE_KEY', secret);
    expect((await post(loanEventHttp, { 'x-service-key': secret }, path)).status).toBe(400);
  });
}
it.each([undefined, '', '  ', 'change-in-ci-or-tfvars'])(
  'never dispatches if the service key is unconfigured %#',
  async value => {
    vi.stubEnv('INTERNAL_SERVICE_KEY', value);
    const handler = vi.fn(async () => ({ status: 204 }));
    const response = await post(requireServiceKey(handler), { 'x-service-key': value || secret });
    expect(response.status).toBe(503);
    expect(handler).not.toHaveBeenCalled();
  }
);
