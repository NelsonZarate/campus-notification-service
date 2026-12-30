import { app } from '@azure/functions';
import { requireAccount } from '../middleware/guards';
import { queueVerification, VerificationConfigError } from '../infra/auth0-verification';
import { waitlistClients } from '../infra/waitlist-clients';

const cooldown = new Set<string>();
const limited = {
  status: 429,
  headers: { 'Retry-After': '60' },
  jsonBody: { error: 'Please wait before retrying' },
};

/** Only resend to the authenticated database account. Ignore all client-supplied identity data. */
export const verificationHttp = requireAccount(async (req, ctx, user, correlationId) => {
  const id = user.subject;
  if (!id.startsWith('auth0|'))
    return { status: 403, jsonBody: { error: 'Use your identity provider' } };
  if (cooldown.has(id)) return limited;
  cooldown.add(id);

  try {
    const profile = await waitlistClients(
      req.headers.get('authorization')!,
      id,
      correlationId
    ).profile();
    if (typeof profile !== 'string') return { status: 200, jsonBody: { status: 'verified' } };
    if (profile !== 'EMAIL_UNVERIFIED') return { status: 403, jsonBody: { code: profile } };
    if ((await queueVerification(id)) === 'limited') return limited;
    return { status: 202, jsonBody: { status: 'queued' } };
  } catch (error) {
    if (error instanceof VerificationConfigError) {
      cooldown.delete(id);
      ctx.error({ event: 'verification_not_configured', correlationId });
      return { status: 503, jsonBody: { code: 'VERIFICATION_NOT_CONFIGURED' } };
    }
    ctx.error({ event: 'verification_unavailable', correlationId });
    return { status: 503, jsonBody: { error: 'Verification unavailable' } };
  } finally {
    if (cooldown.has(id)) setTimeout(() => cooldown.delete(id), 60000).unref();
  }
});

app.http('resendVerification', {
  methods: ['POST'],
  route: 'account/verification-email',
  authLevel: 'anonymous',
  handler: verificationHttp,
});
