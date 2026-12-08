#!/usr/bin/env node

import "@server/extendZod";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";
import { setAdminCredentials } from "./commands/setAdminCredentials";
import { resetUserSecurityKeys } from "./commands/resetUserSecurityKeys";
import { clearExitNodes } from "./commands/clearExitNodes";
import { rotateServerSecret } from "./commands/rotateServerSecret";
import { clearLicenseKeys } from "./commands/clearLicenseKeys";
import { deleteClient } from "./commands/deleteClient";
import { generateOrgCaKeys } from "./commands/generateOrgCaKeys";
import { clearCertificates } from "./commands/clearCertificates";
import { disableUser2fa } from "./commands/disableUser2fa";
import { setServerAdmin } from "./commands/setServerAdmin";
import { exportBlueprints } from "./commands/exportBlueprints";
import { duplicateUsers } from "./commands/duplicateUsers";
import { CLI_VERSION } from "./version";

yargs(hideBin(process.argv))
    .scriptName("pangctl")
    .version(CLI_VERSION)
    .command(setAdminCredentials)
    .command(resetUserSecurityKeys)
    .command(clearExitNodes)
    .command(rotateServerSecret)
    .command(clearLicenseKeys)
    .command(deleteClient)
    .command(generateOrgCaKeys)
    .command(clearCertificates)
    .command(disableUser2fa)
    .command(setServerAdmin)
    .command(exportBlueprints)
    .command(duplicateUsers)
    .demandCommand()
    .help().argv;
