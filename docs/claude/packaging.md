# Packaging: version and configuration

## Version of the .deb

`main` is protected (enforce_admins), so `package.json` is never bumped: the shared release
workflow (`nivuus/.github`, `release.yml`) derives each version from the `v*` tags and stamps
it into the release **archive** only. The .deb used to read `package.json`, so it stayed
`1.0.0` forever and dpkg could not tell one build from another.

`package.json` now keeps `0.0.0`, the development placeholder of the socle.
`scripts/deb-version.sh` derives the version, in order:

1. `$VERSION`, which the release workflow exports to a `build-command`;
2. `git describe --tags --match 'v[0-9]*'`: `1.5.0` on a tag, `1.5.0+3.g82c23bc` three commits
   later (sorts above 1.5.0, below 1.5.1), `.dirty` appended for uncommitted changes;
3. `package.json` of a release archive (stamped, no `.git`).

`0.0.0` is refused. `scripts/package-deb.sh` stamps the version into `package.json` for the
duration of the build (restored on exit) so `device_info.sw_version` matches dpkg. It first
deletes any `mqtt-system-agent_*_amd64.deb` at the root (the installer ISO copies every
`*.deb` there), so a failed build leaves no stale package behind.

The release workflow of this repo still passes no `build-command`: fpm is not on the runner,
and the gh token used by sessions has no `workflow` scope. Until that lands, the .deb is
built locally.

## Packaged defaults and host settings

- `/opt/mqtt-system-agent/config/agent.yaml` = `config/agent.yaml`, the **packaged defaults**.
  Every upgrade replaces it, so new features and new defaults arrive (a feature absent from
  the YAML is disabled).
- `/etc/mqtt-system-agent/agent.yaml` = **host settings**, never shipped by the package, so
  dpkg never replaces it and never asks about it. `src/configLayers.ts` lays it over the
  defaults: mappings merge key by key at any depth, scalars and lists replace whole. Absent or
  comments only → no override; malformed or not a mapping → `ConfigError` (the unit fails).
  `--local-config <path>` points elsewhere (tests, development).
- Credentials stay in the environment (`MQTT_USERNAME`/`MQTT_PASSWORD`, `NUT_*`,
  `NIVUUS_WS_TOKEN`), which wins over both files. The packaged unit reads them from
  `/etc/mqtt-system-agent.env` (`EnvironmentFile=-`, optional, mode 600, never shipped); the
  packaged `agent.yaml` names no broker account.

### Why not a conffile

Debian Policy 10.7.2: configuration files "must reside in `/etc`" — a conffile under `/opt`
would already be off-policy. 10.7.4 allows a package to read a configuration file it does not
ship and to operate without it.


Tested on 2026-11-30 in a disposable trixie container: the same package with
`--config-files /opt/mqtt-system-agent/config/agent.yaml`, installed over a host that had
edited the file, stops at dpkg's conffile prompt; with stdin closed (unattended `dpkg -i`)
it fails with `end of file on stdin at conffile prompt` and leaves the package `iU`
(unpacked, not configured). The prompt comes back every time both the default and the local
file change, and `--force-confold` is a flag of the caller, which the package cannot impose.
A conffile kept by the host also freezes the defaults: new feature blocks never arrive.

### Upgrade guard

`debian/preinst-upgrade.sh` (fpm `--before-upgrade`) compares the installed `/opt` copy with
the md5sum the old package recorded (`dpkg-query --control-show mqtt-system-agent md5sums`; `--control-path` is deprecated).
If it was edited, it keeps it as `agent.yaml.local-edits-<timestamp>` and says to move the
settings to `/etc/mqtt-system-agent/agent.yaml`. It never fails the upgrade.

`/etc/mqtt-system-agent/config.yaml` on the production host dates from 2025; the agent has
never read it (the unit passes `--config /opt/.../agent.yaml`).
