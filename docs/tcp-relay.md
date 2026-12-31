# TCP relay

Some networks block UDP. Sites (**newt**) and clients (**olm**) on them reach their
exit node (**gerbil**) over TCP port 443 instead. The feature spans four repos. This
file covers the whole picture. Code details are in `docs/tcp-relay.md` of each of the
other repos, and gerbil's has the protocol.

## What goes over TCP

| Normally | Used by | Path on the TCP side |
| --- | --- | --- |
| UDP 21820, gerbil's relay port | olm for hole punches and relayed traffic, newt for hole punches | `/relay` |
| UDP 51820, gerbil's WireGuard | newt's tunnel, which carries public resources and relayed clients | `/wireguard` |

Each path switches on its own. The other end needs nothing: a client on TCP can use a
site on UDP and the other way around. Direct connections between a client and a site
stay UDP only. They are tried as before, and don't work where UDP is blocked.

## How it works

1. newt or olm connects to port 443 of the exit node with TLS and the server name
   `relay.gerbil.invalid`.
2. Whatever listens there passes the connection on, still encrypted, to gerbil. That
   is gerbil's own SNI proxy on SaaS nodes. In a self-hosted setup it is Traefik,
   through the router `applyTcpRelay` adds (`server/lib/traefik/tcpRelay.ts`).
3. gerbil ends TLS, answers an HTTP upgrade, and takes the packets out of the
   connection. From there they are handled like ones that came over UDP.

TLS and HTTP only get the traffic past firewalls. The certificate isn't checked,
because WireGuard and the hole punches already encrypt and authenticate everything.

Pangolin sees a made up IPv6 address (`fd70:6774:6370::/48`) as the endpoint of a
client on TCP. It is stored like any other endpoint.

## When it is used

UDP comes first, always. A path moves to TCP when UDP gets no answer and a TCP
connection works. It moves back once UDP answers again.

- Relay port: gerbil replies to the address reflection request (see
  `docs/direct-connections.md`). No reply means no UDP.
- WireGuard port: handshakes that get no answer.

UDP is preferred because TCP delivers everything in order: one lost packet holds up
all traffic in the tunnel until it was sent again, and packets wait in more buffers.
gerbil, newt and olm drop packets early to keep that short, but can't reach into
Traefik's buffers. Direct connections are also UDP only.

Measured on our dev server with the client on TCP, 30ms round trip, relayed both
times:

| | UDP | TCP |
| --- | --- | --- |
| Download, no loss | 42-46 Mbit/s | 40-44 Mbit/s |
| Download, 0.5% loss | 5-8 Mbit/s | 19-26 Mbit/s |
| Ping while downloading, 0.5% loss | 31ms, 95% below 32ms | 233ms, 95% below 363ms |

So a big download can be faster over TCP on a bad link, because the outer connection
replaces lost packets before the one inside notices. Calls, SSH and games suffer.
The numbers are from one small server, with the lossy download measured before the
buffers were made smaller.

olm reports the state as `udpBlocked` in its status API, so that apps can show a
warning.

## Versions

| Old part | What happens |
| --- | --- |
| gerbil | Doesn't answer over TCP, so newt and olm stay on UDP |
| Pangolin with Traefik in front | No router, so the same |
| newt or olm | Never tries TCP |

A gerbil that doesn't know the server name asks Pangolin where to route it.
Pangolin must answer 404 (`isGerbilSni`). The usual "route locally" would send the
connection to Traefik, whose router sends it back to gerbil, forever.

## Limits

- Networks that only allow their own HTTP proxy, or that intercept TLS, aren't
  supported.
- Behind Traefik all connections reach gerbil from one address, and gerbil allows 256
  per address (`GERBIL_MAX_SNI_CONNECTIONS_PER_IP`).
- The Traefik router assumes gerbil's default SNI port, 8443.
