import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { eq } from "drizzle-orm";
import {
    actionAuditLog,
    actions,
    db,
    logsDb,
    networks,
    newts,
    orgs,
    roleActions,
    roles,
    roleSiteResources,
    roundTripMessageTracker,
    siteNetworks,
    siteResources,
    sites,
    userOrgs,
    users
} from "@server/db";
import { ActionsEnum } from "@server/auth/actions";
import config from "@server/lib/config";
import { encrypt } from "@server/lib/crypto";
import { generateCA } from "@server/lib/sshCA";
import { createTestOrg, deleteTestOrg, testId } from "@test/db";
import { signSshKey } from "./signSshKey";

const userId = testId("user");
const newtId = testId("newt");
const niceId = testId("ssh");
let orgId: string;
let roleId: number;
let createdAction = false;

before(async () => {
    orgId = await createTestOrg();
    const ca = generateCA();
    await db
        .update(orgs)
        .set({
            sshCaPrivateKey: encrypt(
                ca.privateKeyPem,
                config.getRawConfig().server.secret!
            ),
            sshCaPublicKey: ca.publicKeyOpenSSH
        })
        .where(eq(orgs.orgId, orgId));

    await db.insert(users).values({
        userId,
        username: userId,
        type: "internal",
        dateCreated: new Date().toISOString()
    });
    await db.insert(userOrgs).values({ userId, orgId, pamUsername: "p-test" });
    [{ roleId }] = await db
        .insert(roles)
        .values({ orgId, name: "SSH" })
        .returning({ roleId: roles.roleId });

    // The app adds the actions when it starts, so a database that has only
    // been migrated doesn't have them.
    const inserted = await db
        .insert(actions)
        .values({ actionId: ActionsEnum.signSshKey })
        .onConflictDoNothing()
        .returning();
    createdAction = inserted.length > 0;
    await db
        .insert(roleActions)
        .values({ roleId, orgId, actionId: ActionsEnum.signSshKey });

    const [{ networkId }] = await db
        .insert(networks)
        .values({ orgId, scope: "resource" })
        .returning({ networkId: networks.networkId });
    const [{ siteId }] = await db
        .insert(sites)
        .values({ orgId, niceId: testId("site"), name: "site", type: "newt" })
        .returning({ siteId: sites.siteId });
    await db.insert(siteNetworks).values({ siteId, networkId });
    await db.insert(newts).values({
        newtId,
        siteId,
        secretHash: "not-a-real-hash",
        dateCreated: new Date().toISOString()
    });
    const [{ siteResourceId }] = await db
        .insert(siteResources)
        .values({
            orgId,
            networkId,
            niceId,
            name: "ssh",
            mode: "ssh",
            destination: "192.0.2.1",
            pamMode: "push"
        })
        .returning({ siteResourceId: siteResources.siteResourceId });
    await db.insert(roleSiteResources).values({ roleId, siteResourceId });
});

after(async () => {
    await db
        .delete(roundTripMessageTracker)
        .where(eq(roundTripMessageTracker.wsClientId, newtId));
    if (orgId) {
        await logsDb
            .delete(actionAuditLog)
            .where(eq(actionAuditLog.orgId, orgId));
        await deleteTestOrg(orgId);
    }
    await db.delete(users).where(eq(users.userId, userId));
    if (createdAction) {
        await db
            .delete(actions)
            .where(eq(actions.actionId, ActionsEnum.signSshKey));
    }
});

function ed25519Key(trailing = Buffer.alloc(0)): string {
    const { publicKey } = crypto.generateKeyPairSync("ed25519");
    const spki = publicKey.export({ type: "spki", format: "der" });
    const blob = Buffer.concat([
        Buffer.from([0, 0, 0, 11]),
        Buffer.from("ssh-ed25519"),
        Buffer.from([0, 0, 0, 32]),
        spki.subarray(spki.length - 32),
        trailing
    ]);
    return `ssh-ed25519 ${blob.toString("base64")}`;
}

async function sign(publicKey: string) {
    const req = {
        user: { userId, username: userId },
        params: { orgId },
        body: { publicKey, resource: niceId },
        query: {},
        headers: {},
        userOrgRoleIds: [roleId]
    } as unknown as Request;

    let status: number | undefined;
    let body: any;
    const res = {
        status(code: number) {
            status = code;
            return this;
        },
        send(value: unknown) {
            body = value;
            return this;
        }
    } as unknown as Response;

    let nextArg: any = "next not called";
    await signSshKey(req, res, ((arg?: unknown) => {
        nextArg = arg;
    }) as NextFunction);

    const messages = await db
        .select()
        .from(roundTripMessageTracker)
        .where(eq(roundTripMessageTracker.wsClientId, newtId));
    return { nextArg, status, body, messageCount: messages.length };
}

test("a malformed public key gets a 400 and nothing is sent to the site", async () => {
    const { nextArg, status, messageCount } = await sign(
        ed25519Key(Buffer.from([0]))
    );
    assert.equal(status, undefined);
    assert.equal(nextArg?.status, 400);
    assert.match(nextArg.message, /^Invalid SSH public key: /);
    assert.equal(messageCount, 0);
});

test("a valid public key is signed and sent to the site", async () => {
    const { nextArg, status, body, messageCount } = await sign(ed25519Key());
    assert.equal(nextArg, "next not called");
    assert.equal(status, 200);
    assert.match(body.data.certificate, /^ssh-ed25519-cert-v01@openssh\.com /);
    assert.equal(messageCount, 1);
});
