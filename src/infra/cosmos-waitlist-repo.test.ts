import type { Container } from '@azure/cosmos';
import { expect, it, vi } from 'vitest';
import type { WaitlistSubscription } from '../domain/waitlist.model';
import { CosmosWaitlistRepository, openWaitlistContainer } from './cosmos-waitlist-repo';

const entry = {
  modelId: 'eos-r6',
  studentId: 'auth0|a',
  studentName: 'Test',
  studentEmail: 'a@example.org',
};
type Doc = WaitlistSubscription & { _etag: string };

/** Model Cosmos create-only writes and If-Match updates without contacting Azure. */
function setup() {
  const docs = new Map<string, Doc>();
  const create = vi.fn(async (doc: WaitlistSubscription) => {
    if (docs.has(doc.id)) throw { code: 409 };
    const resource = { ...doc, _etag: 'v1' };
    docs.set(doc.id, resource);
    return { resource };
  });
  const replace = vi.fn(
    async (doc: WaitlistSubscription, options: { accessCondition: { condition: string } }) => {
      if (docs.get(doc.id)?._etag !== options.accessCondition.condition) throw { code: 412 };
      const resource = { ...doc, _etag: 'v3' };
      docs.set(doc.id, resource);
      return { resource };
    }
  );
  const item = vi.fn((id: string, partition: string) => ({
    read: async () => ({
      resource: docs.get(id)?.modelId === partition ? docs.get(id) : undefined,
    }),
    replace,
  }));
  const query = vi.fn(() => ({ fetchAll: async () => ({ resources: [...docs.values()] }) }));
  const repo = new CosmosWaitlistRepository({
    items: { create, query },
    item,
  } as unknown as Container);
  return { repo, docs, create, replace, item, query };
}

it('creates one waiting entry without storing SDK fields from the caller', async () => {
  const { repo, create } = setup();
  const result = await repo.subscribe({ ...entry, ...{ etag: 'client', id: 'client' } });
  expect(result.created).toBe(true);
  expect(result.subscription).toMatchObject({
    ...entry,
    etag: 'v1',
    status: 'waiting',
    notifiedAt: null,
  });
  expect(result.subscription.id).toMatch(/^[a-f0-9]{64}$/);
  expect(create.mock.calls[0][0]).not.toHaveProperty('etag');
  expect(result.subscription).not.toHaveProperty('_etag');
});

it('keeps the original details and timestamp on repeated requests', async () => {
  const { repo, item, replace } = setup();
  const first = await repo.subscribe(entry);
  const retry = await repo.subscribe({ ...entry, studentEmail: 'other@example.org' });
  expect(retry).toEqual({ created: false, subscription: first.subscription });
  expect(item).toHaveBeenCalledWith(first.subscription.id, entry.modelId);
  expect(replace).not.toHaveBeenCalled();
});

it('accepts only one concurrent subscription for a student and model', async () => {
  const { repo, docs } = setup();
  const pair = await Promise.all([repo.subscribe(entry), repo.subscribe(entry)]);
  expect(pair.filter(r => r.created)).toHaveLength(1);
  expect(pair[0].subscription.id).toEqual(pair[1].subscription.id);
  expect(docs.size).toBe(1);
});

it('separates other students and other models', async () => {
  const { repo, docs } = setup();
  await repo.subscribe(entry);
  await repo.subscribe({ ...entry, studentId: 'auth0|b' });
  await repo.subscribe({ ...entry, modelId: 'ipad-air' });
  expect(docs.size).toBe(3);
});

it.each(['notified', 'cancelled', 'fulfilled'] as const)(
  'conditionally reopens a %s entry once',
  async status => {
    const { repo, docs, replace } = setup();
    const { subscription } = await repo.subscribe(entry);
    docs.set(subscription.id, {
      ...subscription,
      status,
      _etag: 'v2',
      notifiedAt: subscription.createdAt,
    });
    const pair = await Promise.all([repo.subscribe(entry), repo.subscribe(entry)]);
    expect(pair.filter(r => r.created)).toHaveLength(1);
    expect(pair[0].subscription).toEqual(pair[1].subscription);
    expect(pair[0].subscription).toMatchObject({ status: 'waiting', notifiedAt: null, etag: 'v3' });
    expect(replace).toHaveBeenCalledWith(expect.anything(), {
      accessCondition: { type: 'IfMatch', condition: 'v2' },
    });
    expect(docs.size).toBe(1);
  }
);

it('limits the waiting query to a single model partition', async () => {
  const { repo, query } = setup();
  const first = await repo.subscribe(entry);
  expect(await repo.listWaiting(entry.modelId)).toEqual([first.subscription]);
  expect(query).toHaveBeenCalledWith(
    {
      query: expect.stringContaining("c.modelId = @modelId AND c.status = 'waiting'"),
      parameters: [{ name: '@modelId', value: entry.modelId }],
    },
    { partitionKey: entry.modelId }
  );
});

it('does not interpret an outage as a duplicate', async () => {
  const { repo, create, item } = setup();
  create.mockRejectedValueOnce({ code: 503 });
  await expect(repo.subscribe(entry)).rejects.toMatchObject({ code: 503 });
  expect(item).not.toHaveBeenCalled();
});

it('rejects missing data before contacting Cosmos', async () => {
  const { repo, create } = setup();
  await expect(repo.subscribe({ ...entry, studentId: ' ' })).rejects.toThrow('Missing');
  expect(create).not.toHaveBeenCalled();
});

it('rejects another service database', () => {
  expect(() =>
    openWaitlistContainer({
      COSMOS_DATABASE_NAME: 'LoanDB',
      COSMOS_ENDPOINT: 'https://example.org',
      COSMOS_KEY: 'stub',
    })
  ).toThrow('Invalid NotificationDB');
});

it('records notification once with an ETag and tolerates a concurrent completion', async () => {
  const { repo, docs, item } = setup();
  const { subscription } = await repo.subscribe(entry);
  await Promise.all([repo.markNotified(subscription), repo.markNotified(subscription)]);
  expect(item).toHaveBeenCalledWith(subscription.id, entry.modelId);
  const doc = docs.get(subscription.id)!;
  expect(doc.status).toBe('notified');
  expect(doc.notifiedAt).toBeTruthy();
  expect(doc.updatedAt).toBe(doc.notifiedAt);
  expect(doc).not.toHaveProperty('etag');
});
it('does not overwrite a newer waiting entry after a stale send', async () => {
  const { repo, docs } = setup();
  const { subscription } = await repo.subscribe(entry);
  docs.get(subscription.id)!._etag = 'v2';
  await expect(repo.markNotified(subscription)).rejects.toMatchObject({ code: 412 });
  expect(docs.get(subscription.id)?.status).toBe('waiting');
});
