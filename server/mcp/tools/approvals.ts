import type { AnyTool } from "../tool";
import { operationTool } from "./factory";

const DOCS = {
    approvals: "https://docs.pangolin.net/manage/access-control/approvals"
};

const listDeviceApprovals = operationTool({
    name: "list_device_approvals",
    title: "List device approvals",
    description: `List device approval requests: user devices and AI apps that need an admin's approval before they can connect, when the organization requires it. Filter with approvalState ("pending" for the queue) and type; each row has the device, its user and when it asked. Page with the cursors from the response. Docs: ${DOCS.approvals}`,
    kind: "read",
    op: "GET /org/{orgId}/approvals"
});

const decideDeviceApproval = operationTool({
    name: "decide_device_approval",
    title: "Approve or deny a device",
    description: `Approve or deny a pending device approval request (approvalId from list_device_approvals). An approved device can connect right away; a denied one stays blocked. Confirm with the user which devices to approve. Docs: ${DOCS.approvals}`,
    kind: "write",
    op: "PUT /org/{orgId}/approvals/{approvalId}"
});

export const approvalTools: AnyTool[] = [
    listDeviceApprovals,
    decideDeviceApproval
];
