import { HttpRequest, HttpResponse, InvocationContext } from '@azure/functions';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { StoredSubscription } from '../domain/waitlist-repo';
import { FakeEmailProvider } from '../infra/email-provider';
import { createLoanEventHandler } from './loan-event-http';

const borrower = {
  loanId: 'loan-1',
  assetTag: 'CAM-01',
  studentEmail: 'student@example.org',
  studentName: 'Alex',
};
const collection = {
  ...borrower,
  collectedAt: '2026-12-29T10:00:00Z',
  dueDate: '2026-12-31T09:00:00Z',
};
const returned = {
  ...borrower,
  modelId: 'eos-r6',
  model: 'Canon EOS R6',
  returnedAt: '2026-12-30T12:00:00Z',
  releasePending: false,
};
function waiting(id: string): StoredSubscription {
  return {
    id,
    studentId: id,
    studentName: id,
    studentEmail: id + '@example.org',
    modelId: 'eos-r6',
    etag: 'v1',
    status: 'waiting',
    notifiedAt: null,
    createdAt: '2026-12-30T09:00:00Z',
    updatedAt: '2026-12-30T09:00:00Z',
  };
}
function setup(preview = false) {
  const email = new FakeEmailProvider();
  const entries = [waiting('a'), waiting('b')];
  const repo = {
    listWaiting: vi.fn(async () => entries),
    markNotified: vi.fn(async (entry: StoredSubscription) => {
      entry.status = 'notified';
    }),
  };
  const waitlist = vi.fn(() => repo);
  async function post(kind: 'collected' | 'returned', data: unknown) {
    const handler = createLoanEventHandler(kind, () => ({ email, waitlist, preview }));
    const request = new HttpRequest({
      method: 'POST',
      url: 'http://localhost/api/internal/events/' + kind,
      headers: { 'x-service-key': 'offline', 'x-correlation-id': 'demo' },
      body: { string: JSON.stringify(data) },
    });
    const result = new HttpResponse(
      await handler(request, new InvocationContext({ logHandler: () => {} }))
    );
    expect(result.headers.get('x-correlation-id')).toBe('demo');
    const body = await result.json();
    expect(JSON.stringify(body)).not.toContain('@');
    return { status: result.status, body };
  }
  return { email, entries, repo, waitlist, post };
}
beforeEach(() => {
  vi.stubEnv('INTERNAL_SERVICE_KEY', 'offline');
});
afterEach(() => vi.unstubAllEnvs());

it('confirms collection with the original due date and deduplicates replay', async () => {
  const { post, email, waitlist } = setup();
  for (let i = 0; i < 2; i++) expect((await post('collected', collection)).status).toBe(200);
  expect(email.messages).toHaveLength(1);
  expect(email.messages[0]).toMatchObject({
    to: borrower.studentEmail,
    text: expect.stringContaining('31 December 2026'),
  });
  expect(waitlist).not.toHaveBeenCalled();
});
it('confirms a return and alerts only eligible students once', async () => {
  const { post, entries, repo, email } = setup();
  entries.push(
    { ...waiting('other'), modelId: 'ipad' },
    { ...waiting('later'), createdAt: '2026-12-31T00:00:00Z' },
    { ...waiting('old'), status: 'notified' }
  );
  expect(await post('returned', returned)).toMatchObject({
    status: 200,
    body: { alertsAccepted: 2, borrowerAccepted: true, failed: 0 },
  });
  expect(repo.listWaiting).toHaveBeenCalledWith('eos-r6');
  expect(email.messages.map(m => m.to)).toEqual([
    borrower.studentEmail,
    'a@example.org',
    'b@example.org',
  ]);
  expect(email.messages[0].subject).toContain('Return confirmed');
  expect(email.messages[1].html).toContain('Canon EOS R6');
  expect((await post('returned', returned)).status).toBe(200);
  expect(email.messages).toHaveLength(3);
  expect(repo.markNotified).toHaveBeenCalledTimes(2);
});
it('sends only the receipt for an empty queue', async () => {
  const { post, email, entries } = setup();
  entries.length = 0;
  expect((await post('returned', returned)).status).toBe(200);
  expect(email.messages).toHaveLength(1);
});
it('continues past one failed alert and retries only outstanding work', async () => {
  const { post, email, entries } = setup();
  const send = email.send.bind(email);
  vi.spyOn(email, 'send').mockImplementationOnce(send).mockRejectedValueOnce(Error('offline'));
  expect(await post('returned', returned)).toMatchObject({
    status: 503,
    body: { failed: 1, alertsAccepted: 1 },
  });
  expect(entries.map(e => e.status)).toEqual(['waiting', 'notified']);
  expect((await post('returned', returned)).status).toBe(200);
  expect(email.messages).toHaveLength(3);
  expect(entries.every(e => e.status === 'notified')).toBe(true);
});
it('still alerts the queue when the borrower email fails', async () => {
  const { post, email } = setup();
  vi.spyOn(email, 'send').mockRejectedValueOnce(Error());
  expect(await post('returned', returned)).toMatchObject({
    status: 503,
    body: { borrowerAccepted: false, alertsAccepted: 2 },
  });
});
it('reuses the alert key after a database write failure even for another return', async () => {
  const { post, repo, email } = setup();
  repo.markNotified.mockRejectedValueOnce(Error());
  expect((await post('returned', returned)).status).toBe(503);
  expect((await post('returned', { ...returned, loanId: 'loan-2' })).status).toBe(200);
  expect(email.messages.filter(m => m.to === 'a@example.org')).toHaveLength(1);
});
it('does not consume real subscriptions in preview mode', async () => {
  const { post, repo } = setup(true);
  expect(await post('returned', returned)).toMatchObject({
    status: 200,
    body: { preview: true, alertsAccepted: 2 },
  });
  expect(repo.markNotified).not.toHaveBeenCalled();
});
it('reports a query failure without exposing private data', async () => {
  const { post, repo } = setup();
  repo.listWaiting.mockRejectedValueOnce(Error('private@example.org'));
  expect((await post('returned', returned)).status).toBe(503);
});
it.each([
  { releasePending: true },
  { releasePending: undefined },
  { modelId: '' },
  { studentEmail: 'bad' },
  { returnedAt: 'invalid' },
])('rejects unsafe returns %# before sending', async patch => {
  const { post, email, waitlist } = setup();
  expect((await post('returned', { ...returned, ...patch })).status).toBe(400);
  expect(email.messages).toHaveLength(0);
  expect(waitlist).not.toHaveBeenCalled();
});
it('rejects collection without a valid deadline', async () => {
  const { post, email } = setup();
  expect((await post('collected', { ...collection, dueDate: '' })).status).toBe(400);
  expect(email.messages).toHaveLength(0);
});
