# Hoodlum Fighter: security and hardening

Hoodlum Fighter (`hoodlum-fighter`) is a public web game. Anyone who can reach the
port can load the client, play and submit high scores. This document
describes what we defend against, the layers that do it (from the browser
down to the kernel), and how to check each layer on a running system.

The short version: **install with `scripts/install.sh`, put TLS in front
(`scripts/letsencrypt.sh` or `scripts/gen-selfsigned.sh`), and run through
the [verification checklist](#13-verification-checklist).**

Contents:

1. [Threat model](#1-threat-model)
2. [Layers at a glance](#2-layers-at-a-glance)
3. [HTTP and browser](#3-http-and-browser)
4. [High score integrity](#4-high-score-integrity)
5. [In-process sandbox](#5-in-process-sandbox)
6. [systemd](#6-systemd)
7. [SELinux](#7-selinux)
8. [AppArmor](#8-apparmor)
9. [Capabilities: binding to ports 80 and 443](#9-capabilities-binding-to-ports-80-and-443)
10. [TLS](#10-tls)
11. [Other ways to run it](#11-other-ways-to-run-it): reverse proxy, Docker, arcade launcher
12. [Build and supply chain](#12-build-and-supply-chain)
13. [Verification checklist](#13-verification-checklist)
14. [Reporting vulnerabilities](#14-reporting-vulnerabilities)

## 1. Threat model

| Asset | Threats |
|-------|---------|
| High score tables | Forged or replayed score submissions, impossible scores, offensive or spoofing names (bidi/zero-width characters), table flooding |
| Players' browsers | XSS through a name in the score table, clickjacking, content injection, leaking the page URL to third parties |
| The host | Remote code execution through a bug in the server or in a Go library, followed by file access, outbound connections (pivoting, crypto mining, data exfiltration), persistence or privilege escalation |
| Secrets | `secret.key` (signs score tokens) and the TLS private key |
| Availability | Request floods, slowloris, huge bodies, connection exhaustion, memory or CPU exhaustion |

**Attackers:** any anonymous client on the network, with a modified game
client or a script talking to the API directly. The client is fully under
the attacker's control, so **nothing the client says is trusted**.

**Out of scope:** volumetric (network level) denial of service, a malicious
administrator or root on the host, and perfect anti-cheat. A determined
player can always automate *playing* the game; the server only makes sure
that a score is plausible for a game that really ran on this server for as
long as it claims.

**Design principles:**

- defence in depth: each layer assumes the one above it has failed;
- least privilege: no root, no capabilities, no outbound network, no exec;
- small attack surface: a single static binary with the web client
  embedded, no CGO, no interpreter, no database server, no third-party
  requests from the browser.

## 2. Layers at a glance

```
 browser   strict CSP (default-src 'self', no inline script) · frame-ancestors · nosniff
           Referrer-Policy no-referrer · Permissions-Policy · COOP/CORP · HSTS
 HTTP      TLS 1.2+ · rate limits · body/header size limits · timeouts · input validation
 game      HMAC-signed single-use score tokens · plausibility checks against elapsed time
 process   user switch · no_new_privs · Landlock (fs + TCP) · capability drop · seccomp (TSYNC)
 service   systemd: ProtectSystem=strict, NoExecPaths=/, PrivateUsers, SocketBindAllow,
           SystemCallFilter, MemoryDenyWriteExecute, resource limits …  (exposure ≈ 1.3)
 MAC       SELinux domain hoodlum_t (no name_connect)  ·  or AppArmor profile "hoodlum-fighter"
```

## 3. HTTP and browser

**Security headers.** Every response carries:

| Header | Value / purpose |
|--------|-----------------|
| `Content-Security-Policy` | `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; media-src 'self' blob:; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'`. No inline scripts or styles, no `eval`, no third-party hosts: everything is served from the binary. `frame-ancestors` comes from `frameAncestors`. |
| `X-Content-Type-Options` | `nosniff` |
| `Referrer-Policy` | `no-referrer` |
| `Permissions-Policy` | `camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), hid=(), browsing-topics=()` |
| `Cross-Origin-Opener-Policy` | `same-origin` |
| `Cross-Origin-Resource-Policy` | `same-origin` |
| `X-Permitted-Cross-Domain-Policies` | `none` |
| `X-Frame-Options` | `SAMEORIGIN` while `frameAncestors` is the default `'self'` (for old browsers) |
| `Strict-Transport-Security` | `max-age=63072000; includeSubDomains` with TLS and `tls.hsts` (see [TLS](#10-tls)) |
| `Cache-Control` | `no-store` on API responses |

Only `GET`, `HEAD` and `POST` are accepted; other methods get `405`.

**Framing.** By default (`"frameAncestors": ["'self'"]`) the game cannot
be framed by any other site (clickjacking). If you embed it in your own
page, add exactly that origin, e.g.
`"frameAncestors": ["'self'", "https://games.example.org"]`; use
`["'none'"]` to forbid framing entirely. Under the [arcade launcher](#arcade-launcher) the
launcher's gateway rewrites `frame-ancestors` to its own origin, so no
change is needed there.

**Output encoding.** Player names are rendered as text, never as HTML
(`textContent`, not `innerHTML`). Even if a name slipped through, the CSP
blocks inline script.

**Input validation.**

- JSON request bodies are decoded with a size limit and unknown fields
  rejected.
- Player names are limited in length and character set. Control and Unicode
  format characters (bidi overrides, zero-width) are removed and
  whitespace collapsed.
- Numbers are range checked.

**Limits** (section `limits` of the configuration):

- `requestsPerMinute`: a per-client-IP rate limit on all requests except
  `/healthz` (`429` with `Retry-After`);
- `scoresPerMinute`: a stricter one for score submissions;
- `maxBodyBytes` and `maxHeaderBytes`: request body and header size;
- `readTimeout`, `writeTimeout` and `idleTimeout`, plus a header read
  timeout (slowloris, idle connection hoarding);
- `game.scoresPerTable` and `game.maxNameLength` cap what is stored.

Static files of the client are served from memory; there is no directory
listing and no path that reaches the file system outside `staticDir` (only
used when you override the embedded client).

**Client IP addresses.** Rate limits key on the client address.
`X-Forwarded-For` is **ignored** unless `trustProxyHeaders` is set, and
even then it is only honoured on connections coming from `trustedProxies`
(default: loopback, `127.0.0.0/8` and `::1`). Turn it on only behind your
own reverse proxy, and list the proxy's address if it is not on the same
host. Otherwise any client could pick its own rate-limit bucket. See [reverse proxy](#reverse-proxy).

## 4. High score integrity

A score is only accepted together with a token that the server issued for
that very game:

1. **Start.** When a run starts, the server issues a token: a random
   128-bit nonce, the start time (server clock), the difficulty and the
   start level, signed with HMAC-SHA256. The key is a random key created on
   first start in `dataDir/secret.key` (mode 0600, owned by `hoodlum-fighter`), or
   `game.scoreSecret` if set (e.g. to share it between replicas). The key
   never leaves the server, so a client cannot mint tokens.
2. **Submit.** The client sends the token with name and score. The server
   verifies the MAC in constant time and the token's age (tokens expire
   after `game.runTokenTTL`, 7 days by default, because an arcade run is
   saved in the browser and can be continued later).
3. **Single use.** The nonce is recorded; a replayed token is refused, so
   one real game cannot be submitted many times.
4. **Plausibility.** The score is compared to the elapsed time since the
   token was issued, measured by the server clock, not the client's. A
   score above `game.maxScorePerSecond` times the play time is rejected.
   The difficulty comes from the token, not from the client. The level
   must lie between the token's start level and 40, the fighter must be a
   member of the roster, the combo count must be sane, and a "cleared"
   run must claim level 40. Limits on submissions per IP apply on top.

Rotating the key (delete `secret.key`, restart) invalidates all running
games and nothing else. Back up `scores.json`, not `secret.key`.

What this does not stop: a bot that plays in real time. That is accepted:
such a score still took as long as a human game.

## 5. In-process sandbox

After the configuration, TLS certificate and secret are loaded and **all
listeners are open**, the binary confines itself (configuration section
`sandbox`, flags `-sandbox`, `-sandbox-user`, `-sandbox-group`,
`-sandbox-strict`). The order matters: each step removes the ability to
undo the previous one.

1. **User switch** (only when started as root, e.g. by hand or from an init
   system other than systemd): `setgroups`, `setgid`, `setuid` to
   `sandbox.user`/`sandbox.group` (default `hoodlum-fighter`). Under the shipped
   systemd unit the process already runs as `hoodlum-fighter` and this step is
   skipped.
2. **`PR_SET_NO_NEW_PRIVS`** (`sandbox.noNewPrivs`): no later `execve`
   could gain privileges through setuid binaries or file capabilities.
   It is also a precondition for unprivileged seccomp and Landlock.
3. **Landlock** (`sandbox.landlock`; best available ABI):
   - file system read only: the directories holding the TLS certificate
     and key (directories, so that renewed files, which are new inodes, can
     be read on SIGHUP), the ACME webroot, `staticDir` if set, and
     `sandbox.extraReadPaths`. Nothing else, not even the configuration
     file, which has already been read;
   - read/write: `dataDir` only;
   - nothing executable;
   - TCP: bind only the configured ports, **connect to nothing** (Landlock
     ABI ≥ 4, Linux ≥ 6.7). The game server never makes outbound
     connections, so an attacker who gains code execution cannot call home,
     scan the network or attack internal services.
4. **Capability drop** (`sandbox.dropCapabilities`): all capabilities are
   removed from the effective, permitted, inheritable and ambient sets, and
   from the bounding set where permitted. This includes
   `CAP_NET_BIND_SERVICE`, which was only needed for `bind()`.
5. **seccomp-bpf** (`sandbox.seccomp`): a deny list installed with
   `SECCOMP_FILTER_FLAG_TSYNC`, so it covers every thread of the Go
   runtime. The architecture is checked first (a foreign syscall ABI kills
the process). These fail with `EPERM`:
   - `execve`/`execveat`, `ptrace`, `process_vm_*`, `kcmp`, `pidfd_getfd`;
   - mount, `chroot`, `pivot_root`, `unshare` and `setns` (`clone3`
     returns `ENOSYS`, because its flags cannot be inspected; namespace
     creation through `clone` is blocked by systemd's
     `RestrictNamespaces=` and the missing capabilities);
   - `bpf`, `perf_event_open`, `userfaultfd`, `fanotify_init`,
     `open_by_handle_at`;
   - keyrings, io_uring, module loading, kexec, reboot, swap, `acct`;
   - clock, host-name and `personality` changes, NUMA memory policy calls;
   - all set*id calls and `setgroups` (no way back);
   - `landlock_create_ruleset`/`landlock_add_rule`, so the sandbox itself
     cannot be reshaped.

When the kernel lacks a feature (old kernel without Landlock or without
Landlock network rules), hoodlum-fighter logs a warning and continues with the
remaining layers. With `sandbox.strict: true` (`-sandbox-strict`) it
refuses to start instead. Use strict mode on hosts where you know the
kernel supports everything.

**Verify** on the running process:

```bash
pid=$(systemctl show -p MainPID --value hoodlum-fighter)
grep -E '^(Uid|Gid|NoNewPrivs|Seccomp|Seccomp_filters|Cap(Inh|Prm|Eff|Bnd|Amb))' /proc/$pid/status
```

| Field | Expected |
|-------|----------|
| `Uid`/`Gid` | the uid/gid of `hoodlum-fighter` in all four columns |
| `NoNewPrivs` | `1` |
| `Seccomp` | `2` (filter mode) |
| `Seccomp_filters` | more than systemd's filters alone (hoodlum-fighter adds its own) |
| `CapPrm`, `CapEff`, `CapAmb` | `0000000000000000` |
| `CapBnd` | `0000000000000000` under the shipped unit |

The startup log also reports each step, for example the Landlock ABI that
was used.

## 6. systemd

`deploy/systemd/hoodlum-fighter.service` puts an independent box around the process.
Score it with:

```bash
systemd-analyze security hoodlum-fighter.service
```

It rates about **1.3 "OK"** (lower is better; an unhardened service scores
around 9.6). The remaining points are inherent to a network server: it
needs Internet sockets and the host's network.

| Setting | Effect |
|---------|--------|
| `User=hoodlum-fighter`, `Group=hoodlum-fighter` | fixed unprivileged user, not `DynamicUser=`, so the TLS key can be group-readable (`root:hoodlum-fighter 0640`) for hot reloads |
| `CapabilityBoundingSet=` (empty), `AmbientCapabilities=`, `NoNewPrivileges=yes`, `SecureBits=noroot-locked` | no capabilities at all; root has no special meaning |
| `PrivateUsers=yes` | runs in a user namespace with only `hoodlum-fighter` mapped; host root and other users are `nobody` |
| `ProtectSystem=strict`, `ProtectHome=yes`, `PrivateTmp=yes`, `InaccessiblePaths=…` | the whole OS is read-only; `/home`, `/root`, `/boot`, … are invisible |
| `StateDirectory=hoodlum-fighter` (0700), `ConfigurationDirectory=hoodlum-fighter` (0750), `ReadOnlyPaths=/etc/hoodlum-fighter` | the only writable place is `/var/lib/hoodlum-fighter` |
| `NoExecPaths=/`, `ExecPaths=/usr/local/bin/hoodlum-fighter` | nothing but the game binary can be executed or mapped executable: no shell, no curl, no interpreter |
| `PrivateDevices=yes`, `DevicePolicy=closed`, `ProtectKernelTunables/Modules/Logs`, `ProtectControlGroups`, `ProtectClock`, `ProtectHostname` | no devices, no kernel knobs, no module loading |
| `ProtectProc=invisible`, `ProcSubset=pid` | other processes are invisible in `/proc` |
| `MemoryDenyWriteExecute=yes`, `LockPersonality=yes`, `RestrictRealtime=yes`, `RestrictSUIDSGID=yes`, `RemoveIPC=yes`, `PrivateIPC=yes`, `KeyringMode=private` | no W^X violations, no personality, realtime, SUID or IPC tricks |
| `RestrictNamespaces=yes`, `RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX` | no namespaces, no raw, packet or netlink sockets |
| `SocketBindDeny=any`, `SocketBindAllow=tcp:8095 tcp:80 tcp:443` | even a bug or a hostile configuration cannot bind any other port |
| `SystemCallFilter=@system-service ~@privileged @resources @mount @debug @raw-io @module @clock @keyring …`, then `setrlimit prlimit64 prctl capset seccomp landlock_*` re-allowed | syscall allow list. The re-allowed calls are exactly what the in-process sandbox needs to confine itself further. |
| `SystemCallArchitectures=native` | no 32-bit syscall ABI tricks |
| `MemoryMax=256M`, `TasksMax=256`, `CPUQuota=200%`, `LimitNOFILE=8192`, `LimitCORE=0` | a flood degrades the game, not the host; no core dumps containing keys |
| `ExecStartPre=… -check-config` | a broken configuration never replaces a running service on restart |
| `ExecReload=+/bin/kill -HUP $MAINPID` | `systemctl reload hoodlum-fighter` swaps the certificate. The `+` runs `kill` outside the sandbox, because `NoExecPaths=/` would block it. |

**No `IPAddressDeny=`.** IP filtering in systemd applies to both
directions, and a public game must accept players from anywhere. Outbound
traffic is blocked by Landlock and by the SELinux/AppArmor policy instead.
For a private event, add a drop-in:

```ini
# systemctl edit hoodlum-fighter.service
[Service]
IPAddressDeny=any
IPAddressAllow=localhost 192.168.0.0/16 fd00::/8
```

**Other ports.** `SocketBindAllow=` is additive. `scripts/install.sh -p PORT`
writes `/etc/systemd/system/hoodlum-fighter.service.d/10-port.conf` with the needed
`SocketBindAllow=` lines, and the capability for ports below 1024.

**Certificate reload.** `hoodlum-fighter-certs-reload.path` watches
`/etc/hoodlum-fighter/tls/fullchain.pem` and triggers `hoodlum-fighter-certs-reload.service`,
which runs `systemctl try-reload-or-restart hoodlum-fighter`. Enable it with:

```bash
systemctl enable --now hoodlum-fighter-certs-reload.path
```

## 7. SELinux

`deploy/selinux/` contains a policy module (`hoodlum.te`, `hoodlum.fc`,
`hoodlum.if`) with its own confined domain:

| Type | Label of | Access of `hoodlum_t` |
|------|----------|---------------------|
| `hoodlum_exec_t` | `/usr/local/bin/hoodlum-fighter` | entrypoint (systemd transitions `init_t` → `hoodlum_t`) |
| `hoodlum_etc_t` | `/etc/hoodlum-fighter` | read |
| `hoodlum_cert_t` | `/etc/hoodlum-fighter/tls` | read. This is a private type, so other confined services cannot read the key. |
| `hoodlum_var_lib_t` | `/var/lib/hoodlum-fighter` | read and write |
| `hoodlum_acme_t` | `/var/lib/hoodlum-fighter/acme` | read only (certbot writes it) |
| `hoodlum_port_t` | TCP 8095 (`semanage port`) | `name_bind` |
| `http_port_t` | 80, 443, … | `name_bind` |

There is **no `name_connect` rule at all**, so the domain cannot open
outbound connections. It has no execute permission on anything but its own
entrypoint and no ptrace. Capabilities `setuid`, `setgid`, `setpcap` and
`net_bind_service` are allowed only for the root-start case. Under systemd
the process has no capabilities to use. `neverallow` rules guard that the
configuration, keys and webroot stay read-only.

Build and install (needs `selinux-policy-devel` and
`policycoreutils-python-utils`; `scripts/install.sh` does this
automatically when SELinux is enabled):

```bash
deploy/selinux/build.sh                    # compile hoodlum-fighter.pp, print instructions
sudo deploy/selinux/build.sh --install     # load, label port 8095, restorecon
sudo deploy/selinux/build.sh --install 8443  # other game port(s)
sudo systemctl restart hoodlum-fighter
```

Verify:

```bash
semodule -l | grep -w hoodlum-fighter
semanage port -l | grep hoodlum_port_t
ps -eZ | grep hoodlum-fighter              # system_u:system_r:hoodlum_t:s0 ... hoodlum-fighter
ls -Z /etc/hoodlum-fighter/tls /var/lib/hoodlum-fighter
ausearch -m AVC -c hoodlum-fighter -ts recent   # should be empty
```

When something is denied, do not just run `audit2allow`. Check first
whether the access is really needed. The module is meant to stay small.

## 8. AppArmor

On Debian, Ubuntu and SUSE, `deploy/apparmor/usr.local.bin.hoodlum-fighter` defines
the profile `hoodlum-fighter`, attached to `/usr/local/bin/hoodlum-fighter`. It allows:

- reading `/etc/hoodlum-fighter/**` (and certbot's `live`/`archive` files if you
  point the configuration there);
- reading and writing `/var/lib/hoodlum-fighter/**`, except the ACME webroot, which
  is read only;
- TCP over IPv4 and IPv6;
- `setuid`, `setgid`, `setpcap` and `net_bind_service` for the root-start
  case. `sys_resource` is not allowed: hoodlum-fighter only lowers its own limits.

It denies all execution (`deny /** x`), ptrace, mount and pivot_root, and
access to `/root`, home directories, `/etc/shadow` and kernel tunables.
Site-specific additions go into `/etc/apparmor.d/local/usr.local.bin.hoodlum-fighter`.

```bash
sudo install -m 0644 deploy/apparmor/usr.local.bin.hoodlum-fighter /etc/apparmor.d/
sudo apparmor_parser -r /etc/apparmor.d/usr.local.bin.hoodlum-fighter
sudo systemctl restart hoodlum-fighter
sudo aa-status | grep hoodlum-fighter
cat /proc/$(systemctl show -p MainPID --value hoodlum-fighter)/attr/current   # hoodlum-fighter (enforce)
journalctl -k | grep 'apparmor="DENIED"'                           # should be empty
```

AppArmor 3.0 network rules cannot tell `bind` from `connect`. Outbound
connections are blocked by Landlock in that case.

## 9. Capabilities: binding to ports 80 and 443

The default port 8095 needs no privilege. For the standard ports there are
three options, from most to least preferred:

1. **A reverse proxy or a port redirect.** hoodlum-fighter stays on 8095, or on
   8443 with TLS, without any capability. Redirect in the firewall:

   ```bash
   nft add table ip nat
   nft add chain ip nat prerouting '{ type nat hook prerouting priority -100; }'
   nft add rule ip nat prerouting tcp dport 443 redirect to :8443
   nft add rule ip nat prerouting tcp dport 80  redirect to :8080   # tls.redirectPort 8080
   ```

   Run `scripts/install.sh` again afterwards so `SocketBindAllow=` covers
   8443 and 8080.
2. **systemd ambient capability.** Set `"port": 443` (and
   `tls.redirectPort: 80`) and run `sudo scripts/install.sh`. It writes
   this drop-in:

   ```ini
   [Service]
   CapabilityBoundingSet=CAP_NET_BIND_SERVICE
   AmbientCapabilities=CAP_NET_BIND_SERVICE
   PrivateUsers=no
   ```

   hoodlum-fighter binds, then drops the capability from its effective, permitted,
   inheritable and ambient sets. Check that `CapEff` and `CapPrm` are 0 in
   `/proc/PID/status`. `CapBnd` still shows it, because removing it from the
   bounding set would need `CAP_SETPCAP`. That is harmless: with
   `no_new_privs` and nothing executable it can never come back. `PrivateUsers=no` is
   required: a capability held inside a private user namespace does not
   cover ports of the host network namespace.
3. **File capability** (`setcap 'cap_net_bind_service=+ep'
   /usr/local/bin/hoodlum-fighter`). This is not recommended. The capability sticks
   to the file for every user who runs it, it is lost on every upgrade,
   and it does not work under the shipped unit (`NoNewPrivileges=yes`
   ignores file capabilities). Use it only for manual runs outside
   systemd.

Starting as root (`sudo hoodlum-fighter -sandbox -sandbox-user hoodlum-fighter …`) also
works: hoodlum-fighter binds, then switches to `hoodlum-fighter` and drops everything. Prefer
the systemd unit, which never runs anything as root.

## 10. TLS

- **Protocol.** TLS 1.2 is the minimum (`tls.minVersion`, `"1.3"`
  possible), with Go's default modern cipher suites (AEAD only, forward
  secrecy) and X25519/P-256 key exchange.
- **Hot reload.** On `SIGHUP` (`systemctl reload hoodlum-fighter`) the certificate
  and key are read again and used for new handshakes. Open connections
  are not dropped. If the new pair is invalid, the old one stays in use
  and an error is logged.
- **Redirect listener.** `tls.redirectPort` (`-tls-redirect-port`) opens a
  plain HTTP listener. It answers everything with `301` to HTTPS, except
  `/.well-known/acme-challenge/`, which it serves from `tls.acmeWebroot`
  (`-acme-webroot`) for Let's Encrypt HTTP-01 challenges. It serves no
  game content over plain HTTP.
- **HSTS.** `tls.hsts` (`-hsts`) sends `Strict-Transport-Security`. Enable
  it once HTTPS works reliably on that host name. Browsers remember it.
- **Files.** `/etc/hoodlum-fighter/tls/fullchain.pem` and `privkey.pem`, owned
  `root:hoodlum-fighter`, mode `0640`, in a `root:hoodlum-fighter 0750` directory. The service
  can read them, but cannot write or replace them.

**Self-signed (LAN, testing).** `scripts/gen-selfsigned.sh`:

```bash
# plain self-signed, EC P-256, names and IPs as SANs (IPs detected automatically)
sudo scripts/gen-selfsigned.sh -d /etc/hoodlum-fighter/tls -n game.lan -n 192.168.1.20
# better: a local CA that you trust once in your browsers/OS
sudo scripts/gen-selfsigned.sh -c -d /etc/hoodlum-fighter/tls -n game.lan,192.168.1.20 --force
```

The CA key stays in `/etc/hoodlum-fighter/tls/ca/` (root only, 0600). Keep it
secret, or move it off the server: whoever has it can issue certificates
that your devices trust.

**Let's Encrypt (Internet).** `scripts/letsencrypt.sh` uses certbot:

```bash
# hoodlum-fighter already running with "redirectPort": 80 and "acmeWebroot": "/var/lib/hoodlum-fighter/acme"
sudo scripts/letsencrypt.sh -d hoodlum-fighter.example.com -e admin@example.com --dry-run
sudo scripts/letsencrypt.sh -d hoodlum-fighter.example.com -e admin@example.com
# first certificate, nothing on port 80 yet:
sudo scripts/letsencrypt.sh -d hoodlum-fighter.example.com -e admin@example.com --standalone
```

The script installs `/etc/letsencrypt/renewal-hooks/deploy/hoodlum-fighter.sh`. After
every renewal that hook copies the key, then the certificate, to
`/etc/hoodlum-fighter/tls` (`root:hoodlum-fighter 0640`) and reloads hoodlum-fighter. certbot's own timer
does the renewing. `certbot renew --dry-run` tests the whole path.

## 11. Other ways to run it

### Reverse proxy

Behind nginx, Caddy, HAProxy or similar:

- bind hoodlum-fighter to loopback: `"listen": "127.0.0.1"`;
- set `"trustProxyHeaders": true` so rate limits see the real client
  address. Never set it when hoodlum-fighter is reachable directly;
- terminate TLS at the proxy, and set HSTS either there or in hoodlum-fighter, not
  in both;
- keep the proxy from stripping hoodlum-fighter's security headers (CSP and others).

### Docker

The `Dockerfile` builds a static binary and copies it into
`gcr.io/distroless/static-debian12:nonroot`: no shell, no package manager, uid
65532. Run it with every hardening option Docker offers:

```bash
docker run -d --name hoodlum-fighter -p 8095:8095 -v hoodlum-fighter-data:/data \
  --read-only --cap-drop=ALL --security-opt=no-new-privileges \
  --memory=256m --pids-limit=128 --cpus=2 hoodlum-fighter
```

- `--read-only`: the root file system is immutable. `/data` (a volume) is
  the only writable path.
- `--cap-drop=ALL`: no capabilities. Map 443 → 8095 with `-p` instead of
  binding low ports.
- `--security-opt=no-new-privileges`: same as `NoNewPrivileges=`.
- Docker's default seccomp profile stays on. Do not run with
  `seccomp=unconfined` or `--privileged`. The default profile allows the
  `seccomp` syscall, and Landlock where the Docker version knows it. If
  Landlock is blocked, hoodlum-fighter logs a warning (or refuses to start with
  `-sandbox-strict`).
- No `HEALTHCHECK` in the image: there is no shell or curl to run one.
  Probe `GET /healthz` from outside (orchestrator HTTP probe).
- TLS: mount the files read-only (`-v /etc/hoodlum-fighter/tls:/tls:ro`) and pass
  `-tls-cert`/`-tls-key`. The key must be readable by uid 65532.

### Arcade launcher

hoodlum-fighter can run as one of the games of the
[arcade launcher](https://github.com/rom/arcadelauncher). The launcher
starts it as:

```
hoodlum-fighter -listen 127.0.0.1 -port {port} -data-dir {data} -trust-proxy-headers=true
```

The catalog entry and cover are in `deploy/arcade/` (see
[USAGE.md](USAGE.md#arcade-launcher)). No extra hardening files are needed:
the launcher's own systemd unit,
SELinux domain (`arcade_game_t`) or AppArmor child profile (`arcade//game`)
apply. It sandboxes every game separately with rlimits, no_new_privs,
Landlock (read only its install directory, write only its data directory,
bind only its loopback port, no TCP connect) and seccomp, before exec.
hoodlum-fighter's own sandbox then adds its layers on top. Landlock and seccomp stack,
so the result is the intersection of both. `trustProxyHeaders` is correct
here because the launcher's gateway is the only client and it replaces
`X-Forwarded-For`. The gateway also sets `frame-ancestors` to the launcher
origin.

## 12. Build and supply chain

- `CGO_ENABLED=0`: one static binary, no libc, no dynamic loader. This is
  also what makes applying seccomp and the user switch to all Go runtime
  threads reliable.
- `-trimpath`, `-buildvcs=false`, `-ldflags "-s -w"`: reproducible builds
  without local paths.
- The web client is embedded (`go:embed`). It loads no fonts, scripts or
  analytics from CDNs, so no third-party request leaves a player's browser.
- Dependencies are limited to the Go standard library and
  `golang.org/x/sys`. Check them with `govulncheck ./...`.
- The installer installs the binary `root:root 0755`. The service user can
  modify neither its code nor its configuration.

## 13. Verification checklist

Run after installing or upgrading, on the host itself:

```bash
pid=$(systemctl show -p MainPID --value hoodlum-fighter)
```

- [ ] `systemctl is-active hoodlum-fighter` → `active`, and `journalctl -u hoodlum-fighter`
      shows no sandbox warnings (or you know why, e.g. an old kernel).
- [ ] `systemd-analyze security hoodlum-fighter.service` → overall exposure ≤ 1.5.
- [ ] `ps -o user=,group= -p $pid` → `hoodlum-fighter hoodlum-fighter`.
- [ ] `/proc/$pid/status`: `NoNewPrivs: 1`, `Seccomp: 2`, `CapEff` and
      `CapPrm` all zero (see [section 5](#5-in-process-sandbox)).
- [ ] `ls -l /proc/$pid/exe` → `/usr/local/bin/hoodlum-fighter`, and
      `ls -l /usr/local/bin/hoodlum-fighter` → `root root`, `-rwxr-xr-x`.
- [ ] `stat -c '%U:%G %a' /etc/hoodlum-fighter /etc/hoodlum-fighter/config.json /etc/hoodlum-fighter/tls /etc/hoodlum-fighter/tls/privkey.pem`
      → `root:hoodlum-fighter 750`, `root:hoodlum-fighter 640`, `root:hoodlum-fighter 750`, `root:hoodlum-fighter 640`.
- [ ] `stat -c '%U:%G %a' /var/lib/hoodlum-fighter /var/lib/hoodlum-fighter/secret.key` →
      `hoodlum-fighter:hoodlum-fighter 700`, `hoodlum-fighter:hoodlum-fighter 600`.
- [ ] `ss -ltnp | grep hoodlum-fighter` lists only the configured ports.
- [ ] `ss -tnp state established | grep hoodlum-fighter` shows no connection where
      hoodlum-fighter is the client (outbound).
- [ ] SELinux: `ps -eZ | grep hoodlum-fighter` → `hoodlum_t`, and
      `ausearch -m AVC -c hoodlum-fighter -ts today` is empty. AppArmor:
      `cat /proc/$pid/attr/current` → `hoodlum-fighter (enforce)`.
- [ ] `curl -sI https://HOST/` shows `Content-Security-Policy`,
      `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`,
      `Permissions-Policy`, `Cross-Origin-Opener-Policy`,
      `Cross-Origin-Resource-Policy`, and with `tls.hsts`
      `Strict-Transport-Security`.
- [ ] `curl -sI http://HOST/` (redirect listener) → `301` to `https://`.
- [ ] TLS: `openssl s_client -connect HOST:443 -tls1_1 </dev/null` fails;
      `-tls1_2` succeeds. `openssl s_client -connect HOST:443 </dev/null 2>/dev/null | openssl x509 -noout -dates -ext subjectAltName`
      shows the expected names and dates.
- [ ] Reload: `systemctl reload hoodlum-fighter` → the log reports the certificate was
      reloaded and the PID is unchanged.
- [ ] Renewal: `certbot renew --dry-run` succeeds (Let's Encrypt only).
- [ ] Scores: submitting the same token twice is refused the second time,
      and a score without a token, or with an altered token, is refused.
- [ ] Rate limit: a fast burst of score submissions from one address
      eventually yields `429 Too Many Requests`; an oversized request body
      yields `413`.
- [ ] Nothing else is executable for the service:
      `systemctl show hoodlum-fighter -p NoExecPaths -p ExecPaths` shows `/` and
      `/usr/local/bin/hoodlum-fighter`.

## 14. Reporting vulnerabilities

Please report vulnerabilities privately to the maintainer through a GitHub
security advisory on <https://github.com/rom/hoodlum-fighter>, not in a public issue.
Include the version (`hoodlum-fighter -version`), your configuration with any secrets
removed, and steps to reproduce.
