import { sendToClient } from "#dynamic/routers/ws";

// Error codes for registration failures
export const NewtErrorCodes = {
    NO_AVAILABLE_SUBNET: {
        code: "NO_AVAILABLE_SUBNET",
        message:
            "No available subnet could be assigned to this site on its exit node. Please contact your administrator to increase the available address space for this exit node's subnet."
    },
    DUPLICATE_SITE_CONNECTION: {
        code: "DUPLICATE_SITE_CONNECTION",
        message:
            "Another newt is connected with this site's ID and secret. The two keep replacing each other, which drops the tunnel each time. Stop the extra newt, or give it its own site."
    },
    NO_FIXED_EXIT_NODE: {
        code: "NO_FIXED_EXIT_NODE",
        message:
            "This site is set to connect only to exit nodes with fixed IP addresses, and none is reachable right now."
    }
} as const;

// Helper function to send registration error
export async function sendNewtError(
    error: (typeof NewtErrorCodes)[keyof typeof NewtErrorCodes],
    newtId: string
) {
    sendToClient(newtId, {
        type: "newt/error",
        data: {
            code: error.code,
            message: error.message
        }
    });
}
