# Hoodlum Fighter: installation

1. [Requirements](#1-requirements)
2. [Building](#2-building)
3. [Installing as a systemd service](#3-installing-as-a-systemd-service)
4. [Certificates](#4-certificates)
5. [SELinux and AppArmor](#5-selinux-and-apparmor)
6. [Docker](#6-docker)
7. [Behind a reverse proxy](#7-behind-a-reverse-proxy)
8. [Upgrading and uninstalling](#8-upgrading-and-uninstalling)

[USAGE.md](USAGE.md) describes the options, [SECURITY.md](SECURITY.md) the
hardening in depth.

## 1. Requirements

* **Build**: Go 1.24 or newer, `make`. Node.js 20+ only to run the client
  tests.
* **Run**: any Linux (amd64 or arm64; other systems run without the
  sandbox). For the full sandbox a kernel with Landlock (5.13+, network
  rules 6.7+) and seccomp. systemd 247+ for the unit as shipped.
* **Browsers**: current Chrome, Edge, Firefox and Safari, on desktop,
  phones, tablets and TVs.
* **Certificates**: `openssl` for self-signed ones, `certbot` for Let's
  Encrypt.

## 2. Building

```bash
make build
```

```bash
make test
```

The first command produces `bin/hoodlum-fighter`, a static binary
(`CGO_ENABLED=0`, required by the sandbox) with the web client embedded;
the version comes from `git describe`. The second runs `go vet`, the Go
tests and the JavaScript tests.

To try it:

```bash
make run
```

This serves `http://localhost:8095/` from the `web/` directory, so changes
to the client show after a reload.

To build for another architecture, for example a Raspberry Pi:

```bash
GOARCH=arm64 make build
```

## 3. Installing as a systemd service

```bash
make build
```

```bash
sudo scripts/install.sh
```

The installer is idempotent; run it again after an upgrade or a port
change. It:

* creates the system user and group `hoodlum-fighter`;
* installs `/usr/local/bin/hoodlum-fighter`;
* creates `/etc/hoodlum-fighter/config.json` from `configs/hoodlum-fighter.json` (if absent),
  `/etc/hoodlum-fighter/tls/`, `/var/lib/hoodlum-fighter/` (scores and key) and the ACME
  webroot `/var/lib/hoodlum-fighter/acme/`;
* installs `deploy/systemd/hoodlum-fighter.service` and the certificate watcher
  (`hoodlum-fighter-certs-reload.path`), plus a drop-in when the port changes or
  needs `CAP_NET_BIND_SERVICE`;
* loads the SELinux module or the AppArmor profile when either is active;
* starts the service and checks `/healthz`.

Options: `-p PORT` sets the port, `-b FILE` picks another binary,
`--no-start` installs without starting.

```bash
systemctl status hoodlum-fighter
```

```bash
journalctl -u hoodlum-fighter -f
```

```bash
systemd-analyze security hoodlum-fighter.service
```

These show the status, follow the log and print the unit's exposure score
(about 1.3, "OK"). After editing `/etc/hoodlum-fighter/config.json`:

```bash
sudo systemctl restart hoodlum-fighter
```

### Ports

The unit runs without capabilities and only allows the configured port(s)
to be bound (`SocketBindAllow=`). For ports below 1024 (80/443) the
installer adds `CAP_NET_BIND_SERVICE` through a drop-in when it sees them
in the configuration. The alternative is to keep high ports and redirect:

```bash
sudo nft add rule ip nat prerouting tcp dport 443 redirect to :8443
```

Open the port in the firewall, e.g. `sudo firewall-cmd --add-port=8095/tcp
--permanent && sudo firewall-cmd --reload` or `sudo ufw allow 8095/tcp`.

## 4. Certificates

### Self-signed or local CA

```bash
sudo scripts/gen-selfsigned.sh -c -d /etc/hoodlum-fighter/tls -n game.lan -n 192.168.1.20
```

This creates a small local CA (`/etc/hoodlum-fighter/tls/ca/ca.pem`) and a server
certificate signed by it (`fullchain.pem`, `privkey.pem`, readable by the
`hoodlum-fighter` group). Import `ca.pem` once into your browsers or the operating
system's trust store, and every certificate it signs is trusted. Without
`-c` the certificate is simply self-signed (the browser warns once per
name). Then, in `/etc/hoodlum-fighter/config.json`:

```json
"port": 8443,
"tls": {
  "cert": "/etc/hoodlum-fighter/tls/fullchain.pem",
  "key": "/etc/hoodlum-fighter/tls/privkey.pem",
  "redirectPort": 8080
}
```

### Let's Encrypt

The host must be reachable from the internet on port 80 under the domain
name. hoodlum-fighter answers the HTTP-01 challenge itself from its redirect
listener, so there is no downtime:

```json
"port": 443,
"tls": {
  "cert": "/etc/hoodlum-fighter/tls/fullchain.pem",
  "key": "/etc/hoodlum-fighter/tls/privkey.pem",
  "redirectPort": 80,
  "acmeWebroot": "/var/lib/hoodlum-fighter/acme",
  "hsts": true
}
```

```bash
sudo scripts/install.sh
```

```bash
sudo scripts/letsencrypt.sh -d game.example.com -e admin@example.com
```

The first command applies the configuration (and the capability for ports
80/443). The second obtains the certificate with certbot, copies it to
`/etc/hoodlum-fighter/tls` and installs a deploy hook, so certbot's renewal timer
renews it and hoodlum-fighter reloads it without a restart. For the very first
certificate, when hoodlum-fighter cannot start without one, use `--standalone`
(port 80 must be free). `--staging` and `--dry-run` are for testing.

## 5. SELinux and AppArmor

`scripts/install.sh` loads the right policy automatically. To do it by hand:

```bash
sudo deploy/selinux/build.sh --install 8095
```

```bash
sudo apparmor_parser -r deploy/apparmor/usr.local.bin.hoodlum-fighter
```

The SELinux module (needs `selinux-policy-devel`) confines hoodlum-fighter to the
`hoodlum-fighter_t` domain: it may read its binary and `/etc/hoodlum-fighter`, write
`/var/lib/hoodlum-fighter` and bind its own port (`hoodlum-fighter_port_t`) and 80/443. The
AppArmor profile does the same for Debian and Ubuntu. Details in
[SECURITY.md](SECURITY.md).

## 6. Docker

```bash
docker build -t hoodlum-fighter .
```

```bash
docker run -d --name hoodlum-fighter -p 8095:8095 -v hoodlum-fighter-data:/data --read-only --cap-drop=ALL --security-opt=no-new-privileges --memory=256m --pids-limit=128 hoodlum-fighter
```

The image is distroless (no shell), runs as uid 65532 and keeps its state
in the `/data` volume. Pass more flags after the image name, e.g.
`-difficulty hard`, or environment variables (`-e HOODLUM_TITLE=...`).

## 7. Behind a reverse proxy

Bind hoodlum-fighter to loopback and let the proxy terminate TLS:

```json
"listen": "127.0.0.1",
"port": 8095,
"trustProxyHeaders": true
```

nginx:

```nginx
location / {
    proxy_pass http://127.0.0.1:8095;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

Caddy:

```
game.example.com {
    reverse_proxy 127.0.0.1:8095
}
```

Only enable `trustProxyHeaders` when the proxy is the sole client; then
rate limits use the real client address.

## 8. Upgrading and uninstalling

```bash
git pull && make build && sudo scripts/install.sh
```

```bash
sudo scripts/install.sh --uninstall
```

The first command upgrades in place (the configuration and high scores
are kept). The second removes the service, binary, units and policy;
`/etc/hoodlum-fighter`, `/var/lib/hoodlum-fighter` and the `hoodlum-fighter` user stay, so remove them
by hand if you no longer need the scores.
