import config from "@server/lib/config";
import { ERROR_PAGE_STATUS_RANGES } from "@server/lib/errorPages";

export const ERROR_PAGES_MIDDLEWARE_NAME = "pangolin-error-pages";
export const ERROR_PAGES_SERVICE_NAME = "pangolin-error-pages-service";
export const ERROR_PAGES_RATE_LIMIT_MIDDLEWARE_NAME =
    "pangolin-error-pages-ratelimit";
export const ERROR_PAGES_REDIRECT_MIDDLEWARE_NAME =
    "pangolin-error-pages-redirect-https";
export const ERROR_PAGES_NOT_FOUND_MIDDLEWARE_NAME =
    "pangolin-error-pages-not-found";
export const CATCH_ALL_HTTP_ROUTER_NAME = "pangolin-catch-all-http";
export const CATCH_ALL_HTTPS_ROUTER_NAME = "pangolin-catch-all-https";

export const CATCH_ALL_PRIORITY = -1;

/**
 * Where Traefik fetches error pages: Pangolin's internal API, or null when
 * error pages are disabled in the config file.
 */
export function getErrorPagesUrl(): string | null {
    const raw = config.getRawConfig();
    if (raw.flags?.disable_error_pages) {
        return null;
    }
    return `http://${raw.server.internal_hostname}:${raw.server.internal_port}`;
}

function ensureHttpSections(config_output: any) {
    if (!config_output.http) config_output.http = {};
    if (!config_output.http.middlewares) config_output.http.middlewares = {};
    if (!config_output.http.services) config_output.http.services = {};
    if (!config_output.http.routers) config_output.http.routers = {};
}

function addErrorPagesService(config_output: any, errorPagesUrl: string) {
    config_output.http.services[ERROR_PAGES_SERVICE_NAME] = {
        loadBalancer: {
            servers: [{ url: errorPagesUrl }]
        }
    };
}

/**
 * Adds the errors middleware that swaps the errors Traefik itself produces in
 * front of a resource (408, 502-504) for Pangolin's error page. The
 * application's own responses, 4xx and 500 included, pass through.
 *
 * Returns the middleware name to put first in a resource router's middlewares,
 * or null when error pages are off (errorPagesUrl null), leaving the config
 * exactly as before.
 */
export function applyErrorPagesConfig(
    config_output: any,
    errorPagesUrl: string | null
): string | null {
    if (!errorPagesUrl) {
        return null;
    }

    ensureHttpSections(config_output);
    addErrorPagesService(config_output, errorPagesUrl);

    config_output.http.middlewares[ERROR_PAGES_MIDDLEWARE_NAME] = {
        errors: {
            status: [...ERROR_PAGE_STATUS_RANGES],
            service: ERROR_PAGES_SERVICE_NAME,
            query: "/api/v1/error-pages/{status}?url={url}"
        }
    };

    return ERROR_PAGES_MIDDLEWARE_NAME;
}

/**
 * Adds the lowest-priority routers that catch requests no resource matches:
 * plain HTTP is redirected to HTTPS, and HTTPS gets the 404 error page.
 * Traefik answers these itself (no router matched), so the errors middleware
 * cannot see them. Both are rate limited per client IP, since anyone can
 * reach them with any Host header.
 *
 * Returns config_output, unchanged when error pages are off.
 */
export function applyErrorPagesCatchAll(
    config_output: any,
    errorPagesUrl: string | null,
    entryPoints: { http: string; https: string } = {
        http: config.getRawConfig().traefik.http_entrypoint,
        https: config.getRawConfig().traefik.https_entrypoint
    }
): any {
    if (!errorPagesUrl) {
        return config_output;
    }

    ensureHttpSections(config_output);
    addErrorPagesService(config_output, errorPagesUrl);

    const middlewares = config_output.http.middlewares;
    middlewares[ERROR_PAGES_RATE_LIMIT_MIDDLEWARE_NAME] = {
        rateLimit: { average: 25, burst: 50 }
    };
    middlewares[ERROR_PAGES_REDIRECT_MIDDLEWARE_NAME] = {
        redirectScheme: { scheme: "https", permanent: true }
    };
    middlewares[ERROR_PAGES_NOT_FOUND_MIDDLEWARE_NAME] = {
        replacePath: { path: "/api/v1/error-pages/404" }
    };

    const routers = config_output.http.routers;
    routers[CATCH_ALL_HTTP_ROUTER_NAME] = {
        entryPoints: [entryPoints.http],
        rule: "PathPrefix(`/`)",
        priority: CATCH_ALL_PRIORITY,
        middlewares: [
            ERROR_PAGES_RATE_LIMIT_MIDDLEWARE_NAME,
            ERROR_PAGES_REDIRECT_MIDDLEWARE_NAME
        ],
        service: ERROR_PAGES_SERVICE_NAME
    };
    routers[CATCH_ALL_HTTPS_ROUTER_NAME] = {
        entryPoints: [entryPoints.https],
        rule: "PathPrefix(`/`)",
        priority: CATCH_ALL_PRIORITY,
        middlewares: [
            ERROR_PAGES_RATE_LIMIT_MIDDLEWARE_NAME,
            ERROR_PAGES_NOT_FOUND_MIDDLEWARE_NAME
        ],
        service: ERROR_PAGES_SERVICE_NAME,
        tls: {}
    };

    return config_output;
}
