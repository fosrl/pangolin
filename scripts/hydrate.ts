import { ActionsEnum } from "@server/auth/actions";
import {
    actions,
    clients,
    db,
    domains,
    licenseKey,
    exitNodes,
    hostMeta,
    idp,
    idpOidcConfig,
    idpOrg,
    orgs,
    resources,
    roleActions,
    roleResources,
    roles,
    roleSites,
    setupTokens,
    sites,
    userOrgRoles,
    userOrgs,
    users
} from "@server/db";
// Tables below are reached through the namespace so this script still loads
// against older schemas (see scratch/migtest), where some may not exist yet.
import * as schema from "@server/db";
import { randomUUID } from "crypto";

await hydrate();
// the pg pool keeps the event loop alive
process.exit(0);

async function insertIfExists(tableName: string, values: any) {
    const table = (schema as any)[tableName];
    if (!table) {
        console.log(`hydrate: skipping ${tableName} (not in this schema)`);
        return [];
    }
    return db.insert(table).values(values).returning();
}

export async function hydrate() {
    const hostMetaItem = {
        hostMetaId: "f4d8750b-1947-4a2e-b2af-1d1964fa465c",
        createdAt: new Date().getTime()
    };
    await db.insert(hostMeta).values(hostMetaItem);

    const licenseKeyItem = {
        licenseKeyId:
            "U2FsdGVkX1/ki/TbNATaV9gJ7cmafJI6nl6+fHrtSbHhM8uvgSDGh1D/YCctViWANN8PWQUZvBtR2Cyfm+PrlQ==",
        instanceId:
            "U2FsdGVkX1/nVGouk9/SRQ7lwz5iVPglTLVDbmcaRnnMR6bywK8/6b8YuCAMYgVyoOMN736hCZx3slf7GAlaAQ==",
        token: "U2FsdGVkX187nzqDkeXne63srm/aDDHS5mCSlDr80i3cDCixupYO0DhGrICbHupkZMO6RGZTAN4EDzoxyyeKjZHwjNis8krDHqNYWgCb/1YS4SEXdv7qi49AxDkngqU6dwBnyTRUkzrQY+pR9fsJcaHzrgFgZMWKT/m9YDeHyp2NPOJ6nHS7bwTBkzYMCEUSZqIQtYeaBGJZSjyLjScYkzk0ZhMGwEPwp3ZDQAahBw9iLC0s8BEvzQ+xZtODJJ66PTYx9qvLO1JWY70Tr8qPjyjpaoqxjGZou1yfe35b7TXDYtNtSZSMh5Vq02amJ3Ir7HpiVOmglTdvLDDDsHnBmfaI+HA7AY6BvzXinkXqGtFGLRvfzoZ40L9BWYWcHmDf/EAbbHqYW42mrQ+iY3k6xYvzQPCxfCaph6fB0311SmUOzO3evSs2wcSBbxINOFvhQ0Gd8qbq0xsR3NLqEJJWQagJeAkrq4AMUTAUt2o5onM/xBkD6neRp40Wd+gq6YAoUwd0pHLI9aDCZKzWapyjdN7MNEuFaD+gzEMA8OUzxCbPLrpchZHoQVFMP3kG9hmmIQR7HgvKPhXaqEWHsQ9I56unTVHu5Gc3qljkO0+IgguLTRaOxdIrAP5v8rXNqhlWxY6VDvv9SP9DwVnxs6A6t8FQb/CJwMjbyXR0X8Btpl88RlOauSstHgVtsB/wmrZHo2G1R6JfRHxNWHVjYJ89hkgb3S1lF0AOb7ehrS42B2E="
    };
    await db.insert(licenseKey).values(licenseKeyItem);

    const domainItem = {
        domainId: "b4dg4okf48n3s3c",
        baseDomain: "example.com",
        type: "wildcard" as const,
        verified: true
    };
    await db.insert(domains).values(domainItem);

    const exitNodeItem = {
        name: "exit-node-1",
        address: "10.0.0.1/24",
        endpoint: "gerbil.fossorial.io",
        publicKey: "abc123",
        relayPort: 21820,
        listenPort: 51820,
        domainId: domainItem.domainId,
        reachableAt: "gerbil.fossorial.io",
        type: "gerbil"
    };
    await db.insert(exitNodes).values(exitNodeItem);

    const idpItem = {
        name: "Authentik",
        type: "oidc" as const
    };
    await db.insert(idp).values(idpItem);

    const idpConfigItem = {
        variant: "oidc" as const,
        idpId: 1,
        clientId:
            "U2FsdGVkX1+eZW35qhaRzq/PpfMj0kfGjp7ZjhR3K9XW6lV1BL7YTYP1K9QeTb9Pey381f32t88Z7JSL5thPxA==",
        clientSecret:
            "U2FsdGVkX1+QdYQ8rIS6QXijiqfTYVClOyHa4GWNNb/kTkn5xYK6cFjbz+4XtBHOmzKTOt1n6F6WqTusi6jRzpnIVUAuQghb0UPmRH5trjiGNTqBp/wxwuOOF7G24ov6XkDErhee5nEGgVZc5Ab5fQgg5J2F44upvg/7PnVUBrOhru4XGYSo74G/QaiUOoqN879j/AMfYbj0RMaTRrrUPg==",
        authUrl: "https://authentik.tunneled.to/application/o/authorize/",
        tokenUrl: "https://authentik.tunneled.to/application/o/token/",
        identifierPath: "email",
        emailPath: "email",
        namePath: "name",
        scopes: "openid profile email"
    };
    await db.insert(idpOidcConfig).values(idpConfigItem);

    const orgItem = {
        orgId: "home-lab",
        name: "Home Lab",
        subnet: "100.90.128.0/24",
        utilitySubnet: "100.90.128.0/24",
        createdAt: "2025-10-08T20:34:51.830Z"
    };
    await db.insert(orgs).values(orgItem);

    const idpOrgItem = {
        idpId: 1,
        orgId: orgItem.orgId,
        roleMapping: "'Member'"
    };
    await db.insert(idpOrg).values(idpOrgItem);

    const resourceItem = {
        resourceGuid: "14568932-ddd0-4c1c-81e9-3ce915edc3ed",
        orgId: orgItem.orgId,
        niceId: "shabby-cliff-chipmunk",
        name: "Resource 1",
        subdomain: "app",
        fullDomain: "app.example.com",
        domainId: "b4dg4okf48n3s3c",
        ssl: true,
        blockAccess: false,
        sso: true,
        http: true,
        protocol: "tcp",
        proxyPort: null,
        emailWhitelistEnabled: false,
        applyRules: false,
        enabled: true,
        stickySession: false,
        tlsServerName: null,
        setHostHeader: null,
        enableProxy: true,
        // renamed to requestHeaders in 1.24.0; drizzle ignores whichever
        // key is not a column in the schema being hydrated
        headers: JSON.stringify([{ name: "X-Test", value: "1" }]),
        requestHeaders: JSON.stringify([{ name: "X-Test", value: "1" }])
    };
    const [resource] = await db
        .insert(resources)
        .values(resourceItem)
        .returning();

    const siteItem = {
        orgId: orgItem.orgId,
        niceId: "unwieldy-cape-fox",
        name: "Site 01",
        subnet: "0.0.0.0/32",
        type: "local",
        online: true
    };
    const [site] = await db.insert(sites).values(siteItem).returning();

    const adminRoleItem = {
        orgId: orgItem.orgId,
        isAdmin: true,
        name: "Admin",
        description: "Admin role with the most permissions"
    };
    const memberRoleItem = {
        orgId: orgItem.orgId,
        name: "Member",
        description: "Members can only view resources"
    };
    const [adminRole] = await db
        .insert(roles)
        .values(adminRoleItem)
        .returning();
    const [memberRole] = await db
        .insert(roles)
        .values(memberRoleItem)
        .returning();

    const allActions = Object.values(ActionsEnum);
    for (const action of allActions) {
        await db.insert(actions).values({
            actionId: action
        });
    }

    const actionIds = await db.select().from(actions).execute();

    for (const action of actionIds) {
        await db.insert(roleActions).values({
            roleId: adminRole.roleId,
            actionId: action.actionId,
            orgId: orgItem.orgId
        });
    }

    const memberActions = [
        ActionsEnum.getOrg,
        ActionsEnum.listResources,
        ActionsEnum.listSites
    ];
    for (const action of memberActions) {
        await db.insert(roleActions).values({
            roleId: memberRole.roleId,
            actionId: action,
            orgId: orgItem.orgId
        });
    }

    await db.insert(roleResources).values({
        roleId: adminRole.roleId,
        resourceId: resource.resourceId
    });

    await db.insert(roleSites).values({
        roleId: memberRole.roleId,
        siteId: site.siteId
    });

    const setupTokenItem = {
        tokenId: "97p8kce7l364g2y",
        token: "d24ybns08j08m3y2htwvzqrvr0uffpfm",
        used: true,
        dateCreated: "2025-10-08T19:40:58.269Z",
        dateUsed: "2025-10-08T20:33:43.366Z"
    };
    await db.insert(setupTokens).values(setupTokenItem);

    const userItem = {
        userId: "enzlra13nrnuh98",
        email: "milo@pangolin.net",
        username: "milo@pangolin.net",
        type: "internal",
        passwordHash:
            "$argon2id$v=19$m=19456,t=2,p=1$fXZxHWcD8kfCM+S24mXnzQ$+51CHsQf2ISJcnXo4otdTcV2PiSUI9nldANKFHkAK5Y",
        emailVerified: true,
        dateCreated: "2025-10-08T20:33:43.369Z",
        serverAdmin: true
    };
    await db.insert(users).values(userItem);

    const userOrgItem = {
        userId: userItem.userId,
        orgId: orgItem.orgId,
        isOwner: true
    };
    await db.insert(userOrgs).values(userOrgItem);

    await db.insert(userOrgRoles).values({
        userId: userItem.userId,
        orgId: orgItem.orgId,
        roleId: adminRole.roleId
    });

    // Create 100 additional users
    for (let i = 1; i <= 100; i++) {
        const bulkUser = {
            userId: randomUUID(),
            email: `user${i}@pangolin.net`,
            username: `user${i}@pangolin.net`,
            type: "internal",
            passwordHash:
                "$argon2id$v=19$m=19456,t=2,p=1$fXZxHWcD8kfCM+S24mXnzQ$+51CHsQf2ISJcnXo4otdTcV2PiSUI9nldANKFHkAK5Y",
            emailVerified: true,
            dateCreated: new Date().toISOString(),
            serverAdmin: false
        };
        await db.insert(users).values(bulkUser);
        await db.insert(userOrgs).values({
            userId: bulkUser.userId,
            orgId: orgItem.orgId,
            isOwner: false
        });
        await db.insert(userOrgRoles).values({
            userId: bulkUser.userId,
            orgId: orgItem.orgId,
            roleId: memberRole.roleId
        });
    }

    // Create 100 additional sites
    for (let i = 1; i <= 100; i++) {
        await db.insert(sites).values({
            orgId: orgItem.orgId,
            niceId: `site-${i}-${randomUUID().slice(0, 8)}`,
            name: `Site ${i.toString().padStart(3, "0")}`,
            exitNodeSubnet: `10.${Math.floor(i / 256)}.${i % 256}.0/24`,
            type: "newt",
            online: false
        });
    }

    // Create 100 additional roles
    for (let i = 1; i <= 100; i++) {
        await db.insert(roles).values({
            orgId: orgItem.orgId,
            isAdmin: false,
            name: `Role ${i.toString().padStart(3, "0")}`,
            description: `Auto-generated role ${i}`
        });
    }

    // Create 100 machine clients
    for (let i = 1; i <= 100; i++) {
        await db.insert(clients).values({
            orgId: orgItem.orgId,
            niceId: `client-${i}-${randomUUID().slice(0, 8)}`,
            name: `Machine Client ${i.toString().padStart(3, "0")}`,
            subnet: `10.200.${Math.floor(i / 256)}.${i % 256}/32`,
            type: "olm",
            online: false,
            archived: false,
            blocked: false,
            approvalState: "approved"
        });
    }

    await hydrateResourceData(
        resource.resourceId,
        site.siteId,
        orgItem.orgId,
        userItem.userId
    );
}

// Rows for the tables that recent migrations rebuild or alter (targets,
// resourceSessions, resourceAccessToken, siteResources, newt, olms, ...), so
// upgrade tests carry real data through them.
async function hydrateResourceData(
    resourceId: number,
    siteId: number,
    orgId: string,
    userId: string
) {
    const now = Date.now();

    for (let i = 1; i <= 20; i++) {
        await insertIfExists("targets", {
            resourceId,
            siteId,
            ip: `10.0.0.${i}`,
            method: "http",
            port: 8000 + i,
            internalPort: 9000 + i,
            enabled: i % 5 !== 0,
            path: i % 2 ? `/app${i}` : null,
            pathMatchType: i % 2 ? "prefix" : null,
            priority: 100 + i
        });
    }

    await insertIfExists("resourceRules", [
        {
            resourceId,
            priority: 1,
            action: "ACCEPT",
            match: "CIDR",
            value: "10.0.0.0/8"
        },
        {
            resourceId,
            priority: 2,
            action: "DROP",
            match: "PATH",
            value: "/admin/*"
        }
    ]);

    await insertIfExists("resourcePassword", {
        resourceId,
        passwordHash:
            "$argon2id$v=19$m=19456,t=2,p=1$fXZxHWcD8kfCM+S24mXnzQ$+51CHsQf2ISJcnXo4otdTcV2PiSUI9nldANKFHkAK5Y"
    });

    const sessionId = `sess-${randomUUID()}`;
    await insertIfExists("sessions", {
        sessionId,
        userId,
        expiresAt: now + 86_400_000,
        issuedAt: now
    });

    const accessTokenId = `tok-${randomUUID().slice(0, 8)}`;
    await insertIfExists("resourceAccessToken", {
        accessTokenId,
        orgId,
        resourceId,
        userId,
        tokenHash: "migtest-token-hash",
        sessionLength: 3_600_000,
        expiresAt: now + 86_400_000,
        title: "Test token",
        createdAt: now
    });

    for (let i = 1; i <= 10; i++) {
        await insertIfExists("resourceSessions", {
            sessionId: `rsess-${randomUUID()}`,
            resourceId,
            expiresAt: now + 86_400_000,
            sessionLength: 86_400_000,
            doNotExtend: false,
            userSessionId: i % 2 ? sessionId : null,
            accessTokenId: i % 2 ? null : accessTokenId,
            issuedAt: now
        });
    }

    await insertIfExists("newts", {
        newtId: "newt-migtest-1",
        secretHash: "migtest-secret-hash",
        dateCreated: new Date().toISOString(),
        version: "1.10.0",
        siteId
    });

    await insertIfExists("olms", {
        olmId: "olm-migtest-1",
        secretHash: "migtest-secret-hash",
        dateCreated: new Date().toISOString(),
        version: "1.4.0",
        userId
    });

    for (const [i, mode] of (["host", "cidr", "http"] as const).entries()) {
        await insertIfExists("siteResources", {
            orgId,
            siteId, // pre-networks schemas
            niceId: `site-resource-${i}`,
            name: `Site Resource ${mode}`,
            mode,
            scheme: mode === "http" ? "http" : null,
            destination: mode === "cidr" ? "10.10.0.0/16" : "10.0.0.50",
            destinationPort: mode === "http" ? 8080 : null,
            alias: mode === "host" ? "db.internal" : null
        });
    }

    await insertIfExists("labels", [
        { orgId, name: "production", color: "#ff0000" },
        { orgId, name: "staging", color: "#00ff00" }
    ]);
}
