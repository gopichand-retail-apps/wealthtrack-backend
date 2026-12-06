import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SCRYPT_N,
  SCRYPT_P,
  SCRYPT_R,
  digestToken,
  hashPassphrase,
  newSessionToken,
  verifyPassphrase,
} from './identity.mjs';
import { createSessionService } from './services/session.service.mjs';
import { createSignInThrottle } from './services/sign-in-throttle.mjs';

test('hashPassphrase uses N=2^15 r=8 p=1 and rejects malformed stored hashes', () => {
  const hashed = hashPassphrase('synthetic-pass');
  assert.equal(hashed.scryptN, SCRYPT_N);
  assert.equal(hashed.scryptR, SCRYPT_R);
  assert.equal(hashed.scryptP, SCRYPT_P);
  assert.equal(verifyPassphrase('synthetic-pass', hashed.passphraseHash), true);
  assert.equal(verifyPassphrase('wrong-pass', hashed.passphraseHash), false);
  assert.equal(verifyPassphrase('synthetic-pass', null), false);
  assert.equal(verifyPassphrase('synthetic-pass', 'argon2$1$2$3$a$b'), false);
  assert.equal(
    verifyPassphrase('synthetic-pass', 'scrypt$1024$8$1$c2FsdA$aGFzaA'),
    false,
  );
  assert.notEqual(newSessionToken(), newSessionToken());
  assert.equal(digestToken('abc').length, 64);
});

test('sign-in throttle evicts oldest keys past maxKeys', () => {
  const throttle = createSignInThrottle({
    limit: 2,
    windowMs: 1000,
    maxKeys: 2,
  });
  throttle.recordFailure('p1', 100);
  throttle.recordFailure('p2', 100);
  throttle.recordFailure('p3', 100);
  throttle.recordFailure('p3', 150);
  assert.equal(throttle.check('p3', 200).blocked, true);
  throttle.recordFailure('p2', 200);
  assert.equal(throttle.check('p1', 200).blocked, false);
});

test('session service rejects malformed Bearer headers and prunes expired entries', () => {
  let nowMs = 1_000_000;
  const hashed = hashPassphrase('demo');
  const repository = {
    getProfileForAuth: (id) =>
      id === 'p1'
        ? {
            id: 'p1',
            householdId: 'household-a',
            householdName: 'Household A',
            displayName: 'Taylor',
            role: 'owner',
            ...hashed,
          }
        : null,
  };
  const service = createSessionService({
    repository,
    now: () => new Date(nowMs),
  });
  const first = service.signIn({ profileId: 'p1', passphrase: 'demo' });
  assert.equal(service.authenticate('Basic abc'), null);
  assert.equal(service.authenticate('Bearer unknown'), null);
  assert.equal(
    service.signIn({ profileId: 'missing', passphrase: 'demo' }).denied,
    true,
  );

  nowMs += 31 * 60_000;
  const second = service.signIn({ profileId: 'p1', passphrase: 'demo' });
  assert.equal(service.authenticate(`Bearer ${first.token}`), null);
  assert.equal(service.authenticate(`Bearer ${second.token}`)?.profileId, 'p1');
});
