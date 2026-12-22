import { z } from 'zod';
import { errorEnvelope } from './errors.mjs';
import { readJsonBody } from './json.mjs';

const previewSchema = z.object({ csvText: z.string().min(1) }).strict();
const importWriters = new Set(['owner', 'planner']);

export const importRoutes = [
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
];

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
