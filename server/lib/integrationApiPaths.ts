// Where the integration API is mounted on the dashboard API server
// (server.external_port). Traefik already sends every /api/v1 request on the
// dashboard domain to that server, so the API works at
// https://<dashboard>/api/v1/integration on every install without a separate
// domain, a Traefik change or a config flag.
export const INTEGRATION_API_DASHBOARD_PATH = "/api/v1/integration";

// Where the integration API is mounted on its own server
// (server.integration_port, flags.enable_integration_api). Installs that set up
// a separate API domain before the API was served from the dashboard domain
// still route there.
export const INTEGRATION_API_STANDALONE_PATH = "/v1";
