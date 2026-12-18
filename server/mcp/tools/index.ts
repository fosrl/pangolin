import type { AnyTool } from "../tool";
import { accessTools } from "./access";
import { aiGatewayTools } from "./aiGateway";
import { clientTools } from "./clients";
import { blueprintTools, domainTools } from "./domainsAndBlueprints";
import { genericTools } from "./generic";
import { identityProviderTools } from "./identityProviders";
import { logTools } from "./logs";
import { monitoringTools } from "./monitoring";
import { orgTools } from "./orgs";
import { privateResourceTools } from "./privateResources";
import { publicResourceTools } from "./publicResources";
import { siteTools } from "./sites";

/** every MCP tool; each is offered only when this build serves its operations */
export const ALL_TOOLS: AnyTool[] = [
    ...orgTools,
    ...siteTools,
    ...publicResourceTools,
    ...privateResourceTools,
    ...clientTools,
    ...accessTools,
    ...identityProviderTools,
    ...domainTools,
    ...blueprintTools,
    ...logTools,
    ...aiGatewayTools,
    ...monitoringTools,
    ...genericTools
];
