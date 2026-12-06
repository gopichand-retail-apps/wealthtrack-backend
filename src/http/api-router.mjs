import { z } from 'zod';
import { APP_VERSION } from '../app-version.mjs';
import { errorEnvelope } from './errors.mjs';
import { readJsonBody } from './json.mjs';
import { setCorsHeaders } from './request-metadata.mjs';

const previewSchema = z.object({ csvText: z.string().min(1) }).strict();
const sessionSchema = z
  .object({
    profileId: z.string().trim().min(1).max(64),
    passphrase: z.string().min(1).max(256),
  })
  .strict();
const limitSchema = z.coerce.number().int().min(1).max(500).default(100);
const importWriters = new Set(['owner', 'planner']);

const routes = new Map([
  ['GET /api/v1/health', { auth: false, handle: handleHealth }],
  ['GET /api/v1/version', { auth: false, handle: handleVersion }],
  ['GET /api/v1/profiles', { auth: false, handle: handleProfiles }],
  ['POST /api/v1/session', { auth: false, handle: handleSignIn }],
  ['DELETE /api/v1/session', { auth: true, handle: handleSignOut }],
  ['GET /api/v1/me', { auth: true, handle: handleMe }],
  ['GET /api/v1/summary', { auth: true, handle: handleSummary }],
  ['GET /api/v1/accounts', { auth: true, handle: handleAccounts }],
  ['GET /api/v1/transactions', { auth: true, handle: handleTransactions }],
  ['GET /api/v1/budgets', { auth: true, handle: handleBudgets }],
  ['GET /api/v1/goals', { auth: true, handle: handleGoals }],
  ['GET /api/v1/bills', { auth: true, handle: handleBills }],
  [
    'GET /api/v1/imports/template',
    { auth: true, handle: handleImportTemplate },
  ],
  [
    'POST /api/v1/imports/preview',
    { auth: true, roles: importWriters, handle: handleImportPreview },
  ],
  [
    'POST /api/v1/imports',
    { auth: true, roles: importWriters, handle: handleImportCommit },
  ],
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

function handleProfiles({ repository }) {
  return { status: 200, body: { data: repository.listProfiles() } };
}

async function handleSignIn({ model, sessions, request, response, requestId }) {
  const body = await readJsonBody(request, 4096);
  const parsed = sessionSchema.safeParse(body);
  if (!parsed.success) {
    return errorEnvelope(
      400,
      'INVALID_SESSION_REQUEST',
      model.copy.errors.invalidRequest,
      requestId,
    );
  }
  const result = sessions.signIn(parsed.data);
  if (result.throttled) {
    response.setHeader('Retry-After', String(result.retryAfterSeconds));
    return errorEnvelope(
      429,
      'SIGN_IN_THROTTLED',
      model.copy.errors.signInThrottled,
      requestId,
    );
  }
  if (result.denied) {
    return errorEnvelope(
      401,
      'AUTH_FAILED',
      model.copy.errors.authFailed,
      requestId,
    );
  }
  return { status: 201, body: { data: result } };
}

function handleSignOut({ sessions, session }) {
  return { status: 200, body: { data: sessions.revoke(session.tokenDigest) } };
}

function handleMe({ session }) {
  return {
    status: 200,
    body: {
      data: {
        profileId: session.profileId,
        householdId: session.householdId,
        householdName: session.householdName,
        displayName: session.displayName,
        role: session.role,
      },
    },
  };
}

function resolveDays(url, model) {
  const defaultDays = model.periods.find(
    (period) => period.id === model.filters.defaultPeriodId,
  )?.days;
  const days = Number(url.searchParams.get('days') ?? defaultDays);
  return model.periods.some((period) => period.days === days) ? days : null;
}

function handleSummary({ model, repository, session, url, requestId, now }) {
  const days = resolveDays(url, model);
  if (days === null) {
    return errorEnvelope(
      400,
      'INVALID_PERIOD',
      model.copy.errors.invalidRequest,
      requestId,
    );
  }
  return {
    status: 200,
    body: { data: repository.getSummary(session.householdId, days, now()) },
  };
}

function handleAccounts({ repository, session }) {
  return {
    status: 200,
    body: { data: repository.getAccounts(session.householdId) },
  };
}

function handleTransactions({
  model,
  repository,
  session,
  url,
  requestId,
  now,
}) {
  const filters = validateTransactionFilters(
    model,
    repository,
    session.householdId,
    url,
    requestId,
  );
  if (filters.error) return filters.error;
  const { from, to } = transactionRange(filters.days, now());
  return {
    status: 200,
    body: {
      data: repository.getTransactions(session.householdId, {
        ...filters,
        from,
        to,
      }),
    },
  };
}

function filterError(status, code, message, requestId) {
  return { error: errorEnvelope(status, code, message, requestId) };
}

function validateTransactionFilters(
  model,
  repository,
  householdId,
  url,
  requestId,
) {
  const days = resolveDays(url, model);
  if (days === null) {
    return filterError(
      400,
      'INVALID_PERIOD',
      model.copy.errors.invalidRequest,
      requestId,
    );
  }
  const category = url.searchParams.get('category');
  const accountId = url.searchParams.get('accountId');
  const search = (url.searchParams.get('search') ?? '').trim();
  const limit = limitSchema.safeParse(
    url.searchParams.get('limit') ?? undefined,
  );
  if (!limit.success || search.length > 80) {
    return filterError(
      400,
      'INVALID_FILTER',
      model.copy.errors.invalidRequest,
      requestId,
    );
  }
  if (category && !model.categories.some((item) => item.id === category)) {
    return filterError(
      400,
      'INVALID_CATEGORY',
      model.copy.errors.invalidRequest,
      requestId,
    );
  }
  if (accountId && !repository.hasAccount(householdId, accountId)) {
    return filterError(
      404,
      'ACCOUNT_NOT_FOUND',
      model.copy.errors.notFound,
      requestId,
    );
  }
  return { days, category, accountId, search, limit: limit.data };
}

function transactionRange(days, currentDate) {
  const today = new Date(currentDate);
  today.setUTCHours(0, 0, 0, 0);
  const from = new Date(
    today.getTime() - (days - 1) * 86_400_000,
  ).toISOString();
  const to = new Date(today.getTime() + 86_400_000).toISOString();
  return { from, to };
}

function handleBudgets({ repository, session, now }) {
  return {
    status: 200,
    body: { data: repository.getBudgets(session.householdId, now()) },
  };
}

function handleGoals({ repository, session }) {
  return {
    status: 200,
    body: { data: repository.getGoals(session.householdId) },
  };
}

function handleBills({ repository, session }) {
  return {
    status: 200,
    body: { data: repository.getBills(session.householdId) },
  };
}

function escapeCsvCell(value) {
  return `"${String(value).replaceAll('"', '""')}"`;
}

function handleImportTemplate({ model }) {
  const rows = [model.csv.headers, ...model.csv.templateRows];
  const body = rows.map((row) => row.map(escapeCsvCell).join(',')).join('\r\n');
  return {
    status: 200,
    contentType: 'text/csv; charset=utf-8',
    headers: {
      'Content-Disposition': `attachment; filename="${model.csv.sampleFileName}"`,
    },
    body,
  };
}

async function handleImportPreview({
  model,
  imports,
  session,
  request,
  requestId,
}) {
  const body = await readJsonBody(request, model.csv.maximumBytes + 1024);
  const parsed = previewSchema.safeParse(body);
  if (!parsed.success) {
    return errorEnvelope(
      400,
      'INVALID_IMPORT_REQUEST',
      model.copy.errors.invalidRequest,
      requestId,
    );
  }
  return {
    status: 200,
    body: { data: imports.preview(parsed.data.csvText, session.householdId) },
  };
}

async function handleImportCommit({
  model,
  imports,
  session,
  request,
  requestId,
}) {
  const key = request.headers['idempotency-key'];
  if (typeof key !== 'string' || !/^[a-zA-Z0-9._:-]{1,128}$/.test(key)) {
    return errorEnvelope(
      400,
      'IDEMPOTENCY_KEY_REQUIRED',
      model.copy.errors.invalidRequest,
      requestId,
    );
  }
  const body = await readJsonBody(request, model.csv.maximumBytes + 1024);
  const parsed = previewSchema.safeParse(body);
  if (!parsed.success) {
    return errorEnvelope(
      400,
      'INVALID_IMPORT_REQUEST',
      model.copy.errors.invalidRequest,
      requestId,
    );
  }
  const result = imports.commit(parsed.data.csvText, key, session.householdId);
  if (result.conflict) {
    return errorEnvelope(
      409,
      'IDEMPOTENCY_KEY_REUSED',
      model.copy.errors.idempotencyKeyReused,
      requestId,
    );
  }
  if (result.invalidCount > 0) {
    return errorEnvelope(
      422,
      'INVALID_CSV',
      model.copy.errors.invalidCsv,
      requestId,
      result.invalidRows,
    );
  }
  return { status: result.replayed ? 200 : 201, body: { data: result } };
}
