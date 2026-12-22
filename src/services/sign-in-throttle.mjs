// Bounded per-profile failure counter for loopback sign-in throttling.
// Fixed windows prevent an attacker from permanently locking a demo profile.
export function createSignInThrottle({
  limit = 5,
  windowMs = 60_000,
  maxKeys = 1000,
} = {}) {
  const failures = new Map();

  function prune(nowMs) {
    for (const [key, entry] of failures) {
      if (entry.windowEnds <= nowMs) failures.delete(key);
    }
  }

  return {
    check(key, nowMs) {
      prune(nowMs);
      const entry = failures.get(key);
      if (!entry || entry.count < limit) {
        return { blocked: false, retryAfterSeconds: 0 };
      }
      return {
        blocked: true,
        retryAfterSeconds: Math.max(
          1,
          Math.ceil((entry.windowEnds - nowMs) / 1000),
        ),
      };
    },
    recordFailure(key, nowMs) {
      const entry = failures.get(key);
      if (entry && entry.windowEnds > nowMs) {
        entry.count += 1;
        return;
      }
      failures.delete(key);
      failures.set(key, { count: 1, windowEnds: nowMs + windowMs });
      if (failures.size > maxKeys) {
        failures.delete(failures.keys().next().value);
      }
    },
    clear(key) {
      failures.delete(key);
    },
  };
}
