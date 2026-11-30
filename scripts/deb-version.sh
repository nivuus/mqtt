#!/bin/sh
# Prints the Debian version of the package being built.
#
# package.json is never bumped on main (protected, enforce_admins): the release
# workflow derives each version from the tags and stamps it into the release
# archive only. A .deb built from package.json therefore stayed 1.0.0 forever,
# and dpkg could not tell one build from the next. The version comes from, in
# order:
#   1. $VERSION, which the shared release workflow exports to its build command;
#   2. the git tags, through `git describe`: v1.5.0 on the tag itself, and
#      1.5.0+3.g82c23bc three commits later - above 1.5.0, below 1.5.1 - with
#      .dirty appended when the tree has uncommitted changes;
#   3. package.json, when building from a release archive (no .git, version
#      stamped by the release workflow).
# 0.0.0 is the checked-in placeholder of a development copy and is refused.
set -eu

root="$(cd "$(dirname "$0")/.." && pwd)"

if [ -n "${VERSION:-}" ]; then
  version="${VERSION#v}"
elif git -C "$root" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  if ! described="$(git -C "$root" describe --tags --match 'v[0-9]*' --dirty=-dirty 2>/dev/null)"; then
    echo "deb-version: no v* release tag is reachable from HEAD; run 'git fetch --tags'" >&2
    exit 1
  fi
  version="${described#v}"
  dirty=""
  case "$version" in
    *-dirty) dirty=1; version="${version%-dirty}" ;;
  esac
  # <tag>-<distance>-g<sha>  ->  <tag>+<distance>.g<sha>
  version="$(printf '%s\n' "$version" | sed -E 's/^(.*)-([0-9]+)-(g[0-9a-f]+)$/\1+\2.\3/')"
  if [ -n "$dirty" ]; then
    case "$version" in
      *+*) version="${version}.dirty" ;;
      *) version="${version}+dirty" ;;
    esac
  fi
else
  version="$(node -p "require('$root/package.json').version")"
fi

if [ "$version" = "0.0.0" ]; then
  echo "deb-version: 0.0.0 is the development placeholder; set VERSION or build from a git clone with its tags" >&2
  exit 1
fi
if ! printf '%s\n' "$version" | grep -Eq '^[0-9][A-Za-z0-9.+~]*$'; then
  echo "deb-version: '$version' is not a valid Debian upstream version" >&2
  exit 1
fi
printf '%s\n' "$version"
