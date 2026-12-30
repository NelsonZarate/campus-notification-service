import type { IWaitlistRepository, WaitlistEntry } from '../domain/waitlist-repo';

export type ProfileFailure = 'PROFILE_DENIED' | 'EMAIL_UNAVAILABLE' | 'EMAIL_UNVERIFIED';

interface Dependencies {
  availableUnits(modelId: string): Promise<number | null>;
  profile(): Promise<Pick<WaitlistEntry, 'studentEmail' | 'studentName'> | ProfileFailure>;
  repository(): Pick<IWaitlistRepository, 'subscribe'>;
}

/** Subscribe the authenticated student only when Catalogue confirms zero stock. */
export async function subscribeToWaitlist(deps: Dependencies, studentId: string, modelId: string) {
  const count = await deps.availableUnits(modelId);
  if (count === null) return { status: 404, jsonBody: { error: 'Device model not found' } };
  if (count !== 0) return { status: 409, jsonBody: { error: 'Device available to book' } };
  const profile = await deps.profile();
  if (typeof profile === 'string')
    return { status: 403, jsonBody: { error: 'Profile check failed', code: profile } };
  const { subscription, created } = await deps
    .repository()
    .subscribe({ studentId, modelId, ...profile });
  const { id, status, createdAt } = subscription;
  return { status: created ? 201 : 200, jsonBody: { id, modelId, status, createdAt } };
}
