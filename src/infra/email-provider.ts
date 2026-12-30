import type { EmailMessage, IEmailProvider } from '../domain/email-provider';
import { EmailDeliveryError } from '../domain/email-provider';

function mailbox(value: string) {
  return /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(value);
}

function validate(message: EmailMessage) {
  if (
    !mailbox(message.to) ||
    !message.subject.trim() ||
    /[\r\n]/.test(message.subject) ||
    !message.html.trim() ||
    !message.text.trim() ||
    !/^[a-zA-Z0-9._:/-]{1,256}$/.test(message.idempotencyKey)
  )
    throw new EmailDeliveryError(false);
}

/** Send one email over HTTPS. A caller may retry transient errors with the same key. */
export class ResendEmailProvider implements IEmailProvider {
  constructor(
    private readonly apiKey: string,
    private readonly from: string
  ) {
    if (!apiKey.trim() || /\s/.test(apiKey) || !mailbox(from))
      throw new Error('Check RESEND_API_KEY and RESEND_FROM_EMAIL');
  }

  async send(message: EmailMessage) {
    validate(message);
    const { to, subject, html, text, idempotencyKey } = message;
    try {
      const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
        headers: {
          Authorization: 'Bearer ' + this.apiKey,
          'Content-Type': 'application/json',
          'Idempotency-Key': idempotencyKey,
        },
        body: JSON.stringify({
          from: 'CampusKit <' + this.from + '>',
          to: [to],
          subject,
          html,
          text,
        }),
      });
      if (!response.ok) {
        const status = response.status;
        throw new EmailDeliveryError(status === 408 || status === 429 || status >= 500, status);
      }
      const result = await response.json();
      if (typeof result?.id !== 'string' || !result.id.trim()) throw new EmailDeliveryError(true);
      return { id: result.id as string };
    } catch (error) {
      if (error instanceof EmailDeliveryError) throw error;
      throw new EmailDeliveryError(true);
    }
  }
}

/** Record messages in memory for offline tests. Never call Resend. */
export class FakeEmailProvider implements IEmailProvider {
  readonly messages: EmailMessage[] = [];
  constructor(private readonly failure?: EmailDeliveryError) {}

  async send(message: EmailMessage) {
    validate(message);
    if (this.failure) throw this.failure;
    const index = this.messages.findIndex(entry => entry.idempotencyKey === message.idempotencyKey);
    if (index >= 0) {
      const previous = this.messages[index];
      if (
        previous.to !== message.to ||
        previous.subject !== message.subject ||
        previous.html !== message.html ||
        previous.text !== message.text
      )
        throw new EmailDeliveryError(false, 409);
      return { id: 'fake-' + (index + 1) };
    }
    this.messages.push({ ...message });
    return { id: 'fake-' + this.messages.length };
  }
}

/** Choose the transport explicitly so a missing secret cannot silently simulate success. */
export function createEmailProvider(env: NodeJS.ProcessEnv = process.env): IEmailProvider {
  if (env.EMAIL_PROVIDER === 'fake') return new FakeEmailProvider();
  if (env.EMAIL_PROVIDER === 'resend')
    return new ResendEmailProvider(env.RESEND_API_KEY ?? '', env.RESEND_FROM_EMAIL ?? '');
  throw new Error('Set EMAIL_PROVIDER to fake or resend');
}
