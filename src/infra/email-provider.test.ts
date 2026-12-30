import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { EmailDeliveryError } from '../domain/email-provider';
import { createEmailProvider, FakeEmailProvider, ResendEmailProvider } from './email-provider';

const message = {
  to: 'student@example.org',
  subject: 'Return confirmed',
  html: '<p>Returned</p>',
  text: 'Returned',
  idempotencyKey: 'return/one',
};
const env = {
  EMAIL_PROVIDER: 'resend',
  RESEND_API_KEY: 'test-only',
  RESEND_FROM_EMAIL: 'loans@example.org',
};
const http = vi.fn();
beforeEach(() => vi.stubGlobal('fetch', http));
afterEach(() => {
  vi.unstubAllGlobals();
  http.mockReset();
});

it('posts both formats to Resend with a stable key and no credentials in the body', async () => {
  http.mockResolvedValueOnce(Response.json({ id: 'job-1' }));
  expect(await createEmailProvider(env).send(message)).toEqual({ id: 'job-1' });
  const [url, opts] = http.mock.calls[0];
  expect(url).toBe('https://api.resend.com/emails');
  expect(opts).toMatchObject({
    method: 'POST',
    redirect: 'error',
    headers: {
      Authorization: 'Bearer test-only',
      'Content-Type': 'application/json',
      'Idempotency-Key': 'return/one',
    },
  });
  expect(opts.signal).toBeInstanceOf(AbortSignal);
  expect(JSON.parse(opts.body)).toEqual({
    from: 'CampusKit <loans@example.org>',
    to: [message.to],
    subject: message.subject,
    html: message.html,
    text: message.text,
  });
});
it.each([
  {},
  { ...env, EMAIL_PROVIDER: 'other' },
  { ...env, RESEND_API_KEY: '' },
  { ...env, RESEND_FROM_EMAIL: '' },
])('requires explicit valid configuration %#', config => {
  expect(() => createEmailProvider(config)).toThrow();
  expect(http).not.toHaveBeenCalled();
});
it.each([
  { to: 'a@example.org,b@example.org' },
  { subject: 'X\r\nBcc: other' },
  { idempotencyKey: 'x'.repeat(257) },
  { html: '' },
])('rejects invalid messages before sending %#', async patch => {
  await expect(createEmailProvider(env).send({ ...message, ...patch })).rejects.toMatchObject({
    retryable: false,
  });
  expect(http).not.toHaveBeenCalled();
});
it.each([400, 401, 403, 422, 429, 500, 503])(
  'handles HTTP %i without exposing the response',
  async status => {
    http.mockResolvedValueOnce(new Response('private', { status }));
    await expect(createEmailProvider(env).send(message)).rejects.toMatchObject({
      message: 'Email submission failed',
      status,
      retryable: status >= 500 || status === 429,
    });
    expect(http).toHaveBeenCalledTimes(1);
  }
);
it('does not report success for a timeout or missing message ID', async () => {
  http.mockRejectedValueOnce(new Error('private')).mockResolvedValueOnce(Response.json({}));
  const provider = new ResendEmailProvider('offline', 'loans@example.org');
  for (let i = 0; i < 2; i++)
    await expect(provider.send(message)).rejects.toMatchObject({
      message: 'Email submission failed',
      retryable: true,
    });
});
it('simulates repeats and conflicts without external requests', async () => {
  const provider = createEmailProvider({ EMAIL_PROVIDER: 'fake' });
  expect(provider).toBeInstanceOf(FakeEmailProvider);
  const first = await provider.send(message);
  expect(await provider.send(message)).toEqual(first);
  await expect(provider.send({ ...message, to: 'other@example.org' })).rejects.toMatchObject({
    status: 409,
  });
  expect((provider as FakeEmailProvider).messages).toEqual([message]);
  expect(http).not.toHaveBeenCalled();
});
it('simulates an outage for future event handler tests', async () => {
  const provider = new FakeEmailProvider(new EmailDeliveryError(true, 503));
  await expect(provider.send(message)).rejects.toMatchObject({ status: 503 });
  expect(provider.messages).toHaveLength(0);
  expect(http).not.toHaveBeenCalled();
});
