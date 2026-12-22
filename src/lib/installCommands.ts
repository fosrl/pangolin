/**
 * The basic commands to install the Pangolin CLI and connect a site or a
 * machine client. Shared by the dashboard install instructions and the MCP
 * server, which hands them to agents after creating a site or client. The
 * dashboard adds per-platform variants (services, Docker, Kubernetes...).
 */

export const PANGOLIN_CLI_INSTALL_URL =
    "https://static.pangolin.net/get-cli.sh";

export function pangolinCliInstallCommand(sudo = false): string {
    return `curl -fsSL ${PANGOLIN_CLI_INSTALL_URL} | ${sudo ? "sudo " : ""}bash`;
}

export type ConnectorCredentials = {
    id: string;
    secret: string;
    endpoint: string;
};

/** connects a site; append flags such as --disable-clients */
export function siteUpCommand({ id, secret, endpoint }: ConnectorCredentials) {
    return `pangolin up site --id ${id} --secret ${secret} --endpoint ${endpoint}`;
}

/** runs the site connector in Docker; append flags such as --disable-clients */
export function siteDockerRunCommand({
    id,
    secret,
    endpoint
}: ConnectorCredentials) {
    return `docker run -dit --network host fosrl/pangolin-cli up site --id ${id} --secret ${secret} --endpoint ${endpoint}`;
}

/** connects a machine client */
export function clientUpCommand({
    id,
    secret,
    endpoint
}: ConnectorCredentials) {
    return `sudo pangolin up client --id ${id} --secret ${secret} --endpoint ${endpoint} --attach`;
}
