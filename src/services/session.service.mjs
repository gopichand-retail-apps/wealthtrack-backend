import {
  digestToken,
  hashPassphrase,
  newSessionToken,
  verifyPassphrase,
} from '../identity.mjs';
import { createSignInThrottle } from './sign-in-throttle.mjs';

export const ABSOLUTE_SESSION_TTL_MS = 8 * 60 * 60 * 1000;
export const IDLE_SESSION_TTL_MS = 30 * 60 * 1000;
const MAX_SESSIONS = 1000;

function pruneExpired(sessions, nowMs) {
  for (const [digest, session] of sessions) {
    if (nowMs >= session.expiresAtMs || nowMs >= session.idleExpiresAtMs) {
      sessions.delete(digest);
    }
  }
}

function storeSession(sessions, profile, nowMs) {
  pruneExpired(sessions, nowMs);
  const token = newSessionToken();
  const tokenDigest = digestToken(token);
  const expiresAtMs = nowMs + ABSOLUTE_SESSION_TTL_MS;
  const idleExpiresAtMs = nowMs + IDLE_SESSION_TTL_MS;
  if (sessions.size >= MAX_SESSIONS) {
    sessions.delete(sessions.keys().next().value);
  }
  sessions.set(tokenDigest, {
    profileId: profile.id,
    householdId: profile.householdId,
    householdName: profile.householdName,
    displayName: profile.displayName,
    role: profile.role,
    expiresAtMs,
    idleExpiresAtMs,
  });
  return {
    token,
    expiresAt: new Date(expiresAtMs).toISOString(),
    idleExpiresAt: new Date(idleExpiresAtMs).toISOString(),
    profile: {
      id: profile.id,
      householdId: profile.householdId,
      householdName: profile.householdName,
      displayName: profile.displayName,
      role: profile.role,
    },
  };
}

function authenticateHeader(sessions, authorizationHeader, nowMs) {
  if (typeof authorizationHeader !== 'string') return null;
  const match = /^Bearer\s+(\S+)$/i.exec(authorizationHeader.trim());
  if (!match) return null;
  const tokenDigest = digestToken(match[1]);
  const session = sessions.get(tokenDigest);
  if (!session) return null;
  if (nowMs >= session.expiresAtMs || nowMs >= session.idleExpiresAtMs) {
    sessions.delete(tokenDigest);
    return null;
  }
  session.idleExpiresAtMs = Math.min(
    session.expiresAtMs,
    nowMs + IDLE_SESSION_TTL_MS,
  );
  return {
    tokenDigest,
    profileId: session.profileId,
    householdId: session.householdId,
    householdName: session.householdName,
    displayName: session.displayName,
    role: session.role,
  };
}

export function createSessionService({
  repository,
  now = () => new Date(),
  throttle = createSignInThrottle(),
}) {
  // Server holds only SHA-256 token digests in memory; a restart signs everyone out.
  const sessions = new Map();
  let decoyHash = null;

  function signIn({ profileId, passphrase }) {
    const nowMs = now().getTime();
    const status = throttle.check(profileId, nowMs);
    if (status.blocked) {
      return { throttled: true, retryAfterSeconds: status.retryAfterSeconds };
    }
    const profile = repository.getProfileForAuth(profileId);
    decoyHash ??= hashPassphrase('decoy-synthetic-passphrase');
    const valid = verifyPassphrase(
      passphrase,
      profile?.passphraseHash ?? decoyHash.passphraseHash,
    );
    if (!profile || !valid) {
      throttle.recordFailure(profileId, nowMs);
      return { denied: true };
    }
    throttle.clear(profileId);
    return storeSession(sessions, profile, nowMs);
  }

  return {
    signIn,
    authenticate: (header) =>
      authenticateHeader(sessions, header, now().getTime()),
    revoke: (tokenDigest) => {
      sessions.delete(tokenDigest);
      return { signedOut: true };
    },
  };
}
