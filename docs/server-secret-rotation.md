# Server secret rotation

`server.secret` in `config.yml` is the key for every value stored with
`encrypt()` from `@server/lib/crypto`. Admins change it with the
`rotate-server-secret` CLI command (`cli/commands/rotateServerSecret.ts`). The
command decrypts each encrypted value with the old secret, re-encrypts it with
the new one in a single transaction, then writes the new secret to the config.

The command only rotates the columns it lists. A column it misses can't be
decrypted after a rotation, so the feature that reads it breaks.

## The rule

**When you store a new encrypted value in the database, add it to
`rotateServerSecret.ts` in the same change.** That applies to a new column, a
new table, or an existing column that starts holding encrypted data.

## How to add a column

Copy an existing entry. `userIdpClaims` and `sessionIdpTokens` are the
simplest. Each entry has five parts, all in `rotateServerSecret.ts`:

1. **Import** the table from `@server/db`.
2. **Read** the rows: `const rows = await db.select().from(myTable);`, and log
   `Found N ...`.
3. **Re-encrypt** into an updates array:
   `encrypt(decrypt(row.col, oldSecret), newSecret)`. Skip null values. On a
   failure, log which row failed and `throw`, so nothing is written.
4. **Write** the updates inside the existing `db.transaction`, keyed on the
   table's primary key.
5. **Report** a `Rotated N ...` line and a line in the summary.

The column has to exist in every build, because the CLI imports `@server/db`.
Tables from `privateSchema.ts` are exported from there as well, so the same
steps apply to them.

## What doesn't need rotating

- **Hashed values** (passwords, PIN codes, API key hashes) don't use the
  secret.
- **Values that expire within seconds** (`sessionTransferToken`, 30 s) can be
  left out. Say so in a comment next to the `encrypt()` call.
- **Values that are not in the database** (the Redis token cache in
  `server/private/lib/tokenCache.ts`) expire on their own after a restart.
