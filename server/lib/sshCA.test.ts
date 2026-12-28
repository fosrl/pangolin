import * as crypto from "crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { generateCA, signPublicKey, InvalidPublicKeyError } from "./sshCA";

// SSH wire format helpers, written independently of sshCA.ts so the tests
// check its output rather than reuse its code.

function sshString(data: Buffer | string): Buffer {
    const buf = typeof data === "string" ? Buffer.from(data, "utf8") : data;
    const len = Buffer.alloc(4);
    len.writeUInt32BE(buf.length, 0);
    return Buffer.concat([len, buf]);
}

function sshMpint(unsigned: Buffer): Buffer {
    let start = 0;
    while (start < unsigned.length - 1 && unsigned[start] === 0) start++;
    let value = unsigned.subarray(start);
    if (value[0] & 0x80) value = Buffer.concat([Buffer.from([0]), value]);
    return sshString(value);
}

function uint32(value: number): Buffer {
    const buf = Buffer.alloc(4);
    buf.writeUInt32BE(value, 0);
    return buf;
}

function uint64(value: bigint): Buffer {
    const buf = Buffer.alloc(8);
    buf.writeBigUInt64BE(value, 0);
    return buf;
}

function line(keyType: string, blob: Buffer): string {
    return `${keyType} ${blob.toString("base64")} test@example`;
}

function ed25519Fields(): Buffer {
    const { publicKey } = crypto.generateKeyPairSync("ed25519");
    const spki = publicKey.export({ type: "spki", format: "der" });
    return sshString(spki.subarray(spki.length - 32));
}

function rsaFields(): Buffer {
    const { publicKey } = crypto.generateKeyPairSync("rsa", {
        modulusLength: 2048
    });
    const jwk = publicKey.export({ format: "jwk" });
    return Buffer.concat([
        sshMpint(Buffer.from(jwk.e!, "base64url")),
        sshMpint(Buffer.from(jwk.n!, "base64url"))
    ]);
}

function ecdsaFields(nodeCurve: string, sshCurve: string): Buffer {
    const { publicKey } = crypto.generateKeyPairSync("ec", {
        namedCurve: nodeCurve
    });
    const jwk = publicKey.export({ format: "jwk" });
    const point = Buffer.concat([
        Buffer.from([0x04]),
        Buffer.from(jwk.x!, "base64url"),
        Buffer.from(jwk.y!, "base64url")
    ]);
    return Buffer.concat([sshString(sshCurve), sshString(point)]);
}

const KEY_TYPES = [
    { keyType: "ssh-ed25519", fieldCount: 1, fields: ed25519Fields },
    { keyType: "ssh-rsa", fieldCount: 2, fields: rsaFields },
    {
        keyType: "ecdsa-sha2-nistp256",
        fieldCount: 2,
        fields: () => ecdsaFields("P-256", "nistp256")
    },
    {
        keyType: "ecdsa-sha2-nistp384",
        fieldCount: 2,
        fields: () => ecdsaFields("P-384", "nistp384")
    },
    {
        keyType: "ecdsa-sha2-nistp521",
        fieldCount: 2,
        fields: () => ecdsaFields("P-521", "nistp521")
    }
];

const OPTIONS = {
    keyId: "alice@site123",
    validPrincipals: ["alice", "site123"],
    validAfter: 1_700_000_000n,
    validBefore: 1_700_000_300n
};

// Parse a certificate the way OpenSSH does, field by field, and check the
// CA signature over the body.
function parseCertificate(
    certLine: string,
    keyFieldCount: number,
    caPublicKeyRaw: Buffer
) {
    const blob = Buffer.from(certLine.split(" ")[1], "base64");
    let offset = 0;
    const str = (): Buffer => {
        const len = blob.readUInt32BE(offset);
        const value = blob.subarray(offset + 4, offset + 4 + len);
        offset += 4 + len;
        return value;
    };
    const u64 = (): bigint => {
        const value = blob.readBigUInt64BE(offset);
        offset += 8;
        return value;
    };

    const certType = str().toString("utf8");
    str(); // nonce
    const keyStart = offset;
    for (let i = 0; i < keyFieldCount; i++) str();
    const keyFields = blob.subarray(keyStart, offset);
    u64(); // serial
    offset += 4; // certificate type (user/host)
    const keyId = str().toString("utf8");
    const principalsBlob = str();
    const validAfter = u64();
    const validBefore = u64();
    str(); // critical options
    str(); // extensions
    const reserved = str();
    str(); // signature key
    const bodyEnd = offset;
    const signatureBlob = str();
    assert.equal(offset, blob.length, "no bytes after the signature");

    const principals: string[] = [];
    for (let p = 0; p < principalsBlob.length;) {
        const len = principalsBlob.readUInt32BE(p);
        principals.push(
            principalsBlob.subarray(p + 4, p + 4 + len).toString("utf8")
        );
        p += 4 + len;
    }

    const sigLen = signatureBlob.readUInt32BE(0);
    const signature = signatureBlob.subarray(8 + sigLen);
    const caKey = crypto.createPublicKey({
        key: Buffer.concat([
            Buffer.from("302a300506032b6570032100", "hex"),
            caPublicKeyRaw
        ]),
        format: "der",
        type: "spki"
    });
    const signatureValid = crypto.verify(
        null,
        blob.subarray(0, bodyEnd),
        caKey,
        signature
    );

    return {
        certType,
        keyFields,
        keyId,
        principals,
        validAfter,
        validBefore,
        reserved,
        signatureValid
    };
}

for (const { keyType, fieldCount, fields } of KEY_TYPES) {
    test(`signs a valid ${keyType} key with the server's fields`, () => {
        const ca = generateCA();
        const keyFields = fields();
        const cert = signPublicKey(
            ca.privateKeyPem,
            line(keyType, Buffer.concat([sshString(keyType), keyFields])),
            OPTIONS
        );

        const parsed = parseCertificate(
            cert.certificate,
            fieldCount,
            ca.publicKeyRaw
        );
        assert.ok(parsed.signatureValid);
        assert.equal(parsed.certType, `${keyType}-cert-v01@openssh.com`);
        assert.deepEqual(parsed.keyFields, keyFields);
        assert.equal(parsed.keyId, OPTIONS.keyId);
        assert.deepEqual(parsed.principals, OPTIONS.validPrincipals);
        assert.equal(parsed.validAfter, OPTIONS.validAfter);
        assert.equal(parsed.validBefore, OPTIONS.validBefore);
        assert.equal(parsed.reserved.length, 0);
    });

    test(`rejects a ${keyType} key with trailing bytes`, () => {
        const ca = generateCA();
        const blob = Buffer.concat([
            sshString(keyType),
            fields(),
            Buffer.from([0])
        ]);
        assert.throws(
            () => signPublicKey(ca.privateKeyPem, line(keyType, blob), OPTIONS),
            (error: unknown) =>
                error instanceof InvalidPublicKeyError &&
                /trailing data/.test(error.message)
        );
    });
}

test("rejects a key carrying forged certificate fields", () => {
    // The shape of the reported attack: certificate fields appended after a
    // valid Ed25519 key, ending in a reserved length that swallows the
    // fields the CA adds.
    const ca = generateCA();
    const forgedFields = Buffer.concat([
        uint64(133713371337n),
        uint32(1),
        sshString("root@pwned"),
        sshString(sshString("root")),
        uint64(0n),
        uint64(0xffffffffffffffffn),
        sshString(""),
        sshString(""),
        uint32(200)
    ]);
    const blob = Buffer.concat([
        sshString("ssh-ed25519"),
        ed25519Fields(),
        forgedFields
    ]);
    assert.throws(
        () =>
            signPublicKey(ca.privateKeyPem, line("ssh-ed25519", blob), OPTIONS),
        InvalidPublicKeyError
    );
});

test("rejects malformed key blobs", () => {
    const ca = generateCA();
    const sign = (keyLine: string) => () =>
        signPublicKey(ca.privateKeyPem, keyLine, OPTIONS);
    const ed25519 = Buffer.concat([sshString("ssh-ed25519"), ed25519Fields()]);

    const cases: Array<[string, string]> = [
        ["no key data", "ssh-ed25519"],
        [
            "truncated key",
            line("ssh-ed25519", ed25519.subarray(0, ed25519.length - 1))
        ],
        [
            "length field past the end",
            line(
                "ssh-ed25519",
                Buffer.concat([sshString("ssh-ed25519"), uint32(0xffffffff)])
            )
        ],
        [
            "truncated length field",
            line(
                "ssh-ed25519",
                Buffer.concat([sshString("ssh-ed25519"), Buffer.from([0, 0])])
            )
        ],
        [
            "short Ed25519 key",
            line(
                "ssh-ed25519",
                Buffer.concat([
                    sshString("ssh-ed25519"),
                    sshString(Buffer.alloc(31))
                ])
            )
        ],
        ["key type mismatch", line("ssh-rsa", ed25519)],
        [
            "ECDSA curve mismatch",
            line(
                "ecdsa-sha2-nistp256",
                Buffer.concat([
                    sshString("ecdsa-sha2-nistp256"),
                    ecdsaFields("P-384", "nistp384")
                ])
            )
        ],
        ["unsupported key type", line("ssh-dss", sshString("ssh-dss"))]
    ];

    for (const [name, keyLine] of cases) {
        assert.throws(sign(keyLine), InvalidPublicKeyError, name);
    }
});
