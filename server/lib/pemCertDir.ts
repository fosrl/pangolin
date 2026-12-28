import fs from "fs";
import path from "path";
import crypto from "crypto";

// Scans a directory of externally issued PEM certificates (for example
// wildcard certs from acme.sh or a corporate CA that Traefik loads through its
// file provider). Kept free of app imports so it can be unit tested directly.

const CERT_BLOCK =
    /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/;
const CERT_BLOCK_GLOBAL = new RegExp(CERT_BLOCK.source, "g");
const KEY_BLOCK =
    /-----BEGIN ([A-Z0-9 ]*)?PRIVATE KEY-----[\s\S]+?-----END \1?PRIVATE KEY-----/;
const MAX_FILE_BYTES = 1024 * 1024;

export type PemCertEntry = {
    /** Path of the file that holds the certificate (chain). */
    sourceFile: string;
    /** Full PEM content of the certificate file, including any chain. */
    certPem: string;
    keyPem: string;
    x509: crypto.X509Certificate;
    /** Every hostname the certificate covers: SAN DNS names, else the CN. */
    domains: string[];
};

export type PemCertScanResult = {
    entries: PemCertEntry[];
    /** One message per problem file. Callers log these and dedupe them. */
    problems: string[];
};

/**
 * Hostnames covered by a certificate. Uses the DNS entries of the subject
 * alternative name, falling back to the subject common name when there are none.
 */
export function certDomains(x509: crypto.X509Certificate): string[] {
    const domains = new Set<string>();
    if (x509.subjectAltName) {
        for (const part of x509.subjectAltName.split(",")) {
            const trimmed = part.trim();
            if (trimmed.startsWith("DNS:")) {
                const name = trimmed.slice(4).trim().toLowerCase();
                if (name) domains.add(name);
            }
        }
    }
    if (domains.size === 0 && x509.subject) {
        const cn = x509.subject
            .split("\n")
            .find((line) => line.startsWith("CN="));
        if (cn) domains.add(cn.slice(3).trim().toLowerCase());
    }
    return [...domains];
}

function readPemFile(filePath: string): string | null {
    try {
        const stat = fs.statSync(filePath);
        if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return null;
        const content = fs.readFileSync(filePath, "utf8");
        if (!content.includes("-----BEGIN ")) return null;
        return content;
    } catch {
        return null;
    }
}

function stemOf(fileName: string): string {
    return path.parse(fileName).name.toLowerCase();
}

/**
 * Pairs each certificate file in one directory with a private key. A key in
 * the same file wins. Otherwise the key whose file name has the same stem
 * (cert.pem and cert.key) is used. Otherwise the directory's only key is used.
 */
function pairDirectory(
    dirPath: string,
    fileNames: string[],
    problems: string[]
): PemCertEntry[] {
    const certFiles: { name: string; content: string }[] = [];
    const keyFiles: { name: string; key: string }[] = [];

    for (const name of fileNames) {
        const content = readPemFile(path.join(dirPath, name));
        if (!content) continue;
        if (CERT_BLOCK.test(content)) {
            certFiles.push({ name, content });
        }
        const keyMatch = content.match(KEY_BLOCK);
        if (keyMatch) {
            keyFiles.push({ name, key: keyMatch[0] + "\n" });
        }
    }

    const entries: PemCertEntry[] = [];
    for (const cert of certFiles) {
        const sameFileKey = keyFiles.find((k) => k.name === cert.name);
        const stemKey = keyFiles.find(
            (k) => stemOf(k.name) === stemOf(cert.name)
        );
        const onlyKey = keyFiles.length === 1 ? keyFiles[0] : undefined;
        const key = sameFileKey ?? stemKey ?? onlyKey;

        const filePath = path.join(dirPath, cert.name);
        if (!key) {
            problems.push(`no private key found for certificate "${filePath}"`);
            continue;
        }

        // Keep only the certificate blocks, so a combined cert+key file does
        // not store its key in the certificate column.
        const certBlocks = cert.content.match(CERT_BLOCK_GLOBAL) ?? [];
        const leafPem = certBlocks[0];
        if (!leafPem) continue;
        const chainPem = certBlocks.join("\n") + "\n";
        let x509: crypto.X509Certificate;
        let keyObject: crypto.KeyObject;
        try {
            x509 = new crypto.X509Certificate(leafPem);
        } catch (err) {
            problems.push(`invalid X.509 certificate "${filePath}": ${err}`);
            continue;
        }
        try {
            keyObject = crypto.createPrivateKey(key.key);
        } catch (err) {
            problems.push(`invalid private key for "${filePath}": ${err}`);
            continue;
        }
        if (!x509.checkPrivateKey(keyObject)) {
            problems.push(
                `private key does not match certificate "${filePath}"`
            );
            continue;
        }

        const domains = certDomains(x509);
        if (domains.length === 0) {
            problems.push(`no hostnames found in certificate "${filePath}"`);
            continue;
        }

        entries.push({
            sourceFile: filePath,
            certPem: chainPem,
            keyPem: key.key,
            x509,
            domains
        });
    }
    return entries;
}

/**
 * Walks `rootDir` recursively. Each directory's certificate files are paired
 * with its private keys. Files that are not PEM are ignored silently.
 */
export function scanPemCertDir(rootDir: string): PemCertScanResult {
    const result: PemCertScanResult = { entries: [], problems: [] };

    let dirents: fs.Dirent[];
    try {
        dirents = fs.readdirSync(rootDir, { withFileTypes: true });
    } catch (err) {
        result.problems.push(`could not read directory "${rootDir}": ${err}`);
        return result;
    }

    const fileNames: string[] = [];
    for (const dirent of dirents) {
        const fullPath = path.join(rootDir, dirent.name);
        if (dirent.isDirectory()) {
            const sub = scanPemCertDir(fullPath);
            result.entries.push(...sub.entries);
            result.problems.push(...sub.problems);
        } else if (dirent.isFile()) {
            fileNames.push(dirent.name);
        }
    }

    result.entries.push(...pairDirectory(rootDir, fileNames, result.problems));
    return result;
}
