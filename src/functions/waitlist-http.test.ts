import { HttpRequest, HttpResponse, InvocationContext } from '@azure/functions';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { waitlistHttp } from './notification-http';

const subscribe = vi.hoisted(() => vi.fn());
vi.mock('../infra/cosmos-waitlist-repo', () => ({
  openWaitlistContainer: vi.fn(),
  CosmosWaitlistRepository: class {
    subscribe = subscribe;
  },
}));
vi.mock('../middleware/verify-access-token', () => ({
  createVerifier: () => async () => ({ subject: 's1', roles: ['student'] }),
}));

const http = vi.fn();
const profile = { sub: 's1', name: 'Student', email: 's@example.org', email_verified: true };
const modelId = 'eos-r6';
const stock = (availableUnits: number) => Response.json([{ modelId, availableUnits }]);
const saved = { id: 'one', modelId, status: 'waiting', createdAt: '2026-12-29T12:00:00Z' };

beforeEach(() => {
  vi.stubGlobal('fetch', http);
  vi.stubEnv('AUTH0_DOMAIN', 'tenant.example.org');
  vi.stubEnv('CATALOGUE_SERVICE_URL', 'https://catalogue.example.org');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

function post(
  string = JSON.stringify({ modelId, studentId: 'spoof', email: 'spoof@example.org' })
) {
  return waitlistHttp(
    new HttpRequest({
      method: 'POST',
      url: 'http://localhost/api/waitlist',
      headers: { authorization: 'Bearer test', 'x-correlation-id': 'trace' },
      body: { string },
    }),
    new InvocationContext({ logHandler: () => {} })
  );
}

it('uses Auth0 data, preserves queue position and omits personal details on repeat', async () => {
  for (const created of [true, false]) {
    http.mockResolvedValueOnce(stock(0)).mockResolvedValueOnce(Response.json(profile));
    subscribe.mockResolvedValueOnce({
      created,
      subscription: { ...saved, studentEmail: profile.email },
    });
    const result = await post();
    expect(result.status).toBe(created ? 201 : 200);
    expect(await new HttpResponse(result).json()).toEqual(saved);
    expect(subscribe).toHaveBeenLastCalledWith({
      studentId: 's1',
      studentName: 'Student',
      modelId,
      studentEmail: profile.email,
    });
  }
  expect(http.mock.calls[0][0].href).toBe(
    'https://catalogue.example.org/api/devices?modelId=eos-r6'
  );
  expect(http.mock.calls[0][1].headers['x-correlation-id']).toBe('trace');
  expect(http.mock.calls[1][0]).toBe('https://tenant.example.org/userinfo');
});

it.each(['{', '{}', '{"modelId":"../abc"}', '{"modelId":2}'])(
  'rejects invalid input %s',
  async body => {
    expect((await post(body)).status).toBe(400);
    expect(http).not.toHaveBeenCalled();
  }
);
it.each([
  [stock(1), 409],
  [new Response(null, { status: 404 }), 404],
  [new Response(null, { status: 500 }), 503],
  [Response.json([{ modelId }]), 503],
  [Response.json([{ modelId: 'other', availableUnits: 0 }]), 503],
] as const)(
  'checks the exact model and zero stock before saving (%#)',
  async (response, status) => {
    http.mockResolvedValueOnce(response);
    expect((await post()).status).toBe(status);
    expect(subscribe).not.toHaveBeenCalled();
  }
);
it.each([{ sub: 'other' }, { email_verified: false }, { email: '' }])(
  'rejects unsafe profiles %j',
  async patch => {
    http
      .mockResolvedValueOnce(stock(0))
      .mockResolvedValueOnce(Response.json({ ...profile, ...patch }));
    expect((await post()).status).toBe(403);
    expect(subscribe).not.toHaveBeenCalled();
  }
);
it('does not acknowledge failed writes', async () => {
  http.mockResolvedValueOnce(stock(0)).mockResolvedValueOnce(Response.json(profile));
  subscribe.mockRejectedValueOnce(new Error('private'));
  const result = await post();
  expect(result.status).toBe(503);
  expect(await new HttpResponse(result).text()).not.toContain('private');
});

it.each([
  [{ email_verified: false }, 'EMAIL_UNVERIFIED'],
  [{ email_verified: undefined }, 'EMAIL_UNAVAILABLE'],
  [{ sub: 'other' }, 'PROFILE_DENIED'],
])('distinguishes profile failures %j', async (patch, code) => {
  http
    .mockResolvedValueOnce(stock(0))
    .mockResolvedValueOnce(Response.json({ ...profile, ...patch }));
  const response = new HttpResponse(await post());
  expect(response.status).toBe(403);
  expect(await response.json()).toMatchObject({ code });
  expect(subscribe).not.toHaveBeenCalled();
});
