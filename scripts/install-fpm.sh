#!/bin/sh
# Installs the fpm version scripts/package-deb.sh is built and tested with.
#
# fpm is a Ruby gem that no GitHub runner image carries; the image does carry
# Ruby and RubyGems (ubuntu-26.04: Ruby 3.3, ubuntu-24.04: Ruby 3.2), which is
# all fpm needs to build a .deb - dpkg-deb and tar are on the image too.
# The version is pinned so a new fpm release never changes the published
# package unreviewed; bump FPM_VERSION in its own PR, with a rebuilt .deb
# compared against the previous one (dpkg-deb -I / -c).
#
# Run it with the privileges the gem directory needs (sudo on a runner). It
# does nothing when the pinned version is already the one on PATH.
set -eu

FPM_VERSION=1.18.0

if command -v fpm >/dev/null 2>&1 && [ "$(fpm --version)" = "$FPM_VERSION" ]; then
  echo "fpm $FPM_VERSION already installed"
  exit 0
fi

gem install --no-document fpm -v "$FPM_VERSION"
fpm --version
