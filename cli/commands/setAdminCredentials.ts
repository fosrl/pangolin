import { CommandModule } from "yargs";
import { fromError } from "zod-validation-error";
import { passwordSchema } from "@server/auth/passwordSchema";
import { setServerAdminCredentials } from "@server/lib/setAdminCredentials";

type SetAdminCredentialsArgs = {
    email: string;
    password: string;
};

export const setAdminCredentials: CommandModule<{}, SetAdminCredentialsArgs> = {
    command: "set-admin-credentials",
    describe: "Set the server admin credentials",
    builder: (yargs) => {
        return yargs
            .option("email", {
                type: "string",
                demandOption: true,
                describe: "Admin email address"
            })
            .option("password", {
                type: "string",
                demandOption: true,
                describe: "Admin password"
            });
    },
    handler: async (argv: { email: string; password: string }) => {
        try {
            const { email, password } = argv;

            const parsed = passwordSchema.safeParse(password);

            if (!parsed.success) {
                throw Error(
                    `Invalid server admin password: ${fromError(parsed.error).toString()}`
                );
            }

            const result = await setServerAdminCredentials(email, password);

            if (result.action === "created") {
                console.log("Server admin created");
            } else {
                if (result.passwordChanged) {
                    console.log("Server admin password updated");
                }
                if (result.emailChanged) {
                    console.log("Server admin email updated");
                }
                if (result.multipleAdminsFound) {
                    console.log(
                        `Warning: multiple server admins found; updated the oldest (${result.userId}). Others were left unchanged.`
                    );
                }
            }

            console.log("Admin credentials updated successfully");
            process.exit(0);
        } catch (error) {
            console.error("Error:", error);
            process.exit(1);
        }
    }
};
