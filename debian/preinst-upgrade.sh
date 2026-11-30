#!/bin/sh
# Runs before an upgrade unpacks the new files (fpm --before-upgrade).
#
# /opt/mqtt-system-agent/config/agent.yaml holds the packaged defaults and the
# upgrade replaces it. Hosts used to edit it in place (until 2026-11 that was the
# only way to configure the agent), and every upgrade silently threw those edits
# away. If the installed copy differs from the one the old package shipped, keep
# it beside the new one and say where the host settings belong now. Never fails:
# a backup that cannot be taken must not block the upgrade it warns about.
set -eu

CONFIG=/opt/mqtt-system-agent/config/agent.yaml
LOCAL=/etc/mqtt-system-agent/agent.yaml

[ -f "$CONFIG" ] || exit 0
# --control-show, not --control-path: the latter is deprecated (dpkg-query(1)), as it
# exposes dpkg's internal database.
md5sums="$(dpkg-query --control-show mqtt-system-agent md5sums 2>/dev/null)" || exit 0
shipped="$(printf '%s\n' "$md5sums" | awk '$2 == "opt/mqtt-system-agent/config/agent.yaml" { print $1 }')"
[ -n "$shipped" ] || exit 0
current="$(md5sum < "$CONFIG" | cut -d' ' -f1)"
[ "$current" = "$shipped" ] && exit 0

backup="${CONFIG}.local-edits-$(date +%Y%m%d%H%M%S)"
if cp -p "$CONFIG" "$backup"; then
  echo "mqtt-system-agent: ${CONFIG} was edited locally; the upgrade replaces it."
  echo "mqtt-system-agent: the edited copy is kept as ${backup}."
  echo "mqtt-system-agent: put host settings in ${LOCAL}, which no upgrade touches."
else
  echo "mqtt-system-agent: WARNING: ${CONFIG} was edited locally and could not be backed up." >&2
fi
exit 0
