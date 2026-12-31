# Two-factor authentication

Internal users can have several second factors. Users from an identity provider
have none here: their IdP handles it.

| Method | On when | Meets an org's two-factor requirement |
| --- | --- | --- |
| Authenticator app (`totp`) | `users.twoFactorEnabled` | yes |
| Security key after the password (`securityKey`) | `users.securityKeyMfaEnabled` and the user has a key | yes |
| Backup code (`backupCode`) | any of the above is on | - |

`twoFactorEnabled` only means the authenticator app. To ask "does this user
have a second factor", use the helpers below. The API's user lists return
`strongMfaColumn` as `twoFactorEnabled`.

`securityKeyMfaEnabled` is true for new accounts and opt-in for the ones that
existed before it. Set it to true wherever an internal user is created. It is
the default for the checkbox shown when adding a key, which can turn the setting
on, or off before the first key. Once in effect, only the two-factor settings
can turn it off.

A passkey used **instead of** the password counts as two factors when the
authenticator checked a PIN or biometric (`session.mfaMethod = "passkey"`). A
key that was only touched is one factor, so the user's other methods are asked
for.

## Asking for a second factor

Call `checkMfa(user, body, purpose)` from `server/auth/mfa.ts` once the first
factor has been accepted, and spread `mfaInputShape` into the body schema:

- `required`: return `mfa.data` with status 202. It holds a `mfaToken` and the
  methods the user can choose.
- `failed`: return an error with `mfa.message`.
- `passed`: continue.

The client renders `MfaChallengeForm` with that data and sends the same request
again with what it returns. `/auth/mfa/challenge/security-key` starts a security
key prompt for the token.

Rules:

- **Anything that changes a password or a second factor needs `checkMfa`**, also
  when it works without a session (`/auth/2fa/request`). Otherwise the password
  alone is enough to get around the second factor.
- A token is bound to its user and `purpose`, expires after 10 minutes and works
  once. Give a new flow its own purpose if it accepts something other than the
  password first, like a password reset does.
- After turning a method on, call `afterMfaEnabled` (backup codes, other
  sessions, email). After turning one off, call `onMfaMethodRemoved`.
- `resetMfa` turns everything off, for admins and the CLI.
- After changing a password or resetting second factors, call
  `deleteMfaChallenges` (`resetMfa` does), so a token from the old password
  can't finish a login.
- `checkMfa` only counts attempts made with a token, and a code can be sent
  without one. Give the route a rate limit per user.
- Rate limit routes that only take a token per token, not per IP
  (`mfaTokenKey` in `external.ts`): a whole office can share one IP.

## Org login domains

Security keys only work on the dashboard's hostname (the WebAuthn RP ID). When a
login on an org's own domain reaches the security key step, `MfaChallengeForm`
moves to the dashboard's copy of the page with the `mfaToken` in the URL
fragment, and `useMfaHandoff` picks it up there. A page that renders a login
form has to call `useMfaHandoff`. The other methods stay on the org's domain.
