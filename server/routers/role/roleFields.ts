import { z } from "zod";
import { paidField } from "@server/lib/billing/paidFields";
import { TierFeature } from "@server/lib/billing/tierMatrix";

/**
 * Role body fields shared by createRole and updateRole, with the paid ones
 * marked (see paidField). The off values are a role's defaults without the
 * feature.
 */

const sshSudoModeSchema = z.enum(["none", "full", "commands"]);

const deviceApprovals = {
    feature: TierFeature.DeviceApprovals,
    label: "Device approvals"
} as const;

const sshControls = {
    feature: TierFeature.RoleBasedSSHControls,
    label: "Role-based SSH controls"
} as const;

export const paidRoleFields = {
    requireDeviceApproval: paidField(z.boolean().optional(), {
        ...deviceApprovals,
        off: [false, null]
    }),
    sshSudoMode: paidField(sshSudoModeSchema.optional(), {
        ...sshControls,
        off: ["full"]
    }),
    sshSudoCommands: paidField(z.array(z.string()).optional(), {
        ...sshControls,
        off: [[]]
    }),
    sshCreateHomeDir: paidField(z.boolean().optional(), {
        ...sshControls,
        off: [true]
    }),
    sshUnixGroups: paidField(z.array(z.string()).optional(), {
        ...sshControls,
        off: [[]]
    })
};
