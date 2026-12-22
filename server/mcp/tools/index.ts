import type { AnyTool } from "../tool";
import { accessTools } from "./access";
import { aiGatewayTools } from "./aiGateway";
import { aiGovernanceTools } from "./aiGovernance";
import { approvalTools } from "./approvals";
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
import { uptimeTools } from "./uptime";

/** every MCP tool; each is offered only when this build serves its operations */
export const ALL_TOOLS: AnyTool[] = [
    ...orgTools,
    ...siteTools,
    ...publicResourceTools,
    ...privateResourceTools,
    ...clientTools,
    ...approvalTools,
    ...accessTools,
    ...identityProviderTools,
    ...domainTools,
    ...blueprintTools,
    ...logTools,
    ...aiGatewayTools,
    ...aiGovernanceTools,
    ...monitoringTools,
    ...uptimeTools,
    ...genericTools
];
