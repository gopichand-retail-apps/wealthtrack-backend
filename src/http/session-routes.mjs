import { z } from 'zod';
import { errorEnvelope } from './errors.mjs';
import { readJsonBody } from './json.mjs';

const sessionSchema = z
  .object({
    profileId: z.string().trim().min(1).max(64),
    passphrase: z.string().min(1).max(256),
  })
  .strict();

export const sessionRoutes = [
  ['GET /api/v1/profiles', { auth: false, handle: handleProfiles }],
  ['POST /api/v1/session', { auth: false, handle: handleSignIn }],
  ['DELETE /api/v1/session', { auth: true, handle: handleSignOut }],
  ['GET /api/v1/me', { auth: true, handle: handleMe }],
];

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
