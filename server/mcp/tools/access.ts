import { z } from "zod";
import { operationTool } from "./factory";
import { defineTool, type AnyTool } from "../tool";

const DOCS = {
    users: "https://docs.pangolin.net/manage/access-control/create-user",
    manualProvisioning:
        "https://docs.pangolin.net/manage/identity-providers/manual-provisioning",
    roleManagement:
        "https://docs.pangolin.net/manage/identity-providers/auto-provisioning",
    ssh: "https://docs.pangolin.net/manage/ssh",
    integrationApi: "https://docs.pangolin.net/manage/integration-api"
};

// --- users ---------------------------------------------------------------------

const listUsers = operationTool({
    name: "list_users",
    title: "List users",
    description: `List the users in an organization with their roles, identity provider and whether their roles are managed by the IdP. Filter by name/email (query), role, IdP or role management. Docs: ${DOCS.users}`,
    kind: "read",
    op: "GET /org/{orgId}/users"
});

const getUser = operationTool({
    name: "get_user",
    title: "Get user",
    description: "Get one user of an organization by userId, with their roles.",
    kind: "read",
    op: "GET /org/{orgId}/user/{userId}"
});

const getUserLoginClaims = operationTool({
    name: "get_user_login_claims",
    title: "Get a user's sign-in claims",
    description:
        "Get the claims from a user's last sign-in through an identity provider, with what the organization's current role and org mappings make of them. Use it to work out why a user got the wrong roles or no access after signing in with SSO. Empty when the IdP doesn't keep login claims.",
    kind: "read",
    op: "GET /org/{orgId}/user/{userId}/login-claims"
});

const inviteUser = operationTool({
    name: "invite_user",
    title: "Invite user",
    description: `Invite someone to the organization by email as an internal (Pangolin-account) user with the given roles. Returns an invite link; sendEmail=true also emails it (needs email set up on self-hosted servers). validHours is how long the link works (max 168). For people who sign in through an identity provider, use create_idp_user, or let auto-provisioning add them. Docs: ${DOCS.users}`,
    kind: "write",
    op: "POST /org/{orgId}/create-invite",
    omitBodyFields: ["roleId"]
});

const createIdpUser = operationTool({
    name: "create_idp_user",
    title: "Add an identity provider user",
    description: `Add a user who signs in through an identity provider before their first sign-in (manual provisioning), with their roles. Set type="oidc", idpId, and username = the user's identifier at the IdP (for Google, the permanent user ID ("sub"); for Azure, the object ID ("oid"); for generic OIDC, the claim at the IdP's identifier path). Docs: ${DOCS.manualProvisioning}`,
    kind: "write",
    op: "PUT /org/{orgId}/user",
    omitBodyFields: ["roleId"]
});

const removeUser = operationTool({
    name: "remove_user",
    title: "Remove user from organization",
    description:
        "Remove a user from the organization: they lose access to its resources and their devices are cut off. Their Pangolin account itself is kept. Confirm with the user first.",
    kind: "destructive",
    op: "DELETE /org/{orgId}/user/{userId}"
});

const updateUserRoleManagement = operationTool({
    name: "update_user_role_management",
    title: "Set how a user's roles are managed",
    description: `Choose whether an IdP user's roles follow the identity provider (autoManaged=true: the IdP's role mapping decides at each sign-in/sync) or are set by admins (autoManaged=false). allowManualRoles lets admins add roles on top of the IdP's. Docs: ${DOCS.roleManagement}`,
    kind: "write",
    idempotent: true,
    op: "POST /org/{orgId}/user/{userId}"
});

const addUserRole = operationTool({
    name: "add_user_role",
    title: "Add a role to a user",
    description:
        "Give a user one more role, keeping their others. Their devices get the new role's private resources.",
    kind: "write",
    idempotent: true,
    op: "POST /user/{userId}/add-role/{roleId}"
});

const removeUserRole = operationTool({
    name: "remove_user_role",
    title: "Remove a role from a user",
    description:
        "Take a role away from a user. They must keep at least one role in the org.",
    kind: "destructive",
    op: "DELETE /user/{userId}/remove-role/{roleId}"
});

const setUserRole = operationTool({
    name: "set_user_role",
    title: "Set a user's role",
    description:
        "Give a user exactly this one role, replacing any others they have in the org. On editions with one role per user (Community), this is how to change a user's role; elsewhere prefer add_user_role / remove_user_role.",
    kind: "destructive",
    idempotent: true,
    op: "POST /role/{roleId}/add/{userId}"
});

const listInvitations = operationTool({
    name: "list_invitations",
    title: "List invitations",
    description: "List open invitations to the organization.",
    kind: "read",
    op: "GET /org/{orgId}/invitations"
});

const revokeInvitation = operationTool({
    name: "revoke_invitation",
    title: "Revoke invitation",
    description: "Cancel an open invitation; its link stops working.",
    kind: "destructive",
    op: "DELETE /org/{orgId}/invitations/{inviteId}"
});

// --- roles -------------------------------------------------------------------

const listRoles = operationTool({
    name: "list_roles",
    title: "List roles",
    description: `List the roles in an organization. Roles group users; access to resources is granted to roles, and a user can reach whatever any of their roles can. The Admin role can manage everything. Docs: ${DOCS.users}`,
    kind: "read",
    op: "GET /org/{orgId}/roles"
});

const getRole = operationTool({
    name: "get_role",
    title: "Get role",
    description: "Get a role by roleId.",
    kind: "read",
    op: "GET /role/{roleId}"
});

const createRole = operationTool({
    name: "create_role",
    title: "Create role",
    description: `Create a role. Besides name and description: requireDeviceApproval holds new devices of its members until approved; allowSsh, sshSudoMode/sshSudoCommands, sshCreateHomeDir and sshUnixGroups control what members get on hosts behind SSH resources. Docs: ${DOCS.ssh}`,
    kind: "write",
    op: "PUT /org/{orgId}/role"
});

const updateRole = operationTool({
    name: "update_role",
    title: "Update role",
    description:
        "Change a role's name, description, device approval or SSH settings. Its AI app rules are set with update_role_ai_governance.",
    kind: "write",
    idempotent: true,
    op: "POST /role/{roleId}"
});

const deleteRole = defineTool({
    name: "delete_role",
    title: "Delete role",
    description:
        "Delete a role. Its members are moved to another role (moveMembersToRoleId). The Admin role can't be deleted. Confirm with the user first.",
    kind: "destructive",
    operations: ["DELETE /role/{roleId}"],
    input: () =>
        z.object({
            roleId: z.number().int().positive().describe("The role to delete."),
            moveMembersToRoleId: z
                .number()
                .int()
                .positive()
                .describe("The role its members get instead.")
        }),
    run: ({ roleId, moveMembersToRoleId }, ctx) =>
        ctx.api.call("DELETE /role/{roleId}", {
            params: { roleId },
            body: { roleId: moveMembersToRoleId }
        })
});

// --- API keys (read only here) ---------------------------------------------------

const listApiKeys = operationTool({
    name: "list_api_keys",
    title: "List API keys",
    description: `List the organization's integration API keys (not their secrets). Docs: ${DOCS.integrationApi}`,
    kind: "read",
    op: "GET /org/{orgId}/api-keys"
});

export const accessTools: AnyTool[] = [
    listUsers,
    getUser,
    getUserLoginClaims,
    inviteUser,
    createIdpUser,
    removeUser,
    updateUserRoleManagement,
    addUserRole,
    removeUserRole,
    setUserRole,
    listInvitations,
    revokeInvitation,
    listRoles,
    getRole,
    createRole,
    updateRole,
    deleteRole,
    listApiKeys
];
