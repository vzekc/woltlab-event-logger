#!/bin/bash
#
# Idempotent installer for woltlab-compressor.
#
#   - Copies the built tree (dist/, node_modules/, package.json) into
#     /opt/woltlab-compressor, removing stale files.
#   - Installs /etc/systemd/system/woltlab-compressor.service, overwriting
#     any previous copy.
#   - Installs /etc/woltlab-compressor.conf from the example template ONLY
#     when the file does not yet exist; existing configuration is left
#     untouched.
#   - Reloads systemd. If the config was freshly created, leaves the service
#     stopped with a note to edit the config first. Otherwise enables the
#     service and restarts it (or starts it if it wasn't running).
#
# Run from the compressor/ directory, after building:
#
#     npm install
#     npm run build
#     sudo ./install.sh
#
# Re-run any time to upgrade code or the unit file.

set -euo pipefail

INSTALL_DIR=${INSTALL_DIR:-/opt/woltlab-compressor}
CONFIG_FILE=${CONFIG_FILE:-/etc/woltlab-compressor.conf}
UNIT_FILE=${UNIT_FILE:-/etc/systemd/system/woltlab-compressor.service}
SERVICE_NAME=woltlab-compressor.service

SCRIPT_DIR=$(cd "$(dirname "$(readlink -f "$0")")" && pwd)
cd "$SCRIPT_DIR"

die() { echo "error: $*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "must run as root (try: sudo $0)"

[ -f dist/index.js ] \
    || die "dist/index.js not found — run 'npm install && npm run build' first"
[ -d node_modules ] \
    || die "node_modules not found — run 'npm install' first"
command -v rsync >/dev/null 2>&1 \
    || die "rsync is required (apt install rsync)"

echo "==> Installing code into $INSTALL_DIR"
mkdir -p "$INSTALL_DIR"
rsync -a ./package.json "$INSTALL_DIR/"
[ -f ./package-lock.json ] && rsync -a ./package-lock.json "$INSTALL_DIR/"
rsync -a --delete ./dist/         "$INSTALL_DIR/dist/"
rsync -a --delete ./node_modules/ "$INSTALL_DIR/node_modules/"
chown -R root:root "$INSTALL_DIR"
chmod -R go-w      "$INSTALL_DIR"

config_was_new=false
if [ -e "$CONFIG_FILE" ]; then
    echo "==> Keeping existing $CONFIG_FILE"
else
    echo "==> Installing default $CONFIG_FILE"
    install -m 0644 systemd/woltlab-compressor.conf.example "$CONFIG_FILE"
    config_was_new=true
fi

echo "==> Installing $UNIT_FILE"
install -m 0644 systemd/woltlab-compressor.service "$UNIT_FILE"

echo "==> Reloading systemd"
systemctl daemon-reload

echo "==> Enabling $SERVICE_NAME"
systemctl enable "$SERVICE_NAME" >/dev/null

if [ "$config_was_new" = true ]; then
    cat <<EOF

New install: $CONFIG_FILE was created from the template.
Edit it to set NATS_URL and LOG_FILE, then start the service:

    sudo systemctl start $SERVICE_NAME

EOF
    exit 0
fi

if systemctl is-active --quiet "$SERVICE_NAME"; then
    echo "==> Restarting $SERVICE_NAME"
    systemctl restart "$SERVICE_NAME"
else
    echo "==> Starting $SERVICE_NAME"
    systemctl start "$SERVICE_NAME"
fi

echo
systemctl --no-pager status "$SERVICE_NAME" || true
