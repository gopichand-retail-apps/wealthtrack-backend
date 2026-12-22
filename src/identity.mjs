import {
  createHash,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from 'node:crypto';

export const SCRYPT_N = 32768; // 2^15
export const SCRYPT_R = 8;
export const SCRYPT_P = 1;
const KEY_LENGTH = 32;
const SCRYPT_MAXMEM = 64 * 1024 * 1024;

export function hashPassphrase(passphrase) {
  const salt = randomBytes(16);
  const derived = scryptSync(String(passphrase), salt, KEY_LENGTH, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: SCRYPT_MAXMEM,
  });
  return {
    passphraseHash: [
      'scrypt',
      SCRYPT_N,
      SCRYPT_R,
      SCRYPT_P,
      salt.toString('base64url'),
      derived.toString('base64url'),
    ].join('$'),
    scryptN: SCRYPT_N,
    scryptR: SCRYPT_R,
    scryptP: SCRYPT_P,
  };
}

export function verifyPassphrase(passphrase, storedHash) {
  const parts = typeof storedHash === 'string' ? storedHash.split('$') : [];
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const N = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  const salt = Buffer.from(parts[4], 'base64url');
  const expected = Buffer.from(parts[5], 'base64url');
  if (
    !Number.isInteger(N) ||
    !Number.isInteger(r) ||
    !Number.isInteger(p) ||
    N < 16384 ||
    r < 1 ||
    p < 1 ||
    salt.length === 0 ||
    expected.length !== KEY_LENGTH
  ) {
    return false;
  }
  const derived = scryptSync(String(passphrase), salt, KEY_LENGTH, {
    N,
    r,
    p,
    maxmem: Math.max(SCRYPT_MAXMEM, 256 * N * r),
  });
  return timingSafeEqual(derived, expected);
}

export function newSessionToken() {
  return randomBytes(32).toString('base64url');
}

export function digestToken(token) {
  return createHash('sha256').update(String(token)).digest('hex');
}
