import type { WaitlistSubscription } from './waitlist.model';

/** Details supplied by the subscription use case after authentication. */
export type WaitlistEntry = Pick<
  WaitlistSubscription,
  'studentId' | 'modelId' | 'studentEmail' | 'studentName'
>;

/** A stored subscription includes its current version for conditional writes. */
export type StoredSubscription = WaitlistSubscription & { etag: string };

/** Notification owns a single subscription per student and device model. */
export interface IWaitlistRepository {
  /** Join the queue or return the existing active entry without changing its position. */
  subscribe(entry: WaitlistEntry): Promise<{ subscription: StoredSubscription; created: boolean }>;
  /** Read only active subscriptions for the returned model. */
  listWaiting(modelId: string): Promise<StoredSubscription[]>;
  /** Complete only the version whose email was accepted. */
  markNotified(entry: StoredSubscription): Promise<void>;
}
