import type { EmailMessage } from '../domain/email-provider';

interface Recipient {
  to: string;
  studentName?: string;
  idempotencyKey: string;
}

/** Use the loan timestamps supplied by Loan Service, displayed in UK local time. */
export type CampusEmail = Recipient &
  (
    | { type: 'LOAN_PICKED_UP'; assetTag: string; collectedAt: string; dueDate: string }
    | { type: 'LOAN_RETURNED'; assetTag: string; returnedAt: string }
    | { type: 'WAITLIST_AVAILABLE'; model: string }
  );

function date(value: string) {
  if (!/(Z|[+-]\d\d:\d\d)$/.test(value)) throw new Error('Expected a timestamp with a time zone');
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/London',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZoneName: 'short',
  }).format(new Date(value));
}

function escapeHtml(value: string) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function content(event: CampusEmail) {
  switch (event.type) {
    case 'LOAN_PICKED_UP':
      return {
        title: 'Collection confirmed',
        lines: [
          'You collected ' + event.assetTag + ' on ' + date(event.collectedAt) + '.',
          'Please return it by ' + date(event.dueDate) + '.',
          'You can check the due date in My Loans.',
        ],
      };
    case 'LOAN_RETURNED':
      return {
        title: 'Return confirmed',
        lines: [
          'We recorded your return of ' + event.assetTag + ' on ' + date(event.returnedAt) + '.',
          'Thank you for returning the device.',
        ],
      };
    case 'WAITLIST_AVAILABLE':
      return {
        title: 'A device is available',
        lines: [
          event.model + ' is back in stock.',
          'Open the CampusKit catalogue to check availability and reserve a device.',
          'This alert does not reserve a device for you.',
        ],
      };
  }
}

/** Render HTML and plain text from the same transactional content. */
export function renderEmail(event: CampusEmail): EmailMessage {
  const { title, lines } = content(event);
  const name = event.studentName?.trim();
  const paragraphs = [name ? 'Hello ' + name + ',' : 'Hello,', ...lines];
  const html = `<!doctype html>
<html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title></head>
<body style="margin:0;background:#f4f8fa;color:#142942;font:16px/1.6 Arial,sans-serif;padding:24px 12px">
<div style="max-width:520px;margin:auto;background:#fff;border:1px solid #dce5ed;border-radius:16px;overflow:hidden">
<div style="padding:18px 24px;background:#d9f5ef;font-size:22px;font-weight:bold">Campus<span style="color:#006d65">Kit</span></div>
<div style="padding:24px"><h1 style="font-size:24px;margin:0 0 20px">${title}</h1>
${paragraphs.map(line => '<p style="margin:0 0 14px">' + escapeHtml(line) + '</p>').join('\n')}
</div></div></body></html>`;
  return {
    to: event.to,
    idempotencyKey: event.idempotencyKey,
    subject: 'CampusKit | ' + title,
    text: ['CampusKit | ' + title, ...paragraphs].join('\n\n'),
    html,
  };
}
