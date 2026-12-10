#!/usr/bin/env bash
# Creates a TLS certificate for hoodlum-fighter with openssl: either a plain self-signed
# certificate, or (-c) a small local CA plus a server certificate signed by it.
#
# Usage: scripts/gen-selfsigned.sh [options]
#   -n, --name NAME   DNS name or IP address for the certificate, repeatable,
#                     comma separated lists allowed. Entries that look like an
#                     IPv4/IPv6 address become IP: SANs, the rest DNS: SANs.
#                     Default: localhost, $(hostname -f), 127.0.0.1, ::1
#   -d, --dir DIR     output directory                (default: ./tls)
#   -D, --days N      validity of the server certificate in days (default: 365)
#   -k, --key TYPE    ec (P-256, default) or rsa (3072 bit)
#       --rsa         same as --key rsa
#   -c, --ca          local CA mode: create (or reuse) DIR/ca/ca.pem and
#                     DIR/ca/ca-key.pem and sign the server certificate with
#                     it. Import ca.pem once into your browser/OS trust store
#                     and every certificate it signs is trusted.
#   -g, --group GRP   make privkey.pem readable by group GRP (mode 0640).
#                     Default: "hoodlum-fighter" when DIR is /etc/hoodlum-fighter/tls and the
#                     group exists, otherwise the key stays 0600.
#   -f, --force       overwrite an existing fullchain.pem/privkey.pem
#   -h, --help        this text
#
# Output: DIR/fullchain.pem (certificate, plus nothing else: a root is never
#         sent), DIR/privkey.pem; with -c also DIR/ca/ca.pem (to trust).
#
# Examples:
#   scripts/gen-selfsigned.sh -n game.lan -n 192.168.1.20
#   sudo scripts/gen-selfsigned.sh -c -d /etc/hoodlum-fighter/tls -n hoodlum-fighter.home.arpa,10.0.0.5
set -euo pipefail

usage() { sed -n '2,/^set -euo/{/^set -euo/d;s/^# \{0,1\}//;p;}' "$0"; }
die() { echo "gen-selfsigned: $*" >&2; exit 1; }

dir=./tls days=365 keytype=ec ca=0 group="" force=0
names=()
need_arg() { [ $# -ge 2 ] && [ -n "$2" ] || die "option $1 needs an argument"; }
while [ $# -gt 0 ]; do
  case "$1" in
    -n|--name) need_arg "$@"; IFS=, read -r -a parts <<<"$2"; names+=("${parts[@]}"); shift 2 ;;
    -d|--dir) need_arg "$@"; dir=$2; shift 2 ;;
    -D|--days|-days) need_arg "$@"; days=$2; shift 2 ;;
    -k|--key) need_arg "$@"; keytype=$2; shift 2 ;;
    --rsa) keytype=rsa; shift ;;
    -c|--ca|-ca) ca=1; shift ;;
    -g|--group) need_arg "$@"; group=$2; shift 2 ;;
    -f|--force) force=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) usage >&2; exit 2 ;;
  esac
done

command -v openssl >/dev/null 2>&1 || die "openssl is required"
[[ $days =~ ^[0-9]+$ ]] && [ "$days" -gt 0 ] || die "--days must be a positive number"
case "$keytype" in ec|rsa) ;; *) die "--key must be ec or rsa" ;; esac

if [ ${#names[@]} -eq 0 ]; then
  names=(localhost)
  fqdn=$(hostname -f 2>/dev/null || hostname 2>/dev/null || true)
  [ -n "$fqdn" ] && [ "$fqdn" != localhost ] && names+=("$fqdn")
  names+=(127.0.0.1 ::1)
fi

is_ipv4() { [[ $1 =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]]; }
is_ipv6() { [[ $1 == *:* && $1 =~ ^[0-9A-Fa-f:.]+$ ]]; }

san="" cn=""
for n in "${names[@]}"; do
  n=${n// /}
  [ -n "$n" ] || continue
  if is_ipv4 "$n" || is_ipv6 "$n"; then
    san+="IP:$n,"
  else
    [[ $n =~ ^(\*\.)?[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$ ]] || die "invalid DNS name: $n"
    san+="DNS:$n,"
    [ -n "$cn" ] || cn=$n
  fi
done
san=${san%,}
[ -n "$san" ] || die "no usable names"
[ -n "$cn" ] || cn=${names[0]}

if [ -z "$group" ] && [ "$(cd "$(dirname "$dir")" 2>/dev/null && pwd)/$(basename "$dir")" = /etc/hoodlum-fighter/tls ] \
   && getent group hoodlum-fighter >/dev/null 2>&1; then
  group=hoodlum-fighter
fi

umask 077
mkdir -p "$dir"
if [ -n "$group" ]; then
  # the service user must be able to enter the directory
  { chgrp "$group" "$dir" && chmod 0750 "$dir"; } || die "cannot chgrp $dir to $group (run as root?)"
fi
if [ "$force" -eq 0 ] && { [ -e "$dir/fullchain.pem" ] || [ -e "$dir/privkey.pem" ]; }; then
  die "$dir/fullchain.pem or privkey.pem exists; use --force to replace"
fi
tmp=$(mktemp -d "$dir/.tmp.XXXXXX")   # same file system, so mv is atomic
trap 'rm -rf "$tmp"' EXIT

genkey() {
  if [ "$keytype" = rsa ]; then
    openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:3072 -out "$1" 2>/dev/null
  else
    openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out "$1"
  fi
}

genkey "$tmp/privkey.pem"
cat > "$tmp/leaf.cnf" <<EOF
[req]
distinguished_name = dn
prompt = no
[dn]
CN = $cn
O = Undervattensbat (hoodlum-fighter)
[leaf]
basicConstraints = critical,CA:FALSE
keyUsage = critical,digitalSignature,keyEncipherment
extendedKeyUsage = serverAuth
subjectAltName = $san
subjectKeyIdentifier = hash
authorityKeyIdentifier = keyid,issuer
EOF

if [ "$ca" -eq 1 ]; then
  cadir=$dir/ca
  mkdir -p "$cadir"
  chmod 0700 "$cadir"
  if [ -s "$cadir/ca.pem" ] && [ -s "$cadir/ca-key.pem" ]; then
    echo "reusing CA $cadir/ca.pem"
  else
    genkey "$cadir/ca-key.pem"
    openssl req -x509 -new -key "$cadir/ca-key.pem" -sha256 -days 3650 \
      -subj "/O=Undervattensbat (hoodlum-fighter)/CN=Undervattensbat local CA $(hostname 2>/dev/null || echo hoodlum-fighter)" \
      -addext "basicConstraints=critical,CA:TRUE,pathlen:0" \
      -addext "keyUsage=critical,keyCertSign,cRLSign" \
      -addext "subjectKeyIdentifier=hash" \
      -out "$cadir/ca.pem"
    chmod 0600 "$cadir/ca-key.pem"
    chmod 0644 "$cadir/ca.pem"
    echo "created CA $cadir/ca.pem (valid 10 years; keep ca-key.pem secret)"
  fi
  openssl req -new -key "$tmp/privkey.pem" -config "$tmp/leaf.cnf" -utf8 -out "$tmp/leaf.csr"
  openssl x509 -req -in "$tmp/leaf.csr" -CA "$cadir/ca.pem" -CAkey "$cadir/ca-key.pem" \
    -set_serial "0x$(openssl rand -hex 16)" -days "$days" -sha256 \
    -extfile "$tmp/leaf.cnf" -extensions leaf -out "$tmp/fullchain.pem" 2>/dev/null
  openssl verify -CAfile "$cadir/ca.pem" "$tmp/fullchain.pem" >/dev/null
else
  openssl req -x509 -new -key "$tmp/privkey.pem" -config "$tmp/leaf.cnf" -utf8 \
    -extensions leaf -set_serial "0x$(openssl rand -hex 16)" -days "$days" -sha256 \
    -out "$tmp/fullchain.pem"
fi

# install: key first, then the certificate (the .path unit watches the latter)
chmod 0600 "$tmp/privkey.pem"
if [ -n "$group" ]; then
  chgrp "$group" "$tmp/privkey.pem" || die "cannot chgrp $group (run as root?)"
  chmod 0640 "$tmp/privkey.pem"
fi
chmod 0644 "$tmp/fullchain.pem"
[ -n "$group" ] && chgrp "$group" "$tmp/fullchain.pem"
mv -f "$tmp/privkey.pem" "$dir/privkey.pem"
mv -f "$tmp/fullchain.pem" "$dir/fullchain.pem"
if command -v restorecon >/dev/null 2>&1 && [ "$(id -u)" -eq 0 ]; then
  restorecon -RF "$dir" 2>/dev/null || true
fi

echo "Created:"
echo "  $dir/fullchain.pem   certificate ($keytype, $days days)"
echo "  $dir/privkey.pem     private key (mode $(stat -c %a "$dir/privkey.pem")${group:+, group $group})"
[ "$ca" -eq 1 ] && echo "  $dir/ca/ca.pem       import this CA into your browser/OS trust store once"
echo "SANs: $san"
echo
echo "Run:  hoodlum-fighter -tls-cert $dir/fullchain.pem -tls-key $dir/privkey.pem -port 8095"
echo "or set \"tls\": {\"cert\": \"$dir/fullchain.pem\", \"key\": \"$dir/privkey.pem\"} in /etc/hoodlum-fighter/config.json"
