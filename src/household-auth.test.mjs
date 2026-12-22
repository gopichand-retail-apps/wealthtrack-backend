import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createApiServer, loadModel } from './server.mjs';

const demoPassphrase = 'synthetic-test-passphrase';
const isoDaysAgo = (days, nowMs = Date.now()) =>
  new Date(nowMs - days * 86_400_000).toISOString().slice(0, 10);

async function startAuthServer(
  t,
  { passphrase = demoPassphrase, databasePath = ':memory:', now } = {},
) {
  const previous = process.env.WEALTHTRACK_DEMO_PASSPHRASE;
  if (passphrase === null) delete process.env.WEALTHTRACK_DEMO_PASSPHRASE;
  else process.env.WEALTHTRACK_DEMO_PASSPHRASE = passphrase;
  let api;
  try {
    api = createApiServer({ databasePath, model: loadModel(), now });
  } finally {
    if (previous === undefined) delete process.env.WEALTHTRACK_DEMO_PASSPHRASE;
    else process.env.WEALTHTRACK_DEMO_PASSPHRASE = previous;
  }
  api.server.listen(0, '127.0.0.1');
  await once(api.server, 'listening');
  t.after(() => api.close());
  return `http://127.0.0.1:${api.server.address().port}`;
}

async function signIn(url, profileId, passphrase = demoPassphrase) {
  const response = await fetch(`${url}/api/v1/session`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ profileId, passphrase }),
  });
  return {
    status: response.status,
    headers: response.headers,
    body: await response.json(),
  };
}

function authGet(url, path, token) {
  return fetch(`${url}${path}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
}

function authPost(url, path, token, payload, extraHeaders = {}) {
  return fetch(`${url}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...extraHeaders,
    },
    body: JSON.stringify(payload),
  });
}

test('profiles stay unseeded unless WEALTHTRACK_DEMO_PASSPHRASE is set', async (t) => {
  const unseededUrl = await startAuthServer(t, { passphrase: null });
  const emptyProfiles = await fetch(`${unseededUrl}/api/v1/profiles`);
  assert.equal(emptyProfiles.status, 200);
  assert.deepEqual(await emptyProfiles.json(), { data: [] });

  const dir = mkdtempSync(join(tmpdir(), 'wealthtrack-profiles-'));
  const dbPath = join(dir, 'seeded.sqlite');
  const seededUrl = await startAuthServer(t, { databasePath: dbPath });
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const seededProfiles = await fetch(`${seededUrl}/api/v1/profiles`);
  const list = (await seededProfiles.json()).data;

  assert.equal(seededProfiles.status, 200);
  assert.equal(list.length, 6);
  const byHousehold = new Map();
  for (const profile of list) {
    assert.equal(Object.hasOwn(profile, 'passphraseHash'), false);
    const roles = byHousehold.get(profile.householdId) ?? new Set();
    roles.add(profile.role);
    byHousehold.set(profile.householdId, roles);
  }
  assert.equal(byHousehold.size, 2);
  for (const roles of byHousehold.values()) {
    assert.deepEqual([...roles].sort(), ['owner', 'planner', 'viewer']);
  }
  assertSeededScryptParams(dbPath);
});

function assertSeededScryptParams(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const stored = db
      .prepare(
        'SELECT passphrase_hash, scrypt_n, scrypt_r, scrypt_p FROM profiles',
      )
      .all();
    assert.equal(stored.length, 6);
    for (const row of stored) {
      assert.equal(row.scrypt_n, 32768);
      assert.equal(row.scrypt_r, 8);
      assert.equal(row.scrypt_p, 1);
      assert.equal(row.passphrase_hash.includes(demoPassphrase), false);
    }
    assert.equal(new Set(stored.map((r) => r.passphrase_hash)).size, 6);
  } finally {
    db.close();
  }
}

test('requires Bearer auth on business routes while keeping public routes open', async (t) => {
  const url = await startAuthServer(t);
  assert.equal((await fetch(`${url}/api/v1/health`)).status, 200);
  assert.equal((await fetch(`${url}/api/v1/version`)).status, 200);
  for (const path of [
    '/api/v1/me',
    '/api/v1/summary?days=30',
    '/api/v1/accounts',
    '/api/v1/transactions?days=30',
    '/api/v1/budgets',
    '/api/v1/goals',
    '/api/v1/bills',
    '/api/v1/imports/template',
  ]) {
    assert.equal((await authGet(url, path)).status, 401);
  }
  assert.equal(
    (await authPost(url, '/api/v1/imports/preview', null, { csvText: 'x' }))
      .status,
    401,
  );
  assert.equal(
    (
      await authPost(
        url,
        '/api/v1/imports',
        null,
        { csvText: 'x' },
        { 'Idempotency-Key': 'k-anon' },
      )
    ).status,
    401,
  );
});

test('throttles repeated failed sign-ins per profile with Retry-After', async (t) => {
  let currentMs = Date.UTC(2026, 11, 6, 12, 0, 0);
  const url = await startAuthServer(t, { now: () => new Date(currentMs) });

  for (let i = 0; i < 5; i += 1) {
    assert.equal(
      (await signIn(url, 'a-owner', 'wrong-passphrase')).status,
      401,
    );
  }
  const throttled = await signIn(url, 'a-owner', demoPassphrase);
  assert.equal(throttled.status, 429);
  assert.ok(Number(throttled.headers.get('retry-after')) >= 1);
  assert.equal((await signIn(url, 'b-owner', demoPassphrase)).status, 201);

  currentMs += 61_000;
  assert.equal((await signIn(url, 'a-owner', demoPassphrase)).status, 201);
});

test('enforces 30m idle expiry, 8h absolute expiry, and revocation', async (t) => {
  let currentMs = Date.UTC(2026, 11, 6, 12, 0, 0);
  const url = await startAuthServer(t, { now: () => new Date(currentMs) });
  const token = (await signIn(url, 'a-owner')).body.data.token;
  assert.ok(token.length >= 32);
  const meRes = await authGet(url, '/api/v1/me', token);
  assert.equal(meRes.status, 200);
  assert.equal((await meRes.json()).data.householdId, 'household-a');

  currentMs += 29 * 60_000 + 59_000;
  assert.equal((await authGet(url, '/api/v1/me', token)).status, 200);
  currentMs += 30 * 60_000;
  assert.equal((await authGet(url, '/api/v1/me', token)).status, 401);

  const absToken = (await signIn(url, 'a-planner')).body.data.token;
  for (let step = 0; step < 19; step += 1) {
    currentMs += 25 * 60_000;
    assert.equal((await authGet(url, '/api/v1/me', absToken)).status, 200);
  }
  currentMs += 10 * 60_000;
  assert.equal((await authGet(url, '/api/v1/me', absToken)).status, 401);

  const revToken = (await signIn(url, 'a-owner')).body.data.token;
  const del = await fetch(`${url}/api/v1/session`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${revToken}` },
  });
  assert.equal(del.status, 200);
  assert.equal((await authGet(url, '/api/v1/me', revToken)).status, 401);
});

test('isolates households across reads, lookups, replay, and viewer writes', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wealthtrack-isolation-'));
  const dbPath = join(dir, 'iso.sqlite');
  const nowMs = Date.UTC(2026, 11, 6, 12, 0, 0);
  const url = await startAuthServer(t, {
    databasePath: dbPath,
    now: () => new Date(nowMs),
  });
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const aPlanner = (await signIn(url, 'a-planner')).body.data.token;
  const bPlanner = (await signIn(url, 'b-planner')).body.data.token;
  const aViewer = (await signIn(url, 'a-viewer')).body.data.token;
  const { aAcc, bAccountId } = await assertReadIsolation(
    url,
    aPlanner,
    bPlanner,
  );

  const today = isoDaysAgo(1, nowMs);
  const aCsv = [
    'date,description,category,account,amount,currency',
    `${today},Household A coffee,dining,${aAcc[0].id},-15.25,USD`,
  ].join('\n');
  const bCsv = [
    'date,description,category,account,amount,currency',
    `${today},Household B train,transport,${bAccountId},-42.50,USD`,
  ].join('\n');

  await assertSharedKeyIsolation({
    url,
    aPlanner,
    bPlanner,
    aCsv,
    bCsv,
    dbPath,
  });
  await assertViewerDenied(url, aViewer, aCsv);
});

async function assertReadIsolation(url, aPlanner, bPlanner) {
  const aAcc = (await (await authGet(url, '/api/v1/accounts', aPlanner)).json())
    .data;
  const bAcc = (await (await authGet(url, '/api/v1/accounts', bPlanner)).json())
    .data;
  const aSum = (
    await (await authGet(url, '/api/v1/summary?days=30', aPlanner)).json()
  ).data;
  const bSum = (
    await (await authGet(url, '/api/v1/summary?days=30', bPlanner)).json()
  ).data;
  const bAccountId = bAcc[0].id;
  assert.equal(
    aAcc.some((item) => item.id === bAccountId),
    false,
  );
  assert.notEqual(aSum.cashPositionCents, bSum.cashPositionCents);
  assert.equal(
    (
      await authGet(
        url,
        `/api/v1/transactions?days=30&accountId=${bAccountId}`,
        aPlanner,
      )
    ).status,
    404,
  );
  return { aAcc, bAccountId };
}

async function assertViewerDenied(url, aViewer, aCsv) {
  assert.equal(
    (await authPost(url, '/api/v1/imports/preview', aViewer, { csvText: aCsv }))
      .status,
    403,
  );
  assert.equal(
    (
      await authPost(
        url,
        '/api/v1/imports',
        aViewer,
        { csvText: aCsv },
        { 'Idempotency-Key': 'v-1' },
      )
    ).status,
    403,
  );
}

async function assertSharedKeyIsolation({
  url,
  aPlanner,
  bPlanner,
  aCsv,
  bCsv,
  dbPath,
}) {
  const aCommit = await authPost(
    url,
    '/api/v1/imports',
    aPlanner,
    { csvText: aCsv },
    { 'Idempotency-Key': 'shared-key-1' },
  );
  const bCommit = await authPost(
    url,
    '/api/v1/imports',
    bPlanner,
    { csvText: bCsv },
    { 'Idempotency-Key': 'shared-key-1' },
  );
  assert.equal(aCommit.status, 201);
  assert.equal(bCommit.status, 201);
  assert.equal((await bCommit.json()).data.replayed, false);

  const aReplay = await authPost(
    url,
    '/api/v1/imports',
    aPlanner,
    { csvText: aCsv },
    { 'Idempotency-Key': 'shared-key-1' },
  );
  assert.equal(aReplay.status, 200);
  const aReplayBody = (await aReplay.json()).data;
  assert.equal(aReplayBody.replayed, true);
  assert.equal(aReplayBody.totalNetCents, -1525);
  assertDatabaseBatches(dbPath);
  await assertExportIsolation(url, aPlanner, bPlanner);
}

function assertDatabaseBatches(dbPath) {
  const verifyDb = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const batches = verifyDb
      .prepare(
        'SELECT household_id, total_net_cents FROM import_batches ORDER BY household_id',
      )
      .all();
    assert.deepEqual(
      batches.map((b) => [b.household_id, b.total_net_cents]),
      [
        ['household-a', -1525],
        ['household-b', -4250],
      ],
    );
  } finally {
    verifyDb.close();
  }
}

async function assertExportIsolation(url, aPlanner, bPlanner) {
  const aTx = (
    await (
      await authGet(url, '/api/v1/transactions?days=30&limit=500', aPlanner)
    ).json()
  ).data;
  const bTx = (
    await (
      await authGet(url, '/api/v1/transactions?days=30&limit=500', bPlanner)
    ).json()
  ).data;
  assert.equal(
    aTx.some((item) => item.description === 'Household B train'),
    false,
  );
  assert.equal(
    bTx.some((item) => item.description === 'Household A coffee'),
    false,
  );
}
