import { expect, it } from 'vitest';
import { renderEmail } from './email-templates';
const recipient = { to: 'student@example.org', idempotencyKey: 'event/1' };
const collected = {
  ...recipient,
  type: 'LOAN_PICKED_UP' as const,
  assetTag: 'CAM-01',
  collectedAt: '2026-07-01T09:00:00Z',
  dueDate: '2026-07-02T12:15:00Z',
};
it('uses the given due date in UK time even for a late collection', () => {
  const mail = renderEmail(collected);
  expect(mail).toMatchObject(recipient);
  for (const body of [mail.html, mail.text]) {
    expect(body).toContain('CAM-01');
    expect(body).toContain('1 July 2026');
    expect(body).toContain('10:00');
    expect(body).toContain('2 July 2026');
    expect(body).toContain('13:15');
  }
});
it('confirms the recorded return without a second deadline', () => {
  const mail = renderEmail({
    ...recipient,
    type: 'LOAN_RETURNED',
    assetTag: 'CAM-01',
    returnedAt: '2026-12-30T12:00:00Z',
  });
  for (const body of [mail.html, mail.text]) {
    expect(body).toContain('Return confirmed');
    expect(body).toContain('30 December 2026');
    expect(body).toContain('12:00');
    expect(body).not.toContain('return it by');
  }
});
it('escapes student and model details and distinguishes alerts from reservations', () => {
  const mail = renderEmail({
    ...recipient,
    type: 'WAITLIST_AVAILABLE',
    model: 'A & B <Pro>',
    studentName: '<img src=x>',
  });
  expect(mail.html).toContain('&lt;img src=x&gt;');
  expect(mail.html).not.toContain('<img');
  expect(mail.html).toContain('A &amp; B &lt;Pro&gt;');
  expect(mail.text).toContain('A & B <Pro>');
  expect(mail.text).toContain('does not reserve');
  expect(mail.subject).not.toContain('Pro');
});
it('rejects missing time zones and invalid timestamps', () => {
  for (const dueDate of ['invalid', '2026-07-02T12:00:00', 'invalidZ'])
    expect(() => renderEmail({ ...collected, dueDate })).toThrow();
});
