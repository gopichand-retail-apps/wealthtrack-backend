import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import test from 'node:test';
import { createHostValidator } from './allowed-hosts.mjs';
import { createApiServer, loadModel } from '../server.mjs';

function sendRawRequest({ port, method = 'GET', path, host, body }) {
  return new Promise((resolve, reject) => {
    const headers = host === undefined ? {} : { Host: host };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const req = http.request(
      { host: '127.0.0.1', port, method, path, headers },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: text ? JSON.parse(text) : null,
          });
        });
      },
    );
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

async function startServer(t, allowedHosts) {
  const previous = process.env.WEALTHTRACK_ALLOWED_HOSTS;
  if (allowedHosts === undefined) delete process.env.WEALTHTRACK_ALLOWED_HOSTS;
  else process.env.WEALTHTRACK_ALLOWED_HOSTS = allowedHosts;
  let api;
  try {
    api = createApiServer({ databasePath: ':memory:', model: loadModel() });
  } finally {
    if (previous === undefined) delete process.env.WEALTHTRACK_ALLOWED_HOSTS;
    else process.env.WEALTHTRACK_ALLOWED_HOSTS = previous;
  }
  api.server.listen(0, '127.0.0.1');
  await once(api.server, 'listening');
  t.after(() => api.close());
  return api.server.address().port;
}

test('rejects evil.example with 421 no-store across read and preview routes', async (t) => {
  const port = await startServer(t);
  const probes = [
    { method: 'GET', path: '/api/v1/health' },
    { method: 'GET', path: '/api/v1/summary?days=30' },
    { method: 'GET', path: '/api/v1/transactions?days=30&limit=500' },
    {
      method: 'POST',
      path: '/api/v1/imports/preview',
      body: '{invalid-json-not-read',
    },
  ];
  for (const probe of probes) {
    const response = await sendRawRequest({
      port,
      ...probe,
      host: 'evil.example',
    });
    assert.equal(response.status, 421);
    assert.equal(response.headers['cache-control'], 'no-store');
    assert.deepEqual(response.body, { code: 'HOST_NOT_ALLOWED' });
  }
});

test('accepts loopback hosts on any valid port and rejects malformed Host headers', async (t) => {
  const port = await startServer(t);
  for (const host of [
    `127.0.0.1:${port}`,
    '127.0.0.1',
    `localhost:${port}`,
    'LOCALHOST',
    `[::1]:${port}`,
    '[::1]',
  ]) {
    const response = await sendRawRequest({
      port,
      path: '/api/v1/health',
      host,
    });
    assert.equal(response.status, 200);
  }
  for (const badHost of [
    'localhost:70000',
    'localhost:0',
    'localhost,other',
    'localhost@evil.example',
  ]) {
    const response = await sendRawRequest({
      port,
      path: '/api/v1/health',
      host: badHost,
    });
    assert.equal(response.status, 421);
    assert.deepEqual(response.body, { code: 'HOST_NOT_ALLOWED' });
  }
});

test('accepts configured WEALTHTRACK_ALLOWED_HOSTS hostnames on any port', async (t) => {
  const port = await startServer(t, ' finance.example.test , [2001:db8::1] ');
  const custom = await sendRawRequest({
    port,
    path: '/api/v1/health',
    host: 'FINANCE.example.test:5904',
  });
  const ipv6 = await sendRawRequest({
    port,
    path: '/api/v1/health',
    host: '[2001:db8::1]',
  });
  const loopback = await sendRawRequest({
    port,
    path: '/api/v1/health',
    host: 'localhost:5904',
  });
  const denied = await sendRawRequest({
    port,
    path: '/api/v1/health',
    host: 'evil.example',
  });

  assert.equal(custom.status, 200);
  assert.equal(ipv6.status, 200);
  assert.equal(loopback.status, 200);
  assert.equal(denied.status, 421);
});

test('rejects missing or duplicate Host headers directly', () => {
  const isAllowed = createHostValidator();
  assert.equal(isAllowed({ headersDistinct: {} }), false);
  assert.equal(
    isAllowed({ headersDistinct: { host: ['localhost', 'evil.example'] } }),
    false,
  );
});

test('rejects invalid WEALTHTRACK_ALLOWED_HOSTS configuration at startup', async (t) => {
  for (const badEnv of [
    '*',
    '',
    '   ',
    'api.example.test,',
    'a..example.test',
    'api.example.test:5904',
    'https://api.example.test',
  ]) {
    await assert.rejects(
      () => startServer(t, badEnv),
      /WEALTHTRACK_ALLOWED_HOSTS/,
    );
  }
});
