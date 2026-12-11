/**
 * Lifecycle status of a student's waitlist subscription.
 */
export type WaitlistStatus = 'waiting' | 'notified' | 'fulfilled' | 'cancelled';

/**
 * Domain entity representing a student's request to be notified
 * when a specific device model becomes available again.
 */
export interface WaitlistSubscription {
  /** Unique identifier of the waitlist subscription. */
  id: string;
  /** Identifier of the device model the student is waiting for. */
  modelId: string;
  /** Unique subject identifier of the subscribing student. */
  studentId: string;
  /** Student email address used for availability alerts. */
  studentEmail: string;
  /** Student display name used to personalize notifications. */
  studentName: string;
  /** Current lifecycle status of the subscription. */
  status: WaitlistStatus;
  /** ISO 8601 timestamp when the subscription was created. */
  createdAt: string;
  /** ISO 8601 timestamp when the student was last notified, or `null` if not yet notified. */
  notifiedAt: string | null;
  /** ISO 8601 timestamp of the last update. */
  updatedAt: string;
  /** Optimistic concurrency token mapped by the persistence adapter. */
  etag?: string;
}