import { createHash } from 'node:crypto';
import { CosmosClient, type Container } from '@azure/cosmos';
import type { WaitlistSubscription } from '../domain/waitlist.model';
import type {
  IWaitlistRepository,
  StoredSubscription,
  WaitlistEntry,
} from '../domain/waitlist-repo';

type Document = Omit<WaitlistSubscription, 'etag'> & { _etag?: string };

function stored(doc?: Document): StoredSubscription {
  if (!doc?._etag?.trim() || doc._etag === '*') throw new Error('Missing subscription version');
  const {
    id,
    modelId,
    studentId,
    studentEmail,
    studentName,
    status,
    createdAt,
    notifiedAt,
    updatedAt,
  } = doc;
  return {
    id,
    modelId,
    studentId,
    studentEmail,
    studentName,
    status,
    createdAt,
    notifiedAt,
    updatedAt,
    etag: doc._etag,
  };
}

function hasCode(error: unknown, code: number) {
  return !!error && typeof error === 'object' && 'code' in error && Number(error.code) === code;
}

/** Store subscriptions in NotificationDB, partitioned by modelId. */
export class CosmosWaitlistRepository implements IWaitlistRepository {
  constructor(private readonly container: Container) {}

  /** Cosmos enforces uniqueness of the deterministic ID within the model partition. */
  async subscribe({ studentId, modelId, studentEmail, studentName }: WaitlistEntry) {
    if (!studentId.trim() || !modelId.trim() || !studentEmail.trim())
      throw new Error('Missing waitlist details');
    const id = createHash('sha256')
      .update(JSON.stringify([modelId, studentId]))
      .digest('hex');
    const now = new Date().toISOString();
    const entry: Document = {
      id,
      modelId,
      studentId,
      studentEmail,
      studentName,
      status: 'waiting',
      createdAt: now,
      updatedAt: now,
      notifiedAt: null,
    };
    try {
      const result = await this.container.items.create(entry);
      return { subscription: stored(result.resource), created: true };
    } catch (error) {
      if (!hasCode(error, 409)) throw error;
    }

    const item = this.container.item(id, modelId);
    const current = stored((await item.read<Document>()).resource);
    if (current.studentId !== studentId || current.modelId !== modelId)
      throw new Error('Subscription owner mismatch');
    if (current.status === 'waiting') return { subscription: current, created: false };

    // Rejoin a closed queue entry only if another request has not already changed it.
    try {
      const result = await item.replace(entry, {
        accessCondition: { type: 'IfMatch', condition: current.etag },
      });
      return { subscription: stored(result.resource), created: true };
    } catch (error) {
      if (!hasCode(error, 412)) throw error;
      const latest = stored((await item.read<Document>()).resource);
      if (
        latest.status !== 'waiting' ||
        latest.studentId !== studentId ||
        latest.modelId !== modelId
      )
        throw error;
      return { subscription: latest, created: false };
    }
  }

  /** A concurrent completion is safe. Never overwrite a later subscription. */
  async markNotified({ etag, ...entry }: StoredSubscription): Promise<void> {
    if (entry.status !== 'waiting' || !etag.trim() || etag.trim() === '*')
      throw new Error('Invalid waiting entry');
    const item = this.container.item(entry.id, entry.modelId);
    const now = new Date().toISOString();
    try {
      await item.replace(
        { ...entry, status: 'notified', notifiedAt: now, updatedAt: now },
        { accessCondition: { type: 'IfMatch', condition: etag } }
      );
    } catch (error) {
      if (!hasCode(error, 412)) throw error;
      const latest = stored((await item.read<Document>()).resource);
      if (
        latest.status !== 'notified' ||
        latest.createdAt !== entry.createdAt ||
        latest.studentId !== entry.studentId ||
        latest.modelId !== entry.modelId
      )
        throw error;
    }
  }

  /** Only waiting students in the specified partition can receive availability alerts. */
  async listWaiting(modelId: string) {
    const { resources } = await this.container.items
      .query<Document>(
        {
          query:
            "SELECT * FROM c WHERE c.modelId = @modelId AND c.status = 'waiting' ORDER BY c.createdAt",
          parameters: [{ name: '@modelId', value: modelId }],
        },
        { partitionKey: modelId }
      )
      .fetchAll();
    return resources.map(stored);
  }
}

/** Open the existing Terraform container. Never provision resources at runtime. */
export function openWaitlistContainer(env = process.env): Container {
  const {
    COSMOS_ENDPOINT: endpoint,
    COSMOS_KEY: key,
    COSMOS_DATABASE_NAME,
    COSMOS_DATABASE_ID,
  } = env;
  if (!endpoint || !key || (COSMOS_DATABASE_NAME || COSMOS_DATABASE_ID) !== 'NotificationDB')
    throw new Error('Invalid NotificationDB configuration');
  return new CosmosClient({ endpoint, key })
    .database('NotificationDB')
    .container('WaitlistSubscriptions');
}
