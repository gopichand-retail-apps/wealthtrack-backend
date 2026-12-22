import { z } from 'zod';
import { errorEnvelope } from './errors.mjs';

const limitSchema = z.coerce.number().int().min(1).max(500).default(100);

export const financeRoutes = [
  ['GET /api/v1/summary', { auth: true, handle: handleSummary }],
  ['GET /api/v1/accounts', { auth: true, handle: handleAccounts }],
  ['GET /api/v1/transactions', { auth: true, handle: handleTransactions }],
  ['GET /api/v1/budgets', { auth: true, handle: handleBudgets }],
  ['GET /api/v1/goals', { auth: true, handle: handleGoals }],
  ['GET /api/v1/bills', { auth: true, handle: handleBills }],
];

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
