import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import type {
  HttpHandler,
  HttpRequest,
  HttpResponseInit,
  InvocationContext,
} from '@azure/functions';
import {
  createVerifier,
  type Principal,
  type Role,
  type VerifyAccessToken,
} from './verify-access-token';

type AuthenticatedHandler = (
  request: HttpRequest,
  context: InvocationContext,
  user: Principal,
  correlationId: string
) => HttpResponseInit | Promise<HttpResponseInit>;

function unauthorised(scheme: 'Bearer' | 'ServiceKey') {
  return {
    status: 401,
    headers: { 'WWW-Authenticate': scheme },
    jsonBody: { error: 'Unauthorised' },
  };
}

/** Apply common privacy and tracing headers to both rejected and accepted requests. */
function protectedRoute(
  handler: (
    req: HttpRequest,
    ctx: InvocationContext,
    correlationId: string
  ) => ReturnType<HttpHandler>
): HttpHandler {
  return async (request, context) => {
    const supplied = request.headers.get('x-correlation-id');
    const correlationId =
      supplied && /^[A-Za-z0-9_-][A-Za-z0-9_.:-]{0,127}$/.test(supplied) ? supplied : randomUUID();
    const response = await handler(request, context, correlationId);
    const headers = new Headers(response.headers);
    headers.set('Cache-Control', 'no-store');
    headers.set('x-correlation-id', correlationId);
    return { ...response, headers };
  };
}

const verifyToken = createVerifier();

/** Check Auth0 before parsing a subscription or accessing storage. */
function authenticated(role: Role | undefined, verify: VerifyAccessToken = verifyToken) {
  return (handler: AuthenticatedHandler): HttpHandler =>
    protectedRoute(async (req, ctx, correlationId) => {
      let user: Principal | null;
      try {
        user = await verify(req.headers.get('authorization'));
      } catch {
        ctx.error({ event: 'notification_auth_unavailable', invocationId: ctx.invocationId });
        return { status: 503, jsonBody: { error: 'Authentication unavailable' } };
      }
      if (!user) return unauthorised('Bearer');
      if (role && !user.roles.includes(role))
        return { status: 403, jsonBody: { error: 'Forbidden' } };
      return handler(req, ctx, user, correlationId);
    });
}

function digest(value: string) {
  return createHash('sha256').update(value, 'utf8').digest();
}

/** Accept only the configured internal key, comparing fixed-length digests. */
export function requireServiceKey(handler: Parameters<typeof protectedRoute>[0]): HttpHandler {
  return protectedRoute(async (req, ctx, correlationId) => {
    const expected = process.env.INTERNAL_SERVICE_KEY;
    if (!expected?.trim() || expected.trim() === 'change-in-ci-or-tfvars') {
      ctx.error({ event: 'notification_service_key_unavailable', invocationId: ctx.invocationId });
      return { status: 503, jsonBody: { error: 'Service unavailable' } };
    }
    const key = req.headers.get('x-service-key');
    if (!key || !timingSafeEqual(digest(key), digest(expected))) return unauthorised('ServiceKey');
    return handler(req, ctx, correlationId);
  });
}

/** Require a specific role for business operations. */
export function requireRole(role: Role, verify: VerifyAccessToken = verifyToken) {
  return authenticated(role, verify);
}

/** Account verification also works before the first role assignment. */
export const requireAccount = authenticated(undefined);
