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

## Release asset

Every release publishes `mqtt-system-agent_<version>_amd64.deb` next to the source archive.
`.github/workflows/release.yml` passes the shared workflow
`build-command: sudo scripts/install-fpm.sh && npm ci && npm run package:deb` (it exports
`VERSION`, read by `deb-version.sh`) and `artifact-glob: mqtt-system-agent_*_amd64.deb`; the
asset is listed in `SHA256SUMS`. `node-version: 22` matches pkg's `node22` target.

fpm is a Ruby gem that no runner image carries; the image has Ruby and RubyGems
(ubuntu-26.04: 3.3.8 / 3.6.7). `scripts/install-fpm.sh` installs the pinned `FPM_VERSION`
(1.18.0) and does nothing when that version is already on PATH. Bump it in its own PR and
compare `dpkg-deb -I`/`-c` with the previous package. The `deb` job of `ci.yml` runs the same
command on every pull request and uploads the package as a workflow artifact, so a packaging
break shows before a merge, not in the release.

fpm was kept over nfpm: the maintainer scripts rely on fpm's semantics (`--before-upgrade`
dispatch, `--deb-systemd`, `prerm.sh` called without arguments), and the CI build gives
control scripts byte-identical to the hand build of 1.6.0+1 (fpm 1.17.0 on the host).
nfpm's deb scripts are the four raw dpkg hooks only (no upgrade-only hook, no systemd unit
helper, per its configuration docs, checked 2026-11-30), so switching would mean rewriting the
three maintainer scripts and re-proving the upgrade from the fpm-built package installed in
production.

Deploy (on the host, as root):

```bash
gh release download v<version> -R nivuus/mqtt -p 'mqtt-system-agent_*_amd64.deb' -p SHA256SUMS
sha256sum -c --ignore-missing SHA256SUMS
gh attestation verify mqtt-system-agent_<version>_amd64.deb -R nivuus/mqtt \
  --signer-workflow nivuus/.github/.github/workflows/release.yml
dpkg -i mqtt-system-agent_<version>_amd64.deb
```

The shared workflow attests every asset listed in `SHA256SUMS`, the `.deb` included
(nivuus/.github, `subject-checksums: release-assets/SHA256SUMS`; checked on 1.6.5 to 1.6.7).
The attestation is **signed by that reusable workflow**, not by this repository's `release.yml`: its
certificate SAN is `https://github.com/nivuus/.github/.github/workflows/release.yml@refs/heads/main`,
while `-R nivuus/mqtt` alone also requires the signer to live in `nivuus/mqtt` and fails with
`Error: verifying with issuer "sigstore.dev"` (`gh attestation verify --help`: "if your
attestation was generated via a reusable workflow then that reusable workflow is the signer
[...] you must use either the `--signer-workflow` or the `--signer-repo` flag").
`-R nivuus/mqtt` still pins the source repository; `--signer-workflow` pins the builder.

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
