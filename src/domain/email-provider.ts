/** One transactional email. Reuse its opaque key only for retries of this exact message. */
export interface EmailMessage {
  readonly to: string;
  readonly subject: string;
  readonly html: string;
  readonly text: string;
  readonly idempotencyKey: string;
}

/** Acceptance by the provider does not prove inbox delivery. */
export interface IEmailProvider {
  send(message: EmailMessage): Promise<{ id: string }>;
}

/** Safe to report without disclosing recipient data, response bodies or credentials. */
export class EmailDeliveryError extends Error {
  constructor(
    readonly retryable: boolean,
    readonly status?: number
  ) {
    super('Email submission failed');
  }
}
