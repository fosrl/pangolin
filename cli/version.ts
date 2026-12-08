import { APP_VERSION } from "@server/lib/consts";

// The CLI must report the same version that the build injects into the server.
// Relying on yargs' default (package.json) reports 0.0.0 in released images.
export const CLI_VERSION = APP_VERSION;
