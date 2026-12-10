#!/usr/bin/env bash
# Obtains (and sets up renewal of) a Let's Encrypt certificate for hoodlum-fighter with
# certbot, installs it into /etc/hoodlum-fighter/tls and reloads the server.
#
# Usage: sudo scripts/letsencrypt.sh -d DOMAIN [-d DOMAIN ...] [options]
#   -d, --domain DOMAIN  domain name, repeatable; the first one names the
#                        certificate (/etc/letsencrypt/live/DOMAIN)
#   -e, --email EMAIL    account e-mail for expiry notices (recommended)
#       --webroot DIR    webroot mode (default), DIR defaults to
#                        /var/lib/hoodlum-fighter/acme. The running hoodlum-fighter answers the
#                        HTTP-01 challenge itself on port 80: no downtime.
#       --standalone     certbot runs its own web server on port 80, which
#                        must be free (nothing is stopped for you)
#       --staging        use the Let's Encrypt staging CA (untrusted certs,
#                        generous rate limits; for testing)
#       --dry-run        test obtaining a certificate against staging without
#                        saving anything and without installing the hook
#       --hook-only      only (re)install the deploy hook and copy the current
#                        certificate, do not contact Let's Encrypt
#   -h, --help           this text
#
# Webroot mode needs hoodlum-fighter to listen on port 80 with its redirect listener
# (301 to HTTPS, plus /.well-known/acme-challenge/ served from the webroot).
# In /etc/hoodlum-fighter/config.json:
#     "port": 443,
#     "tls": { "cert": "/etc/hoodlum-fighter/tls/fullchain.pem",
#              "key":  "/etc/hoodlum-fighter/tls/privkey.pem",
#              "redirectPort": 80, "acmeWebroot": "/var/lib/hoodlum-fighter/acme",
#              "hsts": true }
# Binding 80/443 needs CAP_NET_BIND_SERVICE: re-run "scripts/install.sh"
# after editing the config (it writes the systemd drop-in granting it), or
# keep hoodlum-fighter unprivileged ("port": 8443, "redirectPort": 8080) and forward
#     nft add rule ip nat prerouting tcp dport 80 redirect to :8080
#     nft add rule ip nat prerouting tcp dport 443 redirect to :8443
# For the very first certificate (no TLS files yet), --standalone with
# port 80 free is the simplest bootstrap.
#
# Renewal: certbot's own timer/cron renews; the deploy hook installed at
# /etc/letsencrypt/renewal-hooks/deploy/hoodlum-fighter.sh copies the files to
# /etc/hoodlum-fighter/tls (root:hoodlum-fighter 0640) and reloads hoodlum-fighter (SIGHUP, no restart).
set -euo pipefail

usage() { sed -n '2,/^set -euo/{/^set -euo/d;s/^# \{0,1\}//;p;}' "$0"; }
die() { echo "letsencrypt: $*" >&2; exit 1; }

domains=() email="" mode=webroot webroot=/var/lib/hoodlum-fighter/acme staging=0 dryrun=0 hook_only=0
target=/etc/hoodlum-fighter/tls
hook=/etc/letsencrypt/renewal-hooks/deploy/hoodlum-fighter.sh
need_arg() { [ $# -ge 2 ] && [ -n "$2" ] || die "option $1 needs an argument"; }
while [ $# -gt 0 ]; do
  case "$1" in
    -d|--domain) need_arg "$@"; domains+=("$2"); shift 2 ;;
    -e|-m|--email) need_arg "$@"; email=$2; shift 2 ;;
    --webroot) need_arg "$@"; mode=webroot; webroot=$2; shift 2 ;;
    --webroot=*) mode=webroot; webroot=${1#*=}; shift ;;
    --standalone) mode=standalone; shift ;;
    --staging) staging=1; shift ;;
    --dry-run) dryrun=1; shift ;;
    --hook-only) hook_only=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) usage >&2; exit 2 ;;
  esac
done

[ "$(id -u)" -eq 0 ] || die "run as root (sudo)"
[ ${#domains[@]} -gt 0 ] || die "at least one -d DOMAIN is required"
for d in "${domains[@]}"; do
  [[ $d =~ ^(\*\.)?[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?\.[A-Za-z]{2,}$ ]] || die "invalid domain: $d"
  [[ $d == \** ]] && die "wildcard certificates need a DNS-01 challenge, which this script does not do"
done
[[ $webroot == /* ]] || die "--webroot must be an absolute path"
name=${domains[0]}
group=root
getent group hoodlum-fighter >/dev/null 2>&1 && group=hoodlum-fighter

# --- deploy hook ---------------------------------------------------------------
install_hook() {
  install -d -m 0755 /etc/letsencrypt/renewal-hooks/deploy
  install -d -o root -g "$group" -m 0750 "$target"
  cat > "$hook.new" <<HOOK
#!/bin/sh
# Installed by hoodlum-fighter scripts/letsencrypt.sh. Runs after every successful
# certbot issuance/renewal. Copies the certificate for "$name" to $target
# (root:$group 0640) and reloads hoodlum-fighter with SIGHUP (no dropped connections).
set -eu
live=/etc/letsencrypt/live/$name
# certbot sets RENEWED_LINEAGE; ignore renewals of other certificates
if [ -n "\${RENEWED_LINEAGE:-}" ] && [ "\$RENEWED_LINEAGE" != "\$live" ]; then exit 0; fi
umask 077
install -o root -g $group -m 0640 "\$live/privkey.pem"   "$target/.privkey.pem.new"
install -o root -g $group -m 0640 "\$live/fullchain.pem" "$target/.fullchain.pem.new"
# key first, certificate last: hoodlum-fighter-certs-reload.path watches fullchain.pem
mv -f "$target/.privkey.pem.new"   "$target/privkey.pem"
mv -f "$target/.fullchain.pem.new" "$target/fullchain.pem"
if command -v restorecon >/dev/null 2>&1; then restorecon -RF "$target" || true; fi
if systemctl is-active --quiet hoodlum-fighter.service 2>/dev/null; then
  systemctl reload hoodlum-fighter.service
else
  pkill -HUP -x hoodlum-fighter 2>/dev/null || true
fi
HOOK
  chmod 0755 "$hook.new"
  mv -f "$hook.new" "$hook"
  echo "deploy hook installed: $hook"
}

run_hook() {
  if [ -f "/etc/letsencrypt/live/$name/fullchain.pem" ]; then
    RENEWED_LINEAGE=/etc/letsencrypt/live/$name "$hook"
    echo "certificate installed in $target"
  else
    echo "no certificate for $name in /etc/letsencrypt/live yet" >&2
  fi
}

if [ "$hook_only" -eq 1 ]; then
  install_hook
  run_hook
  exit 0
fi

command -v certbot >/dev/null 2>&1 || die "certbot not found (apt install certbot / dnf install certbot)"

# --- preflight -------------------------------------------------------------------
port80_busy() {
  command -v ss >/dev/null 2>&1 && ss -Hltn 'sport = :80' 2>/dev/null | grep -q .
}
if [ "$mode" = standalone ]; then
  if port80_busy; then
    die "port 80 is in use (by hoodlum-fighter's redirect listener?). Use webroot mode, or free port 80 first."
  fi
else
  # The webroot is read by hoodlum-fighter and written by certbot (root): root:hoodlum-fighter 0750.
  install -d -o root -g "$group" -m 0750 "$webroot"
  install -d -o root -g "$group" -m 0750 "$webroot/.well-known" "$webroot/.well-known/acme-challenge"
  if command -v restorecon >/dev/null 2>&1; then restorecon -RF "$webroot" || true; fi
  # Optional self test: is the challenge directory reachable over plain HTTP?
  if command -v curl >/dev/null 2>&1; then
    probe="hoodlum-fighter-selftest-$$"
    printf 'ok\n' > "$webroot/.well-known/acme-challenge/$probe"
    chmod 0644 "$webroot/.well-known/acme-challenge/$probe"
    if curl -fsS --max-time 10 "http://$name/.well-known/acme-challenge/$probe" 2>/dev/null | grep -qx ok; then
      echo "self test: http://$name/.well-known/acme-challenge/ is served from $webroot"
    else
      echo "warning: http://$name/.well-known/acme-challenge/$probe was not served from $webroot." >&2
      echo "         Is hoodlum-fighter running with tls.redirectPort 80 and tls.acmeWebroot $webroot," >&2
      echo "         and does DNS for $name point here? Continuing; certbot will tell." >&2
    fi
    rm -f "$webroot/.well-known/acme-challenge/$probe"
  fi
fi

# --- certbot ---------------------------------------------------------------------
args=(certonly --non-interactive --agree-tos --keep-until-expiring
      --cert-name "$name" --key-type ecdsa --elliptic-curve secp256r1)
for d in "${domains[@]}"; do args+=(-d "$d"); done
if [ -n "$email" ]; then args+=(-m "$email"); else args+=(--register-unsafely-without-email); fi
[ "$staging" -eq 1 ] && args+=(--staging)
[ "$dryrun" -eq 1 ] && args+=(--dry-run)
if [ "$mode" = webroot ]; then
  args+=(--webroot -w "$webroot")
else
  args+=(--standalone --preferred-challenges http)
fi

echo "+ certbot ${args[*]}"
certbot "${args[@]}"

if [ "$dryrun" -eq 1 ]; then
  echo "dry run succeeded; nothing was saved or installed."
  exit 0
fi

install_hook
run_hook

cat <<MSG

Done. Renewal runs from certbot's systemd timer or cron job; the deploy hook
reloads hoodlum-fighter. Test the renewal path with:  certbot renew --dry-run

If not done yet, configure /etc/hoodlum-fighter/config.json:
  "port": 443,
  "tls": { "cert": "$target/fullchain.pem", "key": "$target/privkey.pem",
           "redirectPort": 80, "acmeWebroot": "$webroot", "hsts": true }
then re-run  sudo scripts/install.sh  (grants CAP_NET_BIND_SERVICE for 80/443)
Optionally reload on every file change too:
  systemctl enable --now hoodlum-fighter-certs-reload.path
MSG
if [ "$staging" -eq 1 ]; then
  echo
  echo "NOTE: this is a STAGING certificate; browsers will not trust it. Re-run without --staging."
fi
