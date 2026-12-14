<div align="center">
    <h2>
    <a href="https://pangolin.net/">
        <picture>
            <source media="(prefers-color-scheme: dark)" srcset="public/logo/word_mark_white.png">
            <img alt="Pangolin Logo" src="public/logo/word_mark_black.png" width="350">
        </picture>
    </a>
    </h2>
</div>

<div align="center">
  <h5>
      <a href="https://pangolin.net/">
        Website
      </a>
      <span> | </span>
      <a href="https://docs.pangolin.net/">
        Documentation
      </a>
      <span> | </span>
      <a href="mailto:contact@pangolin.net">
        Contact Us
      </a>
  </h5>
</div>

<div align="center">

[![Discord](https://img.shields.io/discord/1325658630518865980?logo=discord&style=flat-square)](https://discord.gg/HCJR8Xhme4)
[![Slack](https://img.shields.io/badge/chat-slack-yellow?style=flat-square&logo=slack)](https://pangolin.net/slack)
[![Docker](https://img.shields.io/docker/pulls/fosrl/pangolin?style=flat-square)](https://hub.docker.com/r/fosrl/pangolin)
![Stars](https://img.shields.io/github/stars/fosrl/pangolin?style=flat-square)
[![YouTube](https://img.shields.io/badge/YouTube-red?logo=youtube&logoColor=white&style=flat-square)](https://www.youtube.com/@pangolin-net)

</div>

<p align="center">
    <strong>
        Get started with Pangolin Cloud at <a href="https://app.pangolin.net/auth/signup">app.pangolin.net</a>
    </strong>
</p>

Pangolin lets your users reach private apps, servers, and AI models from anywhere, without opening ports or putting anything on the public internet. It also protects your infrastructure and your users from threats on the internet. It's open source, and you can self-host it or use our cloud.

People sign in with their account and get only what their role allows: a web app, an SSH terminal, a remote desktop, a database. Open it from a link in the browser, or install the client to connect like a VPN, but only to the things you've been given. All access is logged and is auditable. It covers what teams usually buy from Cloudflare, Zscaler, or Palo Alto, in one open platform built on WireGuard®.

### What you get

* **A reverse proxy with sign-in built in**: put web apps, terminals, and remote desktops on your own domain with automatic HTTPS, and users open them from a link in the browser. Nothing to install, no open ports.
* **A VPN replacement**: users connect only to what they're allowed to use, not your whole network, so a stolen password can't be used to roam around.
* **One place to manage people**: sync users and roles from your identity provider, and remove someone everywhere at once.
* **A record of who accessed what**: every access is logged with who, what, and when.
* **Control over AI use**: put roles, spending limits, and history in front of cloud and self-hosted AI models, so AI agents follow the same rules as people.
* **Safer browsing on every device**: block ads, malware, and unwanted sites at home, in the office, or on the road.

## Installation

- Get started for free with [Pangolin Cloud](https://app.pangolin.net/).
- Or, check out the [quick install guide](https://docs.pangolin.net/self-host/quick-install) for how to self-host Pangolin.
- Or, deploy in minutes from a prebuilt image on [AWS or DigitalOcean](https://docs.pangolin.net/self-host/one-click-deploy):
  - **AWS:** Community and Enterprise AMIs for x86 and Graviton. Configure at launch with user-data or CloudFormation.
  - **DigitalOcean:** install from the [DigitalOcean marketplace](https://marketplace.digitalocean.com/apps/pangolin-ce-1?refcode=edf0480eeb81) for a one-click pre-configured installer.

<img src="public/screenshots/hero.png" alt="Pangolin" width="100%" />

## Deployment Options

- **Pangolin Cloud** - Fully managed service with no infrastructure required.
- **Self-Host: Community Edition** - Free, open-source, and licensed under AGPL-3.
- **Self-Host: Enterprise Edition** - Open-core, and licensed under Fossorial Commercial License. Free for personal and hobbyist use, and for businesses making less than \$100K USD gross annual revenue.

## Key Features

### Connect remote networks with sites and NAT traversal

Pangolin's site connectors provide gateways into networks so you can access any networked resources. Sites use outbound tunnels and intelligent NAT traversal to make networks behind restrictive firewalls available for authorized access without public IPs or open ports. Easily deploy a site as a binary or container on any platform.

* Lightweight user-space connector runs anywhere
* Punches through any firewall
* Doesn't require open ports or a public IP
* Strict network segmentation
* WireGuard-based
* Get alerts when a device or network resource goes down

<img src="public/screenshots/sites.png" alt="Sites" width="100%" />

### Browser-based reverse proxy access

Expose HTTPS web applications and connect to VNC, RDP, and SSH entirely in the browser through identity and context-aware tunneled reverse proxies. Users access resources with authentication and granular access control without installing a client. Pangolin handles routing, load balancing, health checking, and automatic SSL certificates without exposing your network directly to the internet.

* Expose a web panel anywhere
* Access via any web browser
* Single sign-on across all resources
* HTTPS resources
* Remote desktop in the browser with VNC and RDP
* In-browser SSH terminal with privileged access management (PAM)
* PIN codes, passcodes, email OTP, geoblocking, allow-lists, and more

<img src="public/clip.gif" alt="Reverse proxy access" width="100%" />

### Client-based private resource access

Access private resources like SSH servers, databases, RDP, and entire network ranges through Pangolin clients. Intelligent NAT traversal enables connections even through restrictive firewalls, while DNS aliases provide friendly names and fast connections to resources across all your sites. Add redundancy by routing traffic through multiple connectors in your network.

* Peer-to-peer with intelligent NAT traversal
* Hosts/IPs and port ranges
* Network ranges/CIDRs
* Friendly DNS aliases for network addresses
* Privileged access management (PAM) with SSH resources
* Private HTTPS resources only accessible on the private network
* Desktop and mobile clients for macOS, Windows, Linux, iOS, and Android, with a searchable list of every resource you can reach

<p align="center">
    <img src="public/screenshots/client-resources-mac.png" alt="Pangolin client on macOS with resources list" width="37%" />
    <img src="public/screenshots/client-resources-windows.jpeg" alt="Pangolin client on Windows with resources list" width="44%" />
    <img src="public/screenshots/client-resources-ios.png" alt="Pangolin client on iOS with resources list" width="17%" />
</p>

<img src="public/screenshots/private-resources.png" alt="Private resources" width="100%" />
<img src="public/screenshots/user-devices.png" alt="User devices" width="100%" />

### Identity-aware AI gateway

Put an identity-aware proxy in front of public cloud (OpenAI, Anthropic, Gemini, etc.) and self-hosted model servers (Ollama, vLLM, Mistral, etc.) so coding agents and AI clients call a single Pangolin URL. Publish it as a public resource with personal API keys, or keep it private on a client tunnel where the connected client is the credential for keyless access. Budgets, session history, and usage analytics sit in front of every call.

* Access self-hosted models (vLLM, Ollama, etc) alongside cloud models (OpenAI, Anthropic, etc) in one place
* Keyless access by authenticating users with the Pangolin desktop client
* Or, provide users with personal API keys
* Control costs and token usage by setting budgets
* Audit with detailed session history and analytics
* Integrate AI clients and coding agents (Claude Code, Codex, OpenCode, etc)

<img src="public/screenshots/ai-providers.png" alt="AI Providers" width="100%" />
<img src="public/screenshots/ai-gateway-session-logs.png" alt="AI Session Logs" width="100%" />

### Give users and roles access to resources

Use Pangolin's built-in users or bring your own identity provider and set up role-based access control (RBAC). Grant users access to specific resources, not entire networks. Unlike traditional VPNs that expose full network access, Pangolin's zero-trust model ensures users can only reach the applications, services, and routes you explicitly define.

* Bring your existing identity provider (IdP) or use Pangolin identities
* Sync users and roles from your IdP
* User- and role-based access control
* Full network audit and access logs

<img src="public/screenshots/users.png" alt="Users from identity provider with roles" width="100%" />

### Internet security with DNS filtering

Protect devices on the open internet, not just on the way to your resources. The Pangolin client already runs a DNS resolver on every connected device, and that resolver filters lookups before any connection is attempted. Policy is set on roles, so a user gets the same filtering on every device they sign in on, whether they're at the office, at home, or on hotel Wi-Fi. There's no appliance to install and no traffic hairpinned through a central filter.

* Block ads, trackers, and known malware domains
* Filter built-in categories per role: gambling, adult content, social media, and misinformation
* Write your own block and allow lists, or subscribe to published lists by URL
* Show users a placeholder page explaining why a site is blocked and who to contact
* See what devices look up, what was blocked, and which list blocked it with DNS query logs and analytics
* Replace a Pi-hole or AdGuard Home box with filtering that follows your devices away from home

<img src="public/screenshots/dns-filtering-role.png" alt="DNS filtering on a role" width="100%" />
<img src="public/screenshots/dns-placeholder-page.png" alt="Blocked by Pangolin placeholder page" width="100%" />
<img src="public/screenshots/dns-analytics.png" alt="DNS analytics" width="100%" />

### Find and launch resources from a personalized home page

Give users a landing page to quickly find and open the resources they can access. Resources are grouped by site or label, searchable, and filterable, with grid or list views. Saved views capture filters, grouping, and layout as personal or organization-wide defaults.

* Single place for admins and non-admins to see accessible resources
* Create reusable views for common access patterns

<img src="public/screenshots/resource-launcher.png" alt="Resource Launcher" width="100%" />
<img src="public/screenshots/resource-launcher-expanded.png" alt="Resource Launcher Details Panel" width="100%" />

## Download Clients

Download the Pangolin client for your platform:

- [Mac](https://pangolin.net/downloads/mac)
- [Windows](https://pangolin.net/downloads/windows)
- [Linux](https://pangolin.net/downloads/linux)
- [iOS](https://pangolin.net/downloads/ios)
- [Android](https://pangolin.net/downloads/android)

## Get Started

### Sign up now

Create a free account at [app.pangolin.net](https://app.pangolin.net) to get started with Pangolin Cloud.

### Check out the docs

We encourage everyone to read the full documentation first, which is
available at [docs.pangolin.net](https://docs.pangolin.net). This README provides only a very brief subset of
the docs to illustrate some basic ideas.

## Licensing

Pangolin is dual licensed under the AGPL-3 and the [Fossorial Commercial License](https://pangolin.net/fcl). For inquiries about commercial licensing, please contact us at [contact@pangolin.net](mailto:contact@pangolin.net).

## Contributions

Please see [CONTRIBUTING](./CONTRIBUTING.md) in the repository for guidelines and best practices.
