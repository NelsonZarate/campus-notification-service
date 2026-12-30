import { createHash } from 'node:crypto';
import type { IEmailProvider } from '../domain/email-provider';
import type { IWaitlistRepository } from '../domain/waitlist-repo';
import { renderEmail } from './email-templates';

interface Borrower {
  loanId: string;
  assetTag: string;
  studentEmail: string;
  studentName?: string;
}

/** Loan emits a return only after Catalogue has released the unit. */
export type LoanEvent = Borrower &
  (
    | { kind: 'collected'; collectedAt: string; dueDate: string }
    | {
        kind: 'returned';
        returnedAt: string;
        modelId: string;
        model?: string;
        releasePending: false;
      }
  );

export interface NotificationDependencies {
  email: IEmailProvider;
  waitlist: () => Pick<IWaitlistRepository, 'listWaiting' | 'markNotified'>;
  preview: boolean;
}

function key(...parts: string[]) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

/** Keep borrower and waiting-list delivery independent. Never acknowledge a failed write. */
export async function notifyLoan(event: LoanEvent, deps: NotificationDependencies) {
  const result = { borrowerAccepted: false, alertsAccepted: 0, failed: 0, preview: deps.preview };
  const recipient = {
    to: event.studentEmail,
    studentName: event.studentName,
    assetTag: event.assetTag,
    idempotencyKey: key(event.kind, event.loanId),
  };
  try {
    await deps.email.send(
      renderEmail(
        event.kind === 'collected'
          ? {
              ...recipient,
              type: 'LOAN_PICKED_UP',
              collectedAt: event.collectedAt,
              dueDate: event.dueDate,
            }
          : { ...recipient, type: 'LOAN_RETURNED', returnedAt: event.returnedAt }
      )
    );
    result.borrowerAccepted = true;
  } catch {
    result.failed++;
  }
  if (event.kind === 'collected') return result;

  const repo = deps.waitlist();
  const entries = await repo.listWaiting(event.modelId);
  for (const entry of entries) {
    // A replay must not consume a later sign-up for the same model.
    if (
      entry.status !== 'waiting' ||
      entry.modelId !== event.modelId ||
      !(Date.parse(entry.createdAt) <= Date.parse(event.returnedAt))
    )
      continue;
    try {
      await deps.email.send(
        renderEmail({
          type: 'WAITLIST_AVAILABLE',
          to: entry.studentEmail,
          studentName: entry.studentName,
          model: event.model ?? event.modelId,
          // Two simultaneous returns share the same key for the same queue entry.
          idempotencyKey: key('waiting', entry.id, entry.createdAt, entry.etag),
        })
      );
      if (!deps.preview) await repo.markNotified(entry);
      result.alertsAccepted++;
    } catch {
      result.failed++;
    }
  }
  return result;
}
