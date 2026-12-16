import type { VerifySessionCacheScope } from "@server/lib/verifySessionCache";

// The OSS build runs a single process, and invalidateVerifySessionCache
// already drops this process's entries, so there is nothing to send. The
// enterprise and SaaS builds send the scope to every node through Redis
// (server/private/lib/verifySessionCacheTransport.ts).

export async function publishVerifySessionCacheInvalidation(
    _scope: VerifySessionCacheScope
): Promise<void> {}

export function subscribeVerifySessionCacheInvalidations(
    _handler: (scope: VerifySessionCacheScope) => void
): void {}
