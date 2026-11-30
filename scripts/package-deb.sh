#!/bin/sh
# Builds mqtt-system-agent_<version>_amd64.deb at the repository root.
#
# The version comes from scripts/deb-version.sh and is stamped into package.json
# for the duration of the build, so the binary reports the same version to Home
# Assistant (device_info.sw_version) as dpkg does; package.json is restored after.
#
# config/agent.yaml ships as the PACKAGED DEFAULTS and is deliberately not a
# conffile: every upgrade replaces it, so new features and defaults arrive. The
# host's own settings belong in /etc/mqtt-system-agent/agent.yaml, which the
# package never ships (see src/configLayers.ts). A conffile was tried and
# rejected: dpkg prompts on it as soon as both sides changed, and an unattended
# `dpkg -i` then dies on "end of file on stdin at conffile prompt".
set -eu

root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$root"

# One build, one artifact, removed FIRST: installer/iso-build/build.sh copies every
# *.deb found here and installs the first one listed, and the documented deploy is
# `dpkg -i mqtt-system-agent_*_amd64.deb`. A build that fails must leave no stale
# package behind for either to pick up.
rm -f mqtt-system-agent_*_amd64.deb

version="$(scripts/deb-version.sh)"
echo "Building mqtt-system-agent ${version}"

backup="$(mktemp)"
cp package.json "$backup"
trap 'cp "$backup" package.json; rm -f "$backup"' EXIT INT TERM
node -e '
  const fs = require("fs");
  const manifest = JSON.parse(fs.readFileSync("package.json", "utf8"));
  manifest.version = process.argv[1];
  fs.writeFileSync("package.json", JSON.stringify(manifest, null, 2) + "\n");
' "$version"

npm run package:executable

fpm --force -s dir -t deb \
  -n mqtt-system-agent -v "$version" --architecture amd64 \
  --maintainer "Maxime Allanic <maxime@allanic.me>" \
  --description "MQTT System Agent for Home Assistant Integration" \
  --license "PolyForm-Noncommercial-1.0.0" \
  --url "https://github.com/nivuus/mqtt" \
  --depends network-manager-openvpn --depends python3 --depends iproute2 --depends ieee-data \
  --deb-systemd debian/mqtt-system-agent.service \
  --before-upgrade debian/preinst-upgrade.sh \
  --after-install debian/postinst.sh --after-upgrade debian/postinst.sh \
  --before-remove debian/prerm.sh \
  dist/mqtt-system-agent=/opt/mqtt-system-agent/mqtt-system-agent \
  dist/mqtt-system-agent=/usr/bin/mqtt-system-agent \
  config/agent.yaml=/opt/mqtt-system-agent/config/agent.yaml \
  scripts/ups-shutdown.sh=/opt/mqtt-system-agent/scripts/ups-shutdown.sh

echo "Built mqtt-system-agent_${version}_amd64.deb"
