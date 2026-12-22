import { APP_VERSION } from '../app-version.mjs';
import { errorEnvelope } from './errors.mjs';
import { financeRoutes } from './finance-routes.mjs';
import { importRoutes } from './import-routes.mjs';
import { setCorsHeaders } from './request-metadata.mjs';
import { sessionRoutes } from './session-routes.mjs';

const routes = new Map([
  ['GET /api/v1/health', { auth: false, handle: handleHealth }],
  ['GET /api/v1/version', { auth: false, handle: handleVersion }],
  ...sessionRoutes,
  ...financeRoutes,
  ...importRoutes,
]);

function checkOriginAndRateLimit(context) {
  const {
    request,
    response,
    origin,
    allowedOrigins,
    model,
    isRateLimited,
    requestId,
  } = context;
  if (origin && !allowedOrigins.includes(origin)) {
    return errorEnvelope(
      403,
      'ORIGIN_NOT_ALLOWED',
      model.copy.errors.originNotAllowed,
      requestId,
    );
  }
  if (origin) setCorsHeaders(response, origin);
  if (request.method === 'OPTIONS') return { status: 204 };
  if (isRateLimited(request.socket.remoteAddress ?? 'local')) {
    response.setHeader('Retry-After', '60');
    return errorEnvelope(
      429,
      'RATE_LIMITED',
      model.copy.errors.rateLimited,
      requestId,
    );
  }
  return null;
}

export async function routeApiRequest(context) {
  const blocked = checkOriginAndRateLimit(context);
  if (blocked) return blocked;
  const { request, model, requestId, pathname } = context;
  const route = routes.get(`${request.method} ${pathname}`);
  if (!route) {
    return errorEnvelope(
      404,
      'NOT_FOUND',
      model.copy.errors.notFound,
      requestId,
    );
  }
  const session = route.auth
    ? context.sessions.authenticate(request.headers.authorization)
    : null;
  if (route.auth && !session) {
    return errorEnvelope(
      401,
      'UNAUTHORIZED',
      model.copy.errors.unauthorized,
      requestId,
    );
  }
  if (route.roles && !route.roles.has(session.role)) {
    return errorEnvelope(
      403,
      'FORBIDDEN',
      model.copy.errors.forbidden,
      requestId,
    );
  }
  const url = new URL(request.url ?? '/', 'http://127.0.0.1');
  return route.handle({ ...context, url, session });
}

function handleHealth() {
  return {
    status: 200,
    body: {
      data: { status: 'ok', service: 'wealthtrack-api', storage: 'sqlite' },
    },
  };
}

function handleVersion() {
  return {
    status: 200,
    body: { data: { service: 'wealthtrack-api', version: APP_VERSION } },
  };
}
