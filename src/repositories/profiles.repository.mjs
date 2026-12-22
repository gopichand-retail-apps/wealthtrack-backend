export function listProfiles(database) {
  return database
    .prepare(
      `
    SELECT p.id, p.household_id AS householdId, h.name AS householdName,
      p.display_name AS displayName, p.role
    FROM profiles p
    JOIN households h ON h.id = p.household_id
    ORDER BY p.household_id,
      CASE p.role WHEN 'owner' THEN 1 WHEN 'planner' THEN 2 ELSE 3 END
  `,
    )
    .all();
}

export function getProfileForAuth(database, profileId) {
  return (
    database
      .prepare(
        `
      SELECT p.id, p.household_id AS householdId, h.name AS householdName,
        p.display_name AS displayName, p.role,
        p.passphrase_hash AS passphraseHash,
        p.scrypt_n AS scryptN, p.scrypt_r AS scryptR, p.scrypt_p AS scryptP
      FROM profiles p
      JOIN households h ON h.id = p.household_id
      WHERE p.id = ?
    `,
      )
      .get(profileId) ?? null
  );
}
