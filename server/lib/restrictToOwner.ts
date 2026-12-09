import fs from "fs";

export type RestrictToOwnerResult = {
    restricted: string[];
    failed: { file: string; error: NodeJS.ErrnoException }[];
};

// Sets each file that grants group or other access to mode 0600, readable
// and writable by its owner only. Missing files and directories are skipped.
export function restrictToOwner(files: string[]): RestrictToOwnerResult {
    const result: RestrictToOwnerResult = { restricted: [], failed: [] };
    for (const file of files) {
        try {
            const stat = fs.statSync(file, { throwIfNoEntry: false });
            if (!stat?.isFile() || (stat.mode & 0o077) === 0) {
                continue;
            }
            fs.chmodSync(file, 0o600);
            result.restricted.push(file);
        } catch (error) {
            result.failed.push({
                file,
                error: error as NodeJS.ErrnoException
            });
        }
    }
    return result;
}
