# Direct connections between clients and sites

How a client (**olm**) and a site (**newt**) end up talking to each other
without the relay (**gerbil**), and why it was built this way. The feature spans
four repos. This file covers the whole picture and the protocol. The code
details of the other repos are in:

- olm: `docs/direct-connections.md`, and `docs/windows-ipv6.md` for the part that isn't built yet
- newt: `docs/direct-connections.md`
- gerbil: `docs/address-reflection.md`

## Which path is used

| Path | When |
| --- | --- |
| Local endpoint | One of the addresses the site reported in `localEndpoints` answers olm's probes. LAN addresses, public IPv6 and router mapped ports are all in this list. |
| Hole punched | No local endpoint answers, but the endpoint gerbil saw for the site does. |
| Relay | Neither works. Traffic goes through gerbil, over UDP or, if the network blocks that, over TCP 443 (`docs/tcp-relay.md`). |

olm decides. It probes, switches its own WireGuard peer, and tells the server
afterwards (local) or asks for the change (relay and unrelay).

IPv6 is preferred even when hole punched IPv4 works. LAN addresses normally come
before both, because the site lists them first.

## The four mechanisms

### 1. Local endpoints

Newt sends its `localEndpoints` with `newt/wg/get-config`, and they are stored as
JSON in `sites.localEndpoints`. olm probes them in order, and switches to the
first that answers. It then sends `olm/wg/local`, and the server sets the peer's
endpoint on the newt to `""`, so WireGuard there follows wherever the client's
packets come from.

Public IPv6 and mapped ports reuse this. That is why olms from before this
feature can use them: they already probe whatever is in the list.

### 2. Relay to direct

A site sends nothing towards the endpoint of a relayed client, so its NAT drops
the client's probes, and olm alone rarely notices that a direct connection has
become possible. So olm asks for a punch now and then, the server tells both
sides at the same moment, and olm probes for 3 seconds. After 3 successes in a
row it asks to be unrelayed. Traffic stays on the relay until then.

The server also starts a punch itself for relayed pairs when gerbil reports a new
endpoint for the client or the site (`server/routers/gerbil/updateHolePunch.ts`).

### 3. IPv6

Hole punches go over IPv4 on a dual-stack host, so the endpoint in the database
says nothing about IPv6. Each side finds its own public IPv6 endpoint:

1. It asks gerbil over IPv6 which address it sees (address reflection).
2. If no gerbil gives a usable answer, it uses the address the host sends IPv6
   from.

The site adds its address to `localEndpoints`. The client sends its own along with
`olm/wg/punch`, so the site can open its firewall for it. With no firewall at the
site, olm's normal probing of the list is enough and no punch is needed.

### 4. Port mapping

Newt asks the router to forward its UDP port with PCP, then NAT-PMP, then UPnP,
and adds the public address to the end of `localEndpoints`. This helps clients
behind a symmetric NAT, where hole punching fails.

## Protocol

| Message | From, to | Data |
| --- | --- | --- |
| `newt/wg/local-endpoints` | newt, server | `{localEndpoints}`, sent when they change after the last get-config |
| `olm/wg/peer/local-endpoints` | server, olm | `{siteId, localEndpoints}` |
| `olm/wg/punch` | olm, server | `{siteIds, endpoints?}`. `endpoints` has the client's public IPv6 as `[addr]:port`; the server uses at most 2 |
| `newt/wg/peer/punch` | server, newt | `{peers: [{publicKey, endpoint}]}`. A client can be listed more than once, with an endpoint per address family |
| `olm/wg/peer/punch` | server, olm | `{siteIds, endpoints}`, two lists in the same order. An empty endpoint means: only try this site over IPv6 |

None of these carry a config version. They aren't configuration, and a lost one
only delays the next try.

Address reflection is a UDP exchange with gerbil's relay port:

- Request, 96 bytes: `{"ephemeralPublicKey":"reflect","id":"<base64 of 8 bytes>","pad":"000..."}`
- Reply: `PANGOLIN_ADDR_RSP`, the 8 id bytes, then `ip:port` as text

## Server code

| File | What it does |
| --- | --- |
| `server/routers/olm/punchMessages.ts` | Decides which pairs to punch and builds the messages. No database access. Tested in `punchMessages.test.ts` |
| `server/routers/olm/punchPeers.ts` | Loads the pairs, applies the cooldown and sends |
| `server/routers/olm/handleOlmPunchMessage.ts` | Handles `olm/wg/punch`, at most 256 sites per message |
| `server/routers/newt/handleNewtLocalEndpointsMessage.ts` | Stores changed local endpoints |
| `server/routers/newt/localEndpoints.ts` | Sends them to the site's connected clients |
| `server/routers/newt/handleNewtGetConfigMessage.ts` | Does the same when a get-config brings different ones. A restarted newt usually has a new random port |

Things to keep in mind:

- The endpoint of a pair is only punched if the public key gerbil saw it with is
  the client's current one. Otherwise it belongs to an earlier session.
- A pair is punched at most once per 5 seconds. IPv6 has its own cooldown key, so
  a punch that couldn't include IPv6 doesn't hold up one that can.
- JIT pairs that aren't connected are skipped.
- `punchPeers` reads from the primary, because callers have often just written
  the endpoint.
- Client IPv6 endpoints come from the client. They are only accepted if
  `ipaddr.js` calls the address `unicast`, since the site will send packets
  there. Documentation addresses (`2001:db8::/32`) are rejected, which matters
  when writing tests.
- There is no schema change.

## Compatibility

Every mix of old and new server, site, client and gerbil has to keep working:

- All sides ignore websocket messages they don't know.
- olm sends `olm/wg/punch` only if the server is 1.29.0 or later
  (`minPunchVersion` in olm's `websocket/version.go`).
- A gerbil without reflection drops the request, because the key in it is
  invalid. The sender then uses the host's own address.

| Mix | Result |
| --- | --- |
| New server, site and client | IPv6, mapped ports and relay to direct |
| Old client, new site | Mapped ports work. IPv6 works only if the site's firewall lets the client's packets in, since nothing punches it |
| New site, old server | The server knows only what the last get-config had. An address found later isn't passed on until the next one |
| Old site or old server | Hole punched IPv4 or relay, as before |
| Old gerbil, or gerbil without IPv6 | IPv6 works, except for a site or client behind NAT66 |

## Decisions

| Decision | Reason |
| --- | --- |
| Address reflection instead of a gerbil setting for "has IPv6" | Nothing to configure or get wrong. A gerbil container without IPv6 sees Docker's bridge address as the sender, and the sender ignores any answer that isn't public IPv6 |
| Reuse `localEndpoints` for IPv6 and mapped ports | Existing olms already probe it, and no schema change is needed |
| Prefer IPv6 to hole punched IPv4 | There is no NAT mapping to keep alive. It falls back to IPv4 and then the relay |
| Port mapping on by default, for sites only | Sites are what clients connect to. Clients move between networks and would open ports on routers that aren't theirs. `--disable-port-mapping` turns it off |
| The server coordinates the punches | Both sides have to send at about the same time, and only the server can reach both |
| Traffic stays on the relay until probes succeed | Trying for a direct connection never interrupts a working one |
| The punch cooldown and message building are separate from the config version | A punch is worthless a few seconds later, so it shouldn't be replayed |

## Known gaps

- Windows clients don't use IPv6 yet. See `docs/windows-ipv6.md` in olm.
- The macOS CLI in full-tunnel mode doesn't get direct IPv6: its socket isn't
  tied to an interface, so probes go into the tunnel.
- Newt in a Docker bridge network can't reach the router, so port mapping needs
  host networking.
- Probes are small packets. A path that drops large ones would still look fine.

## What has been tested

Tested on 2026-12-24 in Linux network namespaces, with the real newt and olm
against a real server:

- stateful IPv6 firewalls on both sides, with IPv4 blocked: IPv6 in 3 to 5s
- IPv6 lost: back on IPv4 after about 7s. IPv6 restored: used again within seconds
- site restarted on another port: IPv6 again after about 10s
- a site behind NAT66, using a standalone program running gerbil's relay code
- gerbil in Docker without IPv6, and an exit node without an AAAA record
- PCP and UPnP against `miniupnpd` with the client behind a symmetric NAT, and
  the mapping removed when newt stops
- all 8 mixes of old and new server, site and client, with IPv4 open and blocked

Not tested: real home routers, the real IPv6 internet, NAT-PMP on its own, lease
renewal, large transfers, long-running connections, and packet loss during a
switch.

When you change the protocol, test the version mixes again. When you test whether
a blocked path recovers, keep it blocked for more than 30 seconds after the last
packet. A leftover conntrack entry otherwise lets it succeed by luck.
