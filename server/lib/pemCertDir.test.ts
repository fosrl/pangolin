import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { certDomains, scanPemCertDir } from "./pemCertDir";

// Self-signed P-256 certificate, valid until 2126. SANs: app.example.com and
// *.example.com. The key is the one that signed this certificate.
const CERT_PEM = `-----BEGIN CERTIFICATE-----
MIIBlTCCATugAwIBAgIUXIFam34mSiuhhKABKaU8Rdrv7MQwCgYIKoZIzj0EAwIw
GjEYMBYGA1UEAwwPYXBwLmV4YW1wbGUuY29tMCAXDTI2MTIxNjE0MjQ1OFoYDzIx
MjYxMTIyMTQyNDU4WjAaMRgwFgYDVQQDDA9hcHAuZXhhbXBsZS5jb20wWTATBgcq
hkjOPQIBBggqhkjOPQMBBwNCAAQKrbaUk8prmV5a7kbP8C56mJuzSvQWeCzHa7KH
EFLmItouPyjp5EOSAUv4r8tquLeWiMID6s5rVFTc2FonA6hTo10wWzAdBgNVHQ4E
FgQU6dY43WxmukAcWW3YCIWDwGRvytgwDwYDVR0TAQH/BAUwAwEB/zApBgNVHREE
IjAggg9hcHAuZXhhbXBsZS5jb22CDSouZXhhbXBsZS5jb20wCgYIKoZIzj0EAwID
SAAwRQIgfGs1s+CDnRcqgD4TOnpHA7YJF0YkFbX/IQhrmwzWfDkCIQCFrjn6mEf0
m8AaeQ11rtjlp0tO9L/GgPEOJlFGYDJKgQ==
-----END CERTIFICATE-----
`;

const KEY_PEM = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQg2s4Wbsql185818YM
9HMn7uzINuv+e3mP3YAYuIKg1yGhRANCAAQKrbaUk8prmV5a7kbP8C56mJuzSvQW
eCzHa7KHEFLmItouPyjp5EOSAUv4r8tquLeWiMID6s5rVFTc2FonA6hT
-----END PRIVATE KEY-----
`;

function makeDir(): string {
    return fs.mkdtempSync(path.join(os.tmpdir(), "pemcertdir-test-"));
}

function testId(): string {
    return crypto.randomBytes(6).toString("hex");
}

function otherKeyPem(): string {
    return crypto
        .generateKeyPairSync("ec", { namedCurve: "P-256" })
        .privateKey.export({ type: "pkcs8", format: "pem" }) as string;
}

test("certDomains returns the SAN DNS names", () => {
    const x509 = new crypto.X509Certificate(CERT_PEM);
    assert.deepEqual(certDomains(x509).sort(), [
        "*.example.com",
        "app.example.com"
    ]);
});

test("scanPemCertDir pairs a certificate with the key in its directory", () => {
    const dir = makeDir();
    try {
        fs.writeFileSync(path.join(dir, "fullchain.pem"), CERT_PEM);
        fs.writeFileSync(path.join(dir, "privkey.pem"), KEY_PEM);
        fs.writeFileSync(path.join(dir, "notes.txt"), "not a certificate");

        const { entries, problems } = scanPemCertDir(dir);
        assert.deepEqual(problems, []);
        assert.equal(entries.length, 1);
        assert.equal(entries[0].keyPem, KEY_PEM);
        assert.equal(entries[0].certPem, CERT_PEM);
        assert.deepEqual(entries[0].domains.sort(), [
            "*.example.com",
            "app.example.com"
        ]);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test("scanPemCertDir finds certificates in subdirectories", () => {
    const dir = makeDir();
    try {
        const sub = path.join(dir, "example.com");
        fs.mkdirSync(sub);
        fs.writeFileSync(path.join(sub, "cert.crt"), CERT_PEM);
        fs.writeFileSync(path.join(sub, "cert.key"), KEY_PEM);

        const { entries, problems } = scanPemCertDir(dir);
        assert.deepEqual(problems, []);
        assert.equal(entries.length, 1);
        assert.equal(entries[0].sourceFile, path.join(sub, "cert.crt"));
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test("scanPemCertDir reports a key that does not match the certificate", () => {
    const dir = makeDir();
    try {
        fs.writeFileSync(path.join(dir, "fullchain.pem"), CERT_PEM);
        fs.writeFileSync(path.join(dir, "other.key"), otherKeyPem());

        const { entries, problems } = scanPemCertDir(dir);
        assert.equal(entries.length, 0);
        assert.equal(problems.length, 1);
        assert.match(problems[0], /does not match certificate/);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test("scanPemCertDir reports a certificate with no key in its directory", () => {
    const dir = makeDir();
    try {
        fs.writeFileSync(path.join(dir, "fullchain.pem"), CERT_PEM);

        const { entries, problems } = scanPemCertDir(dir);
        assert.equal(entries.length, 0);
        assert.equal(problems.length, 1);
        assert.match(problems[0], /no private key found/);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test("scanPemCertDir keeps the key out of the stored certificate chain", () => {
    const dir = makeDir();
    try {
        fs.writeFileSync(path.join(dir, "combined.pem"), CERT_PEM + KEY_PEM);

        const { entries, problems } = scanPemCertDir(dir);
        assert.deepEqual(problems, []);
        assert.equal(entries.length, 1);
        assert.equal(entries[0].certPem, CERT_PEM);
        assert.equal(entries[0].keyPem, KEY_PEM);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test("scanPemCertDir returns a problem, not a throw, for a missing directory", () => {
    const dir = path.join(os.tmpdir(), `pemcertdir-missing-${testId()}`);
    const { entries, problems } = scanPemCertDir(dir);
    assert.deepEqual(entries, []);
    assert.equal(problems.length, 1);
    assert.match(problems[0], /could not read directory/);
});
