#!/usr/bin/env bash
# Install elanous from this checkout, a local tarball, or a tarball URL.
#
# 🆕 2026-09-24 (결정 「sh 를 실행하면 알아서 설치되는 구조」) — claude·grok 의 네이티브 설치기와 같은 모양:
#   $PREFIX/versions/<version>[-<커밋12>]/ 판별 본체(각자 node_modules) ← 옛 판은 남는다(롤백 · 체크아웃 설치는 커밋이 이름)
#   $PREFIX/current  → versions/<version>                                ← 전환은 심링크 하나
#   $PREFIX/bin/elanous → current 판을 절대 경로 bun 으로 실행하는 sh 래퍼     ← PATH 에 넣는 «고정» 경로
#   ⛔ 기본 PREFIX 는 상태 폴더(~/.elanous)가 «아니다» — 설치물과 상태(auth·logs·worktrees)를 가른다.
#   bun 이 없으면 공식 설치기로 먼저 깐다(--no-bootstrap-bun 으로 끈다).
set -euo pipefail

usage() {
  cat <<'EOF'
Usage: bash scripts/install.sh [--prefix PATH] [--source PATH.tgz|URL] [--no-modify-path] [--no-bootstrap-bun] [--no-install-deps] [--no-setup] [--yes] [--allow-downgrade] [--pwa-optional] [--help]
       curl -fsSL https://github.com/ElanvitalAI/elanous/releases/latest/download/install.sh | bash

Install elanous without contacting a package registry.
  --prefix PATH       installation root (default: $ELANOUS_INSTALL_PREFIX or ${XDG_DATA_HOME:-$HOME/.local/share}/elanous)
                      layout: versions/<version>[-<commit12>]/ · current -> versions/… · bin/elanous
                      (a checkout install names its folder by commit, so reinstalling keeps the previous one)
  --source PATH.tgz   install an existing local package tarball
  --source URL        download the package tarball (https://…/*.tgz) and install it
                      (or set $ELANOUS_INSTALL_SOURCE; without either, fetch the verified latest release)
  --no-modify-path    do not append the elanous PATH block to a shell startup file
  --no-bootstrap-bun  fail instead of installing bun with its official installer when bun is missing
  --no-install-deps  do not install missing prerequisites with apt even when running as root
  --no-setup          do not start first-time setup in this window after installing
  --yes               consent to installation and automatic doctor repairs without prompting
  --allow-downgrade   allow installing a version older than the one already installed
  --pwa-optional      with --source PATH.tgz only: install a package without the PWA build (gate image build;
                      without this flag such a package is refused with exit 4)
  --own-bun-only      only put this release's Bun under PREFIX/runtime/bun and let the installed copy use it
  --help, -h          show this help
EOF
}

shell_quote() {
  printf "'%s'" "${1//\'/\'\"\'\"\'}"
}

PREFIX="${ELANOUS_INSTALL_PREFIX:-${ELANOUS_HOME:-${XDG_DATA_HOME:-${HOME:?HOME is required}/.local/share}/elanous}}"
SOURCE="${ELANOUS_INSTALL_SOURCE:-}"
MODIFY_PATH=1
BOOTSTRAP_BUN=1
INSTALL_DEPS=1
RUN_SETUP=1
ASSUME_YES=0
ALLOW_DOWNGRADE=0
PWA_OPTIONAL=0
OWN_BUN_ONLY=0

while [ "$#" -gt 0 ]; do
  case "$1" in
    --help|-h) usage; exit 0 ;;
    --prefix)
      [ "$#" -ge 2 ] || { echo "⛔ --prefix needs a path" >&2; exit 2; }
      PREFIX="$2"; shift 2 ;;
    --source)
      [ "$#" -ge 2 ] || { echo "⛔ --source needs a .tgz path" >&2; exit 2; }
      SOURCE="$2"; shift 2 ;;
    --no-modify-path) MODIFY_PATH=0; shift ;;
    --no-bootstrap-bun) BOOTSTRAP_BUN=0; shift ;;
    --no-install-deps) INSTALL_DEPS=0; shift ;;
    --no-setup) RUN_SETUP=0; shift ;;
    --yes|-y) ASSUME_YES=1; shift ;;
    --allow-downgrade) ALLOW_DOWNGRADE=1; shift ;;
    --pwa-optional) PWA_OPTIONAL=1; shift ;;
    --own-bun-only) OWN_BUN_ONLY=1; shift ;;
    *) echo "⛔ unknown argument: $1" >&2; usage >&2; exit 2 ;;
  esac
done

# OP #87487: --pwa-optional is the gate image's explicit opt-out (docker/harness/Dockerfile, set only by build.sh's gate
# layer). It is a CLI flag, never an environment variable, and it only covers a local package file.
if [ "$PWA_OPTIONAL" -eq 1 ]; then
  case "$SOURCE" in
    ''|http://*|https://*) echo "⛔ --pwa-optional needs --source PATH.tgz (a local package file)" >&2; exit 2 ;;
  esac
fi

# INST1 — one language per run: English by default, Korean when the locale is Korean (override: ELANOUS_INSTALL_LANG=en|ko).
case "${ELANOUS_INSTALL_LANG:-${LC_ALL:-${LC_MESSAGES:-${LANG:-}}}}" in
  ko*) INSTALL_LANG=ko ;;
  *) INSTALL_LANG=en ;;
esac
t() { if [ "$INSTALL_LANG" = ko ]; then printf '%s' "$2"; else printf '%s' "$1"; fi; }

# Default installations use a prefix-private Bun cache; caller-supplied caches
# remain shared and are never assumed to be owned by this installer.
case "$PREFIX" in /*) ;; *) PREFIX="$PWD/$PREFIX" ;; esac
DEFAULT_INSTALL_CACHE=0
if [ -z "${BUN_INSTALL_CACHE_DIR:-}" ]; then
  BUN_INSTALL_CACHE_DIR="$PREFIX/cache"
  export BUN_INSTALL_CACHE_DIR
  DEFAULT_INSTALL_CACHE=1
fi

# A caller may provide a shared cache that is readable but not writable (for
# example a read-only CI mount). Bun needs to create cache entries while adding
# the package, so use the installer's own cache instead of failing later with a
# less actionable EROFS error.
ensure_writable_bun_cache() {
  local requested="${BUN_INSTALL_CACHE_DIR:-${BUN_INSTALL:-$HOME/.bun}/install/cache}"
  local fallback="${BUN_INSTALL:-$HOME/.bun}/install/cache"
  local probe
  mkdir -p "$requested" 2>/dev/null || true
  probe="$requested/.elanous-cache-probe-$$"
  if mkdir "$probe" 2>/dev/null; then
    rmdir "$probe" 2>/dev/null || true
    return 0
  fi
  if [ "$requested" != "$fallback" ]; then
    mkdir -p "$fallback" 2>/dev/null || true
    probe="$fallback/.elanous-cache-probe-$$"
    if mkdir "$probe" 2>/dev/null; then
      rmdir "$probe" 2>/dev/null || true
      BUN_INSTALL_CACHE_DIR="$fallback"
      export BUN_INSTALL_CACHE_DIR
      echo "Bun cache is not writable at $requested; using $fallback." >&2
    fi
  fi
}
ensure_writable_bun_cache

# Bun's install cache may live on the home filesystem while the default /tmp is
# a separate tmpfs (common in WSL and containers). Keep installer temp files on
# the cache filesystem so Bun does not silently skip optional packages with EXDEV.
align_tmpdir_with_bun_cache() {
  # ELANOUS_INSTALL_TEST_UNAME lets the split-TMPDIR test exercise this Linux
  # path on Darwin. A real install leaves it unset and uses uname.
  [ "${ELANOUS_INSTALL_TEST_UNAME:-$(uname -s 2>/dev/null)}" = Linux ] || return 0
  local cache_dir="${BUN_INSTALL_CACHE_DIR:-${BUN_INSTALL:-$HOME/.bun}/install/cache}"
  local current_tmp="${TMPDIR:-/tmp}"
  [ -d "$current_tmp" ] || return 0
  mkdir -p "$cache_dir" 2>/dev/null || return 0
  local tmp_device cache_device cache_parent safe_tmp safe_device
  tmp_device="$(stat -c '%d' "$current_tmp" 2>/dev/null)" || return 0
  cache_device="$(stat -c '%d' "$cache_dir" 2>/dev/null)" || return 0
  [ -n "$tmp_device" ] && [ -n "$cache_device" ] || return 0
  [ "$tmp_device" != "$cache_device" ] || return 0
  safe_tmp="$cache_dir/elanous-tmp"
  mkdir -p "$safe_tmp" 2>/dev/null || return 0
  safe_device="$(stat -c '%d' "$safe_tmp" 2>/dev/null)" || return 0
  [ "$safe_device" = "$cache_device" ] || return 0
  TMPDIR="$safe_tmp"
  export TMPDIR
  echo 'Adjusted installer temp directory to match the Bun cache filesystem.' >&2
}
align_tmpdir_with_bun_cache

# Interactive = a person is at a terminal. `curl … | bash` gives us the script on stdin, so look at
# stdout and /dev/tty, not stdin (rustup does the same). CI never counts as interactive.
# ELANOUS_INSTALL_INTERACTIVE=0|1 overrides the probe (tests, wrappers).
INTERACTIVE=0
if [ -n "${ELANOUS_INSTALL_INTERACTIVE:-}" ]; then
  [ "$ELANOUS_INSTALL_INTERACTIVE" = 1 ] && INTERACTIVE=1
elif [ -z "${CI:-}" ] && [ -t 1 ] && { : </dev/tty; } 2>/dev/null; then
  INTERACTIVE=1
fi

# Consent covers installation, PATH changes, and the subsequent doctor repairs.
# An unattended run over an existing installation is that installation updating itself (`elanous self-update`,
# whose 0.3.5 and earlier builds did not pass --yes): the user consented when they first installed, so it proceeds.
if [ "$ASSUME_YES" -ne 1 ] && [ "$INTERACTIVE" -ne 1 ] && [ -f "$PREFIX/install.json" ]; then
  ASSUME_YES=1
fi
if [ "$ASSUME_YES" -ne 1 ]; then
  ANSWER=''
  if [ "$INTERACTIVE" -eq 1 ]; then
    printf '%s ' "$(t 'Install elanous and automatically repair prerequisites? [y/N]' 'elanous 설치와 필수 환경 자동 복구에 동의하시겠습니까? [y/N]')"
    if [ -n "${ELANOUS_INSTALL_ANSWER+x}" ]; then ANSWER="$ELANOUS_INSTALL_ANSWER"; else read -r ANSWER </dev/tty || ANSWER=''; fi
    echo ''
  fi
  case "$ANSWER" in
    y|Y|yes|YES|Yes) ASSUME_YES=1 ;;
    *) echo "$(t 'Installation not started: consent required (use --yes to consent).' '설치를 시작하지 않았습니다: 동의가 필요합니다 (--yes로 동의).')" >&2
       # DEMO-ZEROBASE-FIXES: a piped run (`curl … | bash`) has no terminal to ask in — show the exact line that consents.
       if [ "$INTERACTIVE" -ne 1 ]; then
         echo "$(t 'No terminal to ask for consent. To install unattended, run:' '동의를 물을 터미널이 없습니다. 무인 설치는:')" >&2
         echo '  curl -fsSL https://github.com/ElanvitalAI/elanous/releases/latest/download/install.sh | bash -s -- --yes' >&2
       fi
       exit 1 ;;
  esac
fi

# bun 이 없으면 공식 설치기로 먼저 깐다 — «sh 한 번이면 알아서» (claude·grok 설치기와 같은 기대).
# ⛔ 끄면(--no-bootstrap-bun) 공식 설치 명령을 안내하고 rc 127 로 멈춘다.
# 🩸 2026-09-24 빈 VM 실측: 비대화 셸(ssh 명령·크론)은 ~/.bun/bin 이 PATH 에 없어 «이미 깐» bun 을 못 보고 또 설치했다.
#    ⇒ 표준 위치에 있으면 그것을 쓴다.
# 전에 둔 $PREFIX/bin/bun 이 «끊어진» 링크(고리 포함)면 먼저 걷는다 — 0.1.0 설치기가 재설치 때 자기 자신을 가리키는
# 고리를 만들었다(09-25 GCP debian-12). 걷으면 아래 표준 위치(~/.bun/bin/bun) 탐색이 이어받는다.
if [ -L "$PREFIX/bin/bun" ] && [ ! -e "$PREFIX/bin/bun" ]; then
  echo "removing a broken bun link at $PREFIX/bin/bun (left by an earlier install)" >&2
  rm -f "$PREFIX/bin/bun"
fi
if ! command -v bun >/dev/null 2>&1 && [ -x "${BUN_INSTALL:-$HOME/.bun}/bin/bun" ]; then
  export PATH="${BUN_INSTALL:-$HOME/.bun}/bin:$PATH"
fi
# Match doctor-distro.ts families when a required command is absent; do not source os-release as shell code.
required_command_family() {
  local id='' id_like='' version='' key value family='unknown' like
  if [ "$(uname -s)" = 'Darwin' ]; then
    family='darwin'
  elif [ "$(uname -s)" = 'Linux' ] && [ -r "${ELANOUS_INSTALL_OS_RELEASE_FILE:-/etc/os-release}" ]; then
    while IFS='=' read -r key value; do
      value="${value#\"}"; value="${value%\"}"
      value="${value#\'}"; value="${value%\'}"
      case "$key" in
        ID) id="$value" ;;
        ID_LIKE) id_like="$value" ;;
        VERSION_ID) version="$value" ;;
      esac
    done < "${ELANOUS_INSTALL_OS_RELEASE_FILE:-/etc/os-release}"
    if [ "$id" = 'amzn' ] && [ "$version" = '2' ]; then
      family='amzn2'
    elif [ "$id" = 'debian' ] || [ "$id" = 'ubuntu' ]; then
      family='debian'
    else
      for like in $id_like; do
        case "$like" in debian|ubuntu) family='debian'; break ;; esac
      done
      if [ "$family" = 'unknown' ]; then
        case "$id" in fedora|rhel|amzn) family='fedora' ;; esac
        for like in $id_like; do
          case "$like" in fedora|rhel) family='fedora' ;; esac
        done
      fi
    fi
  fi
  printf '%s' "$family"
}

required_command_hint() {
  local package="$1" family
  family="$(required_command_family)"
  if [ "$package" = 'bun' ] && [ "$family" != 'unknown' ]; then
    echo '   curl -fsSL https://bun.sh/install | bash' >&2
    return
  fi
  case "$family" in
    debian) echo "   ${SUDO}apt-get install -y $package" >&2 ;;
    fedora) echo "   ${SUDO}dnf install -y $package" >&2 ;;
    amzn2) echo "   ${SUDO}yum install -y $package" >&2 ;;
    darwin) echo "   brew install $package" >&2 ;;
    *) echo "   (install the '$package' package with your package manager)" >&2 ;;
  esac
}

# bun 판은 고정한다 — 기계마다 «그날의 최신»이 깔리면 같은 판을 설치해도 다르게 돈다.
# Pod 이미지(docker/harness/Dockerfile `ARG BUN_VERSION`)와 같은 판. ELANOUS_BUN_VERSION=latest 면 고정하지 않는다.
BUN_PIN="${ELANOUS_BUN_VERSION:-1.5.0}"
# A sourceable installer travels with the archive's .bun-version. A standalone
# downloaded script has no such file and keeps the historical fallback above.
BUN_SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd -P)"
BUN_VERSION_FILE="$BUN_SCRIPT_DIR/../.bun-version"
BUN_ARCHIVE_PIN=''
if [ -f "$BUN_VERSION_FILE" ]; then
  BUN_ARCHIVE_PIN="$(tr -d '[:space:]' < "$BUN_VERSION_FILE")"
  if [[ ! "$BUN_ARCHIVE_PIN" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]]; then
    echo "⛔ invalid Bun version in $BUN_VERSION_FILE" >&2
    exit 1
  fi
  BUN_PIN="$BUN_ARCHIVE_PIN"
fi
# OWN-BUN-RUNTIME-UNIX — a released copy runs on its own Bun, PREFIX/runtime/bun/<version>/bun (the Windows layout), never on the
# person's ~/.bun or PATH. The first install, every later update and the retry at a service start all use own_bun below.
# versions/<name>/bun names the Bun of that copy, so moving `current` (update or rollback) moves both at once.
# A checkout install is a developer's or a fleet server's copy: its Bun is managed elsewhere.
CHECKOUT_INSTALL=0
if [ -z "$SOURCE" ] && [ -f "$BUN_SCRIPT_DIR/install.sh" ] && [ -f "$BUN_SCRIPT_DIR/../package.json" ]; then
  CHECKOUT_INSTALL=1
fi
OWN_BUN=0
[ "$CHECKOUT_INSTALL" -eq 1 ] || [ "$PWA_OPTIONAL" -eq 1 ] || OWN_BUN=1
[ "$OWN_BUN_ONLY" -eq 0 ] || OWN_BUN=1
[ -z "${ELANOUS_DEV_STAGE:-}" ] && [ "$BUN_PIN" != latest ] || OWN_BUN=0
OWN_BUN="${ELANOUS_OWN_BUN:-$OWN_BUN}"
case "$PREFIX" in /*) ;; *) PREFIX="$PWD/$PREFIX" ;; esac
OWN_BUN_EXEC="$PREFIX/runtime/bun/$BUN_PIN/bun"

own_bun_target() {
  local cpu
  case "$(uname -m)" in arm64|aarch64) cpu=aarch64 ;; x86_64|amd64) cpu=x64 ;; *) return 1 ;; esac
  case "$(uname -s)" in
    Darwin)
      [ "$(sysctl -n sysctl.proc_translated 2>/dev/null)" != 1 ] || cpu=aarch64
      [ "$cpu" != x64 ] || [ "$(sysctl -n hw.optional.avx2_0 2>/dev/null)" = 1 ] || cpu=x64-baseline
      echo "darwin-$cpu" ;;
    Linux)
      local musl=''
      [ ! -f /etc/alpine-release ] || musl=-musl
      [ "$cpu" != x64 ] || grep -q avx2 /proc/cpuinfo 2>/dev/null || musl="$musl-baseline"
      echo "linux-$cpu$musl" ;;
    *) return 1 ;;
  esac
}
own_bun_ready() { [ -x "$OWN_BUN_EXEC" ] && [ "$("$OWN_BUN_EXEC" --version 2>/dev/null)" = "$BUN_PIN" ]; }
own_bun_unzip() { # <zip> <folder> <entry>
  if command -v unzip >/dev/null 2>&1; then unzip -q "$1" "$3" -d "$2"
  elif command -v python3 >/dev/null 2>&1; then python3 -c 'import sys,zipfile; zipfile.ZipFile(sys.argv[1]).extract(sys.argv[3], sys.argv[2])' "$1" "$2" "$3"
  elif command -v bun >/dev/null 2>&1; then bun -e '
      const fs = require("node:fs"), [zip, dir, name] = process.argv.slice(-3), z = fs.readFileSync(zip);
      let at = z.readUInt32LE(z.lastIndexOf(Buffer.from([80, 75, 5, 6])) + 16);
      for (; z.readUInt32LE(at) === 0x02014b50; at += 46 + z.readUInt16LE(at + 28) + z.readUInt16LE(at + 30) + z.readUInt16LE(at + 32)) {
        if (z.toString("utf8", at + 46, at + 46 + z.readUInt16LE(at + 28)) !== name) continue;
        const local = z.readUInt32LE(at + 42), from = local + 30 + z.readUInt16LE(local + 26) + z.readUInt16LE(local + 28);
        const body = z.subarray(from, from + z.readUInt32LE(at + 20)), out = dir + "/" + name;
        fs.mkdirSync(require("node:path").dirname(out), { recursive: true });
        fs.writeFileSync(out, z.readUInt16LE(at + 10) ? require("node:zlib").inflateRawSync(body) : body);
        process.exit(0);
      }
      process.exit(1);' "$1" "$2" "$3"
  else return 1; fi
}
# Everything happens in a private folder; the last step is one rename. A failure or a kill at any point leaves the old Bun in use.
own_bun() (
  own_bun_ready && exit 0
  set +e
  why() { echo "$(t "Elanous keeps using the Bun it has: $1. It tries again on its own." "지금 있는 Bun 으로 계속 씁니다: $1. 다음에 저절로 다시 합니다.")" >&2; exit 1; }
  target="$(own_bun_target)" || why "$(t 'no official Bun for this computer' '이 컴퓨터에 맞는 공식 Bun 이 없습니다')"
  root="$PREFIX/runtime/bun"
  mkdir -p "$root" || why "$(t 'the folder cannot be written' '폴더에 쓸 수 없습니다')"
  for old in "$root"/.new-*; do
    [ -d "$old" ] || continue
    kill -0 "${old##*-}" 2>/dev/null || rm -rf "$old"
  done
  me="$(sh -c 'echo $PPID')"
  work="$root/.new-$me"
  trap 'rm -rf "$work"' EXIT
  trap 'exit 143' TERM; trap 'exit 130' INT; trap 'exit 129' HUP
  mkdir "$work" || why "$(t 'the folder cannot be written' '폴더에 쓸 수 없습니다')"
  base="${ELANOUS_BUN_RELEASE_BASE:-https://github.com/oven-sh/bun/releases/download}/bun-v$BUN_PIN"
  zip="bun-$target.zip"
  get() { curl -fsSL --retry 2 --connect-timeout 15 --speed-limit 1024 --speed-time 30 --max-time 600 -o "$2" "$1" 2>/dev/null; }
  echo "$(t "Downloading Elanous's own Bun $BUN_PIN" "Elanous 전용 Bun $BUN_PIN 을 받는 중")" >&2
  get "$base/SHASUMS256.txt" "$work/sums" && get "$base/$zip" "$work/$zip" || why "$(t 'the download did not finish' '내려받기가 끝나지 않았습니다')"
  expected="$(awk -v name="$zip" '$2 == name || $2 == "*" name { print $1; exit }' "$work/sums")"
  if command -v sha256sum >/dev/null 2>&1; then actual="$(sha256sum "$work/$zip" | cut -d ' ' -f 1)"
  else actual="$(shasum -a 256 "$work/$zip" | cut -d ' ' -f 1)"; fi
  [ "${#expected}" -eq 64 ] && [ "$expected" = "$actual" ] || why "$(t 'the file does not match its official checksum' '받은 파일이 공식 해시와 다릅니다')"
  own_bun_unzip "$work/$zip" "$work" "bun-$target/bun" 2>/dev/null || why "$(t 'the file could not be unpacked' '압축을 풀지 못했습니다')"
  chmod 755 "$work/bun-$target/bun"
  [ "$("$work/bun-$target/bun" --version 2>/dev/null)" = "$BUN_PIN" ] || why "$(t 'the new Bun does not start here' '새 Bun 이 이 컴퓨터에서 켜지지 않습니다')"
  mkdir -p "$root/$BUN_PIN" && mv -f "$work/bun-$target/bun" "$OWN_BUN_EXEC" || why "$(t 'the folder cannot be written' '폴더에 쓸 수 없습니다')"
)
# versions/<name>/bun -> the Bun that copy runs on, replaced in one rename.
link_version_bun() { # <version folder> <bun>
  ln -s "$2" "$1/.bun-$$" && "$2" -e 'require("node:fs").renameSync(process.argv.at(-2), process.argv.at(-1))' "$1/.bun-$$" "$1/bun" || { rm -f "$1/.bun-$$"; return 1; }
}
# Start-up definitions written by earlier releases name the person's Bun. Only ours are touched: they also name PREFIX/current.
repoint_services() { # <old bun>
  local file
  for file in "$HOME"/Library/LaunchAgents/*elanous*.plist "${XDG_CONFIG_HOME:-$HOME/.config}"/systemd/user/*elanous*.service; do
    [ -f "$file" ] && [ ! -L "$file" ] && grep -qF "$PREFIX/current/" "$file" && grep -qF "$1" "$file" || continue
    "$PREFIX/current/bun" -e '
      const fs = require("node:fs"), [file, from, to] = process.argv.slice(-3), text = fs.readFileSync(file, "utf8");
      const next = text.split("<string>" + from + "</string>").join("<string>" + to + "</string>").replace(/^ExecStart=.*$/gm, l => l.split(from).join(to));
      if (next !== text) { fs.writeFileSync(file + ".new", next, { mode: fs.statSync(file).mode }); fs.renameSync(file + ".new", file); }
    ' "$file" "$1" "$PREFIX/bin/bun" || true
  done
  ! command -v systemctl >/dev/null 2>&1 || systemctl --user daemon-reload >/dev/null 2>&1 || true
}
if [ "$OWN_BUN_ONLY" -eq 1 ]; then
  VERSION_LINK="$(readlink "$PREFIX/current")" && [ -d "$PREFIX/current/" ] || { echo "⛔ no installed copy in $PREFIX" >&2; exit 1; }
  own_bun || exit 1
  OLD_BUN="$(readlink "$PREFIX/current/bun" || true)"
  link_version_bun "$PREFIX/$VERSION_LINK" "$OWN_BUN_EXEC"
  [ -z "$OLD_BUN" ] || [ "$OLD_BUN" = "$OWN_BUN_EXEC" ] || repoint_services "$OLD_BUN"
  exit 0
fi
BUN_NEEDS_INSTALL=0
if ! command -v bun >/dev/null 2>&1; then
  BUN_NEEDS_INSTALL=1
elif [ -z "${ELANOUS_DEV_STAGE:-}" ] && [ "$CHECKOUT_INSTALL" -eq 0 ] && [ -n "$BUN_ARCHIVE_PIN" ] && [ "$(bun --version 2>/dev/null || true)" != "$BUN_PIN" ]; then
  echo "warning: PATH bun does not match archive pin $BUN_PIN" >&2
  if [ "$BOOTSTRAP_BUN" -eq 1 ]; then BUN_NEEDS_INSTALL=1; fi
fi

# root(컨테이너·클라우드 이미지)엔 sudo 가 없는 일이 흔하다 — 안내 줄에 sudo 를 붙이면 그대로 쳐도 실패한다(09-25 베어 ubuntu:24.04 실측).
SUDO='sudo '
[ "$(id -u 2>/dev/null)" = 0 ] && SUDO=''
SUDO_APT_AVAILABLE=0
apt_prerequisites_needed() {
  [ "$INSTALL_DEPS" -eq 1 ] || return 1
  [ "$(required_command_family)" = debian ] || return 1
  command -v apt-get >/dev/null 2>&1 || return 1
  if [ "$BUN_NEEDS_INSTALL" -eq 1 ] && [ "$BOOTSTRAP_BUN" -eq 1 ]; then
    command -v curl >/dev/null 2>&1 || return 0
    command -v unzip >/dev/null 2>&1 || return 0
  fi
  return 1
}
if [ "$SUDO" != '' ] && command -v sudo >/dev/null 2>&1 && apt_prerequisites_needed; then
  # Only probe when a missing package may actually use apt. `sudo -l apt-get` checks
  # authorization for apt itself; a successful `sudo -n true` alone is not enough.
  if sudo -n -l apt-get >/dev/null 2>&1 || { [ "$INTERACTIVE" -eq 1 ] && [ -t 1 ] && [ -r /dev/tty ] && sudo -l apt-get >/dev/null; }; then
    SUDO_APT_AVAILABLE=1
  fi
fi

# 빠진 선행 명령을 «한 번에» 모아 한 줄로 댄다. bun 은 여기서 세지 않는다(없으면 아래에서 공식 설치기로 깐다).
missing_prerequisites() {
  MISSING=()
  if [ "$BUN_NEEDS_INSTALL" -eq 1 ] && [ "$BOOTSTRAP_BUN" -eq 1 ]; then
    command -v curl >/dev/null 2>&1 || MISSING+=(curl)
    if ! command -v unzip >/dev/null 2>&1; then
      # Root and consented sudo users on Debian can install the official Bun installer's unzip prerequisite.
      # A non-root user without sudo can extract Bun's release archive with the Ubuntu-provided Python stdlib.
      if { [ "$SUDO" = '' ] || [ "$SUDO_APT_AVAILABLE" -eq 1 ]; } &&
         [ "$INSTALL_DEPS" -eq 1 ] && [ "$(required_command_family)" = debian ]; then
        MISSING+=(unzip)
      elif ! command -v python3 >/dev/null 2>&1; then
        MISSING+=(unzip)
      fi
    fi
  fi
}
missing_prerequisites
INSTALLED_DEPS=''
DEPS_INSTALL_FAILED=0
APT_PREFIX=()
if [ "$SUDO" = '' ] && command -v apt-get >/dev/null 2>&1; then
  APT_PREFIX=(apt-get)
elif [ "$SUDO_APT_AVAILABLE" -eq 1 ]; then
  APT_PREFIX=(sudo apt-get)
fi
if [ "${#MISSING[@]}" -gt 0 ] && [ "$INSTALL_DEPS" -eq 1 ] && [ "${#APT_PREFIX[@]}" -gt 0 ] &&
   [ "$(required_command_family)" = debian ]; then
  DEPS_TO_INSTALL=("${MISSING[@]}")
  # Fresh container images ship with empty package lists — refresh once, then install without prompts.
  if DEBIAN_FRONTEND=noninteractive "${APT_PREFIX[@]}" update -qq >&2 &&
     DEBIAN_FRONTEND=noninteractive "${APT_PREFIX[@]}" install -y -qq "${DEPS_TO_INSTALL[@]}" >&2; then
    INSTALLED_DEPS="${DEPS_TO_INSTALL[*]}"
    echo "installed: $INSTALLED_DEPS" >&2
    missing_prerequisites
  else
    DEPS_INSTALL_FAILED=1
    echo '⛔ 자동 설치 실패 — 아래를 직접 실행하라 (automatic install failed — run the command below yourself):' >&2
  fi
fi
if [ "${#MISSING[@]}" -gt 0 ] || [ "$DEPS_INSTALL_FAILED" -eq 1 ]; then
  echo "⛔ required command missing: ${MISSING[*]}. Install it, then rerun this script:" >&2
  required_command_hint "${MISSING[*]}"
  exit 127
fi

OWN_BUN_READY=0
if [ "$OWN_BUN" -eq 1 ] && [ "$BOOTSTRAP_BUN" -eq 1 ] && own_bun; then
  OWN_BUN_READY=1
  bun() { "$OWN_BUN_EXEC" "$@"; }
elif [ "$OWN_BUN" -eq 1 ] && [ "$BOOTSTRAP_BUN" -eq 1 ] && ! command -v bun >/dev/null 2>&1; then
  echo "⛔ $(t 'Elanous was not installed: its Bun could not be downloaded. Check the internet connection and the free space, then run the same command again.' 'Elanous 를 설치하지 못했습니다: 필요한 Bun 을 받지 못했습니다. 인터넷 연결과 남은 공간을 확인하고 같은 명령을 다시 실행해 주세요.')" >&2
  exit 127
elif [ "$OWN_BUN" -eq 0 ] && [ "$BUN_NEEDS_INSTALL" -eq 1 ] && [ "$BOOTSTRAP_BUN" -eq 1 ]; then
  echo "installing bun ${BUN_PIN} with its official installer (https://bun.sh/install)" >&2
  if [ "$BUN_PIN" = latest ]; then BUN_ARGS=(); else BUN_ARGS=("bun-v${BUN_PIN}"); fi
  BUN_UNZIP_SHIM_DIR=''
  BUN_ORIGINAL_PATH="$PATH"
  if ! command -v unzip >/dev/null 2>&1 && command -v python3 >/dev/null 2>&1; then
    BUN_UNZIP_SHIM_DIR="$(mktemp -d "${TMPDIR:-/tmp}/elanous-unzip-shim.XXXXXX")"
    cat >"$BUN_UNZIP_SHIM_DIR/unzip" <<'PY'
#!/usr/bin/env python3
import sys
import zipfile
from pathlib import Path

args = sys.argv[1:]
destination = Path.cwd()
archive = None
index = 0
while index < len(args):
    arg = args[index]
    if arg == "-d":
        index += 1
        destination = Path(args[index])
    elif arg.startswith("-") and "d" in arg[1:]:
        index += 1
        destination = Path(args[index])
    elif not arg.startswith("-"):
        archive = Path(arg)
    index += 1
if archive is None:
    raise SystemExit("unzip shim: archive path required")
with zipfile.ZipFile(archive) as bundle:
    bundle.extractall(destination)
PY
    chmod 755 "$BUN_UNZIP_SHIM_DIR/unzip"
    PATH="$BUN_UNZIP_SHIM_DIR:$PATH"
    export PATH
    echo 'using Python zip extraction for Bun bootstrap (unzip unavailable)' >&2
  fi
  if curl -fsSL https://bun.sh/install | bash -s ${BUN_ARGS[@]+"${BUN_ARGS[@]}"} >&2; then
    export PATH="${BUN_INSTALL:-$HOME/.bun}/bin:$PATH"
    if [ -n "$BUN_ARCHIVE_PIN" ] && { [ ! -x "${BUN_INSTALL:-$HOME/.bun}/bin/bun" ] || [ "$("${BUN_INSTALL:-$HOME/.bun}/bin/bun" --version 2>/dev/null || true)" != "$BUN_PIN" ]; }; then
      echo '⛔ Bun bootstrap did not install the archive pin' >&2
      exit 127
    fi
  else
    echo "⚠️ bun bootstrap failed" >&2
    if [ -n "$BUN_ARCHIVE_PIN" ]; then exit 127; fi
  fi
  if [ -n "$BUN_UNZIP_SHIM_DIR" ]; then
    PATH="$BUN_ORIGINAL_PATH"
    BUN_BOOTSTRAP_BIN="${BUN_INSTALL:-$HOME/.bun}/bin"
    if [ -x "$BUN_BOOTSTRAP_BIN/bun" ]; then PATH="$BUN_BOOTSTRAP_BIN:$PATH"; fi
    export PATH
    rm -rf "$BUN_UNZIP_SHIM_DIR"
  fi
fi

# Git enables repository/worktree features but is not needed to boot the installed TUI.
# Keep this set aligned with the runtime-required entries in catalog/external-commands.yaml.
REQUIRED_COMMANDS=(bun)
for command in "${REQUIRED_COMMANDS[@]}"; do
  if ! command -v "$command" >/dev/null 2>&1; then
    echo "⛔ required command missing: $command. Install it, then rerun this script:" >&2
    required_command_hint "$command"
    exit 127
  fi
done

# bun 의 «실제 실행 파일» — PATH 의 이름이 아니라 bun 이 스스로 말하는 경로(링크를 끝까지 푼 것).
# 🩸 09-25 GCP debian-12 재설치: 로그인 셸은 $PREFIX/bin 이 PATH 맨 앞이라 `command -v bun` 이 우리가 전에 둔
#    $PREFIX/bin/bun 링크 «자신»을 가리켰고, `ln -sfn` 이 그것을 자기 자신으로 덮어 고리를 만들었다
#    (`bun: Too many levels of symbolic links` · 설치 rc 127 · 이후 `elanous` 가 전부 죽음). 업데이트·재설치 경로 전부가 여기를 지난다.
BUN_EXEC="$(bun -e 'process.stdout.write(process.execPath)' 2>/dev/null || true)"
# 래퍼에는 PATH 에 의존하지 않는 절대 실행 경로만 박는다. bun 이 경로를 못 대면(비정상 bun) PATH 에서 찾은 절대 경로로 물러서고,
# 그래도 절대 경로가 없으면 설치를 중단한다.
{ [ -n "$BUN_EXEC" ] && [ -x "$BUN_EXEC" ]; } || BUN_EXEC="$(command -v bun 2>/dev/null || true)"
case "$BUN_EXEC" in
  /*) [ -x "$BUN_EXEC" ] || { echo "⛔ bun executable is not available: $BUN_EXEC" >&2; exit 127; } ;;
  *) echo '⛔ bun executable absolute path is unavailable' >&2; exit 127 ;;
esac

[ "$OWN_BUN_READY" -eq 0 ] || BUN_EXEC="$OWN_BUN_EXEC"
RUN_BUN="$BUN_EXEC"
# The wrapper of a released copy follows `current`, so an update or a rollback changes the package and its Bun together.
[ "$OWN_BUN" -eq 0 ] || RUN_BUN="$PREFIX/current/bun"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd -P)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd -P)"
TMP=""
# RAIL-RELIABILITY-1210: a rail `timeout` (load ~80) TERMs this script mid-install. Untrapped, bash died without its EXIT trap:
# package.json stayed with the prepack hook rewritten to an absolute path (every later rail: «git diff failed») and a
# versions/<name>/ holding only package.json stayed behind. Signals now exit through cleanup, which puts the checkout back
# and removes a version dir this run created but never activated — `current` only ever points at a complete install.
PACK_RESTORE_PENDING=0
STAGE_DIR=""
VERSION_DIR_CREATED=0
VERSION_ACTIVATED=0
OWNED_CACHE_LOCK=""
cleanup() {
  if [ "$PACK_RESTORE_PENDING" = 1 ]; then
    cp "$PACK_SAVED" "$PACK_JSON" 2>/dev/null || true
    rm -f "$PACKED_REVISION" 2>/dev/null || true
  fi
  if [ "$VERSION_DIR_CREATED" = 1 ] && [ "$VERSION_ACTIVATED" = 0 ] && [ -n "${VERSION_DIR:-}" ] && [ "$(readlink "$PREFIX/current" || true)" != "versions/$VERSION_NAME" ]; then
    rm -rf "$VERSION_DIR" 2>/dev/null || true
  fi
  [ -z "${STAGE_DIR:-}" ] || rm -rf "$STAGE_DIR" 2>/dev/null || true
  [ -z "$TMP" ] || rm -rf "$TMP"
  [ -z "$OWNED_CACHE_LOCK" ] || rmdir "$OWNED_CACHE_LOCK" 2>/dev/null || true
}
trap cleanup EXIT
trap 'exit 143' TERM
trap 'exit 130' INT
trap 'exit 129' HUP

mkdir -p "$PREFIX"
if [ "$DEFAULT_INSTALL_CACHE" -eq 1 ] && [ "$BUN_INSTALL_CACHE_DIR" = "$PREFIX/cache" ]; then
  BUN_INSTALL_CACHE_DIR="$(cd "$PREFIX" && pwd -P)/cache"
  export BUN_INSTALL_CACHE_DIR
fi
PREFIX="$(cd "$PREFIX" && pwd -P)"
# Only the prefix-private cache participates. A shared Bun cache has
# other users which cannot be coordinated by this installer and is never pruned.
if [ "${BUN_INSTALL_CACHE_DIR:-}" = "$PREFIX/cache" ] && [ ! -L "$PREFIX/cache" ]; then
  mkdir -p "$PREFIX/cache" || { echo 'Could not create the private installer cache.' >&2; exit 1; }
  if ! mkdir "$PREFIX/.owned-cache-install.lock" 2>/dev/null; then
    echo 'The private installer cache is busy or its lock needs inspection; no installation was started.' >&2
    exit 1
  fi
  OWNED_CACHE_LOCK="$PREFIX/.owned-cache-install.lock"
fi
if [ "$MODIFY_PATH" -eq 1 ]; then
  STARTUP="${ELANOUS_SHELL_STARTUP:-}"
  if [ -z "$STARTUP" ]; then
    case "${SHELL:-}" in
      */zsh) STARTUP="$HOME/.zshrc" ;;
      *) STARTUP="$HOME/.bashrc" ;;
    esac
  fi
  mkdir -p "$(dirname "$STARTUP")"
  touch "$STARTUP"
  MARKER_START='# >>> elanous installer PATH >>>'
  MARKER_END='# <<< elanous installer PATH <<<'
  ENV_HOME_LINE="export ELANOUS_HOME=$(shell_quote "$PREFIX")"
  ENV_STATE_LINE='export ELANOUS_STATE_DIR="${ELANOUS_STATE_DIR:-$HOME/.elanous}"'
  PATH_LINE="export PATH=$(shell_quote "$PREFIX/bin"):\"\$PATH\""
  if grep -Fqx "$MARKER_START" "$STARTUP" && ! grep -Fqx "$PATH_LINE" "$STARTUP"; then
    echo "⛔ PATH block already points to a different installation prefix" >&2
    exit 1
  fi
  # bash 는 로그인 셸이 ~/.profile 을 읽고, ~/.bashrc 는 «비대화형이면 맨 앞에서 return» 한다(Debian 기본).
  # 🩸 2026-09-25 빈 debian:12 컨테이너: `bash -lc elanous`(= ssh 원격 명령·스크립트) → command not found. 그래서 ~/.profile 에도 쓴다.
  # zsh 도 같다: ~/.zshrc 는 «대화형» 만 읽고 `ssh host cmd`(비대화형)는 ~/.zshenv 만 읽는다.
  # 🩸 2026-09-28 msb1: ssh 원격 명령이 설치본을 못 찾아 🅣 의 원격 실행 태스크가 not-done 이 됐다. 그래서 ~/.zshenv 에도 쓴다.
  LOGIN_STARTUP=""
  if [ -z "${ELANOUS_SHELL_STARTUP:-}" ] && [ "$STARTUP" = "$HOME/.zshrc" ]; then
    LOGIN_STARTUP="$HOME/.zshenv"
  fi
  if [ -z "${ELANOUS_SHELL_STARTUP:-}" ] && [ "$STARTUP" = "$HOME/.bashrc" ]; then
    LOGIN_STARTUP="$HOME/.profile"
  fi
  if [ -n "$LOGIN_STARTUP" ]; then
    touch "$LOGIN_STARTUP"
    if grep -Fqx "$MARKER_START" "$LOGIN_STARTUP" && ! grep -Fqx "$PATH_LINE" "$LOGIN_STARTUP"; then
      echo "⛔ PATH block in $LOGIN_STARTUP already points to a different installation prefix" >&2
      exit 1
    fi
  fi
fi

write_path_block() {
  local file="$1" before_content="$2" path_file line file_mode in_block=0
  if [ -L "$file" ]; then
    echo "⛔ refusing to update PATH in symlinked shell startup file: $file" >&2
    return 1
  fi
  path_file="$(mktemp "${file}.elanous-path.XXXXXX")" || return 1
  {
    if [ "$before_content" = 1 ]; then
      printf '%s\n%s\n%s\n%s\n%s\n' "$MARKER_START" "$ENV_HOME_LINE" "$ENV_STATE_LINE" "$PATH_LINE" "$MARKER_END"
    fi
    while IFS= read -r line || [ -n "$line" ]; do
      if [ "$line" = "$MARKER_START" ]; then in_block=1; continue; fi
      if [ "$in_block" -eq 1 ]; then
        if [ "$line" = "$MARKER_END" ]; then in_block=0; fi
        continue
      fi
      printf '%s\n' "$line"
    done < "$file"
    if [ "$before_content" != 1 ]; then
      printf '\n%s\n%s\n%s\n%s\n%s\n' "$MARKER_START" "$ENV_HOME_LINE" "$ENV_STATE_LINE" "$PATH_LINE" "$MARKER_END"
    fi
  } > "$path_file"
  if [ "$in_block" -eq 1 ]; then
    rm -f "$path_file" || true
    echo "⛔ incomplete elanous PATH block in $file" >&2
    return 1
  fi
  if ! file_mode="$(stat -c '%a' "$file" 2>/dev/null)" && ! file_mode="$(stat -f '%Lp' "$file" 2>/dev/null)"; then
    rm -f "$path_file" || true
    echo "⛔ could not preserve permissions while updating PATH in $file" >&2
    return 1
  fi
  if ! chmod "$file_mode" "$path_file"; then
    rm -f "$path_file" || true
    echo "⛔ could not preserve permissions while updating PATH in $file" >&2
    return 1
  fi
  if ! mv -f "$path_file" "$file"; then
    rm -f "$path_file" || true
    echo "⛔ could not atomically update PATH in $file" >&2
    return 1
  fi
}

# A standalone installer fetches a verified release; explicit sources and checkouts keep their existing paths.
IS_CHECKOUT=0
if [ -f "$SCRIPT_DIR/install.sh" ] && [ -f "$REPO_ROOT/package.json" ] && grep -q '"name": *"elanous"' "$REPO_ROOT/package.json" 2>/dev/null; then
  IS_CHECKOUT=1
fi

# GitHub's `latest/download` pointer can become visible before every release asset has propagated.
# Retry the two release assets a bounded number of times; checksum and archive validation remain fail-closed.
LAST_DOWNLOAD_URL=''
download_latest_asset() {
  url="$1"
  output="$2"
  headers="${3:-}"
  attempt=1
  delay=1
  while [ "$attempt" -le 3 ]; do
    if [ -n "$headers" ]; then
      if effective_url=$(curl -fsSL -D "$headers" -w '%{url_effective}' -o "$output" "$url"); then
        LAST_DOWNLOAD_URL="$effective_url"
        return 0
      else
        status=$?
      fi
    elif effective_url=$(curl -fsSL -w '%{url_effective}' -o "$output" "$url"); then
      LAST_DOWNLOAD_URL="$effective_url"
      return 0
    else
      status=$?
    fi
    if [ "$attempt" -eq 3 ]; then return "$status"; fi
    echo "⚠ latest release asset download failed (attempt $attempt/3); retrying in ${delay}s: $url" >&2
    sleep "$delay"
    attempt=$((attempt + 1))
    delay=$((delay * 2))
  done
  return 1
}

INSTALL_CHANNEL=dev
if [ -z "$SOURCE" ] && [ "$IS_CHECKOUT" -eq 0 ]; then
  INSTALL_CHANNEL=official
  PUBLIC_RELEASE_BASE="https://github.com/ElanvitalAI/elanous/releases"
  RELEASE_BASE="${ELANOUS_RELEASE_BASE:-$PUBLIC_RELEASE_BASE}"
  if [ -n "${ELANOUS_VERSION:-}" ]; then
    RELEASE_DIR="${RELEASE_BASE%/}/download/v${ELANOUS_VERSION}/"
  else
    RELEASE_DIR="${RELEASE_BASE%/}/latest/download/"
  fi
  PACKAGE_URL="${RELEASE_DIR}elanous.tgz"
  CHECKSUM_URL="${RELEASE_DIR}SHA256SUMS"
  command -v curl >/dev/null 2>&1 || { echo "⛔ download failed: $PACKAGE_URL (curl missing)" >&2; exit 1; }
  TMP="$(mktemp -d "${TMPDIR:-/tmp}/elanous-install.XXXXXX")" || { echo "⛔ mktemp failed" >&2; exit 1; }
  if [ -z "${ELANOUS_VERSION:-}" ]; then
    case "$RELEASE_BASE" in
      http://*|https://*)
        download_latest_asset "$PACKAGE_URL" "$TMP/package.tgz" "$TMP/package.headers" || { echo "⛔ download failed: $PACKAGE_URL" >&2; exit 1; }
        RELEASE_TAG="$(awk 'tolower($1) == "location:" { $1=""; sub(/^[[:space:]]*/, ""); sub(/\r$/, ""); print }' "$TMP/package.headers" | sed -nE 's#^https?://[^[:space:]]*/releases/download/([^/?]+)/elanous\.tgz([?][^[:space:]]*)?$#\1#p' | tail -n 1)"
        if [ -n "$RELEASE_TAG" ]; then
          PACKAGE_URL="${RELEASE_BASE%/}/download/$RELEASE_TAG/elanous.tgz"
          CHECKSUM_URL="${RELEASE_BASE%/}/download/$RELEASE_TAG/SHA256SUMS"
        elif [ "${RELEASE_BASE%/}" = "$PUBLIC_RELEASE_BASE" ] || [ "$LAST_DOWNLOAD_URL" != "$PACKAGE_URL" ]; then
          echo "⛔ latest release redirect did not identify an immutable tag; refusing checksum fallback: $PACKAGE_URL" >&2
          exit 1
        fi
        # Static feeds serve the latest archive directly. The paired checksum below
        # must still match before installation, including if latest moves between requests.
        ;;
      *)
        # Local file release fixtures have no HTTP redirect chain or tag Location header.
        download_latest_asset "$PACKAGE_URL" "$TMP/package.tgz" || { echo "⛔ download failed: $PACKAGE_URL" >&2; exit 1; }
        case "$LAST_DOWNLOAD_URL" in
          file://*|http://*|https://*) PACKAGE_URL="$LAST_DOWNLOAD_URL" ;;
        esac
        CHECKSUM_URL="${PACKAGE_URL%elanous.tgz}SHA256SUMS"
        ;;
    esac
    download_latest_asset "$CHECKSUM_URL" "$TMP/SHA256SUMS" || { echo "⛔ download failed: $CHECKSUM_URL" >&2; exit 1; }
  else
    curl -fsSL -o "$TMP/package.tgz" "$PACKAGE_URL" || { echo "⛔ download failed: $PACKAGE_URL" >&2; exit 1; }
    curl -fsSL -o "$TMP/SHA256SUMS" "$CHECKSUM_URL" || { echo "⛔ download failed: $CHECKSUM_URL" >&2; exit 1; }
  fi
  EXPECTED="$(awk '$2 == "elanous.tgz" && $1 ~ /^[[:xdigit:]]+$/ && length($1) == 64 { print $1; exit }' "$TMP/SHA256SUMS")"
  [ -n "$EXPECTED" ] || { echo "⛔ checksum missing for elanous.tgz: $CHECKSUM_URL" >&2; exit 1; }
  if command -v sha256sum >/dev/null 2>&1; then
    ACTUAL="$(sha256sum "$TMP/package.tgz" | cut -d ' ' -f 1)"
  elif command -v shasum >/dev/null 2>&1; then
    ACTUAL="$(shasum -a 256 "$TMP/package.tgz" | cut -d ' ' -f 1)"
  else
    echo "⛔ SHA-256 verification needs sha256sum or shasum" >&2; exit 1
  fi
  [ "$(printf '%s' "$EXPECTED" | tr 'A-F' 'a-f')" = "$(printf '%s' "$ACTUAL" | tr 'A-F' 'a-f')" ] || { echo "⛔ checksum mismatch for $PACKAGE_URL: expected $EXPECTED actual $ACTUAL" >&2; exit 1; }
  METADATA_SOURCE="$PACKAGE_URL"
  INSTALL_TARBALL="$TMP/package.tgz"
  DOWNLOADED=1
	  # A real package contains package/src/cli/self-update.ts. The file name
	  # is not the signal: a renamed release tarball is still a real package.
	  # Install fixtures do not contain that file, so they still install.
	  # A missing PWA build refuses before bun add and before current or
	  # install.json moves.
	  if tar -tzf "$INSTALL_TARBALL" package/src/cli/self-update.ts >/dev/null 2>&1 \
	    && ! tar -tzf "$INSTALL_TARBALL" package/apps/pwa/out/index.html >/dev/null 2>&1; then
	    echo "⛔ PWA build missing in package (apps/pwa/out/index.html) — current and install metadata were not changed. Build it first: bun bin/elanous.mjs nexus build" >&2
	    exit 4
	  fi
fi

case "$SOURCE" in
  http://*|https://*)
    command -v curl >/dev/null 2>&1 || { echo "⛔ --source URL needs curl" >&2; exit 127; }
    TMP="$(mktemp -d "${TMPDIR:-/tmp}/elanous-install.XXXXXX")" || { echo "⛔ mktemp failed" >&2; exit 1; }
    curl -fsSL -o "$TMP/package.tgz" "$SOURCE" || { echo "⛔ download failed: $SOURCE" >&2; exit 1; }
    METADATA_SOURCE="$SOURCE"
    INSTALL_TARBALL="$TMP/package.tgz"
    SOURCE=""
    DOWNLOADED=1
    # A URL source is a package, not a checkout. Refuse a real package that
    # has no PWA build before the version directory exists.
    if tar -tzf "$INSTALL_TARBALL" package/src/cli/self-update.ts >/dev/null 2>&1 \
      && ! tar -tzf "$INSTALL_TARBALL" package/apps/pwa/out/index.html >/dev/null 2>&1; then
      echo "⛔ PWA build missing in package (apps/pwa/out/index.html) — current and install metadata were not changed. Build it first: bun bin/elanous.mjs nexus build" >&2
      exit 4
    fi
    ;;
esac

if [ "${DOWNLOADED:-0}" -eq 1 ]; then
  :
elif [ -n "$SOURCE" ]; then
  [ -f "$SOURCE" ] || { echo "⛔ source tarball missing: $SOURCE" >&2; exit 2; }
  TARBALL="$(cd "$(dirname "$SOURCE")" && pwd -P)/$(basename "$SOURCE")"
  METADATA_SOURCE="$TARBALL"
  TMP="$(mktemp -d "${TMPDIR:-/tmp}/elanous-install.XXXXXX")" || { echo "⛔ mktemp failed" >&2; exit 1; }
  INSTALL_TARBALL="$TMP/package.tgz"
  cp "$TARBALL" "$INSTALL_TARBALL"
	  # A real package contains package/src/cli/self-update.ts, whatever the
	  # --source file is named. Install fixtures do not contain that file,
	  # so they still install. A missing PWA build refuses before the version
	  # directory exists, so the install test's fake bun never sees a wrong
	  # cwd. A checkout install only warns.
	  if tar -tzf "$INSTALL_TARBALL" package/src/cli/self-update.ts >/dev/null 2>&1 \
	    && ! tar -tzf "$INSTALL_TARBALL" package/apps/pwa/out/index.html >/dev/null 2>&1; then
	    if [ "$PWA_OPTIONAL" -eq 1 ]; then
	      echo "ℹ PWA build not in package (apps/pwa/out/index.html) — --pwa-optional: installing without the web UI" >&2
	    else
	      echo "⛔ PWA build missing in package (apps/pwa/out/index.html) — current and install metadata were not changed. Build it first: bun bin/elanous.mjs nexus build" >&2
	      exit 4
	    fi
	  fi
else
  TMP="$(mktemp -d "${TMPDIR:-/tmp}/elanous-install.XXXXXX")" || { echo "⛔ mktemp failed" >&2; exit 1; }
  # 🆕 2026-09-24: 패키지가 PWA 빌드(apps/pwa/out/)를 싣는다 — 체크아웃에 빌드가 없으면 설치본에 웹 화면이 없다. 막지 않고 말한다.
  # The warning follows the package that will actually be installed. A checkout
  # without apps/pwa/out stays quiet when the test package already has the PWA,
  # so the installer's own stderr (temp-dir move, doctor) is not buried.
  if [ -n "${ELANOUS_INSTALL_TEST_PACKAGE_TGZ:-}" ]; then
    if ! tar -tzf "$ELANOUS_INSTALL_TEST_PACKAGE_TGZ" package/apps/pwa/out/index.html >/dev/null 2>&1; then
      echo "⚠ PWA build not found (apps/pwa/out/index.html) — the installed copy will have no web UI. Build it first: bun bin/elanous.mjs nexus build" >&2
    fi
  elif [ ! -f "$REPO_ROOT/apps/pwa/out/index.html" ]; then
    echo "⚠ PWA build not found (apps/pwa/out/index.html) — the installed copy will have no web UI. Build it first: bun bin/elanous.mjs nexus build" >&2
  fi
  sha256_of() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d ' ' -f 1; }
  # ONE-FINISHED-PACKAGE: another machine of ours packed this commit already, with its screen. Its checksum and its commit are looked at here, on the
  # copy that is installed. A wrong one is refused: nothing is packed instead, and the version in use stays.
  if [ -n "${ELANOUS_INSTALL_PACKAGE:-}" ]; then
    TARBALL="$TMP/elanous-given.tgz"
    cp "$ELANOUS_INSTALL_PACKAGE" "$TARBALL" || { echo "⛔ the given package cannot be read: $ELANOUS_INSTALL_PACKAGE" >&2; exit 1; }
    [ -n "${ELANOUS_INSTALL_PACKAGE_SHA256:-}" ] && [ "$(sha256_of "$TARBALL")" = "$ELANOUS_INSTALL_PACKAGE_SHA256" ] || { echo "⛔ checksum mismatch for the given package — current was not changed" >&2; exit 1; }
    GIVEN_COMMIT="$(tar -xzOf "$TARBALL" package/src/version/packed-revision.json 2>/dev/null | sed -n 's/.*"commit": *"\([0-9a-f]\{40\}\)".*/\1/p' || true)"
    [ -n "$GIVEN_COMMIT" ] && [ "$GIVEN_COMMIT" = "$(git -C "$REPO_ROOT" rev-parse HEAD 2>/dev/null || true)" ] || { echo "⛔ the given package is of commit ${GIVEN_COMMIT:-unknown}, not of this checkout — current was not changed" >&2; exit 1; }
  else
  # prepack's relative import resolves from the caller's cwd, and `cd` does
  # not move bun's cwd. A checkout install started outside the repo rewrites
  # those two hooks to $REPO_ROOT, packs, then puts package.json back.
  PACK_JSON="$REPO_ROOT/package.json"
  PACK_SAVED="$TMP/package.json.saved"
  PACKED_REVISION="$REPO_ROOT/src/version/packed-revision.json"
  cp "$PACK_JSON" "$PACK_SAVED"
  # 🩸 12-07 INSTALLER-PREPACK-RESTORE: bun pm pack 이 prepack 뒤에 실패하면 postpack 은
  # 달리지 않는다(실측: 포함 파일 EACCES → rc1 · postpack 0회) — prepack 이 쓴
  # src/version/packed-revision.json 이 체크아웃에 untracked 로 남아 레일 self-update 를
  # "checkout contains untracked files" 로 막는다. 치환(bun -e)이 실패해도 set -e 가 cp 복구
  # 전에 죽여 package.json 을 치환된 채 남긴다. ⇒ 치환부터 원복까지 한 set +e 구간으로 묶고,
  # pack 성패와 무관하게 원복(package.json 복구 + 잔여물 제거)이 먼저 일어난다.
  set +e
  PACK_RESTORE_PENDING=1
  bun -e 'const {readFileSync,writeFileSync}=require("node:fs"); const [file,root]=process.argv.slice(1); const pkg=JSON.parse(readFileSync(file,"utf8")); const prefix=root.endsWith("/") ? root : root + "/"; for (const name of ["prepack","postpack"]) { const hook=pkg.scripts?.[name]; if (typeof hook==="string") pkg.scripts[name]=hook.split("./").join(prefix); } writeFileSync(file, JSON.stringify(pkg, null, 2) + "\n");' "$PACK_JSON" "$REPO_ROOT"
  SUBST_RC=$?
  if [ "$SUBST_RC" -eq 0 ]; then
    (cd "$REPO_ROOT" && bun pm pack --destination "$TMP" >/dev/null)
    PACK_RC=$?
  else
    PACK_RC="$SUBST_RC"
    echo "⛔ package.json prepack/postpack 치환 실패" >&2
  fi
  # 원복은 pack 결과를 기다리지 않는다 — 실패한 pack 의 잔여물(packed-revision.json)도
  # postpack 대신 여기서 지운다. 성공 경로는 postpack 이 이미 지웠으므로 no-op 다.
  cp "$PACK_SAVED" "$PACK_JSON"
  rm -f "$PACKED_REVISION"
  PACK_RESTORE_PENDING=0
  set -e
  [ "$PACK_RC" -eq 0 ] || { echo "⛔ package tarball was not created" >&2; exit "$PACK_RC"; }
  TARBALL="$(find "$TMP" -maxdepth 1 -type f -name '*.tgz' -print -quit)"
  [ -n "$TARBALL" ] || { echo "⛔ package tarball was not created" >&2; exit 1; }
  # bun pm pack drops a gitignored apps/pwa/out — as a real directory and as a
  # symlink to .pwa-generations. Put its regular files in the tarball before
  # the missing-PWA check, whichever form the build left.
  if [ -f "$REPO_ROOT/apps/pwa/out/index.html" ]; then
    (cd "$REPO_ROOT" && bun -e 'import { packPwaOutput } from "./scripts/lib/pack-pwa-output.ts"; packPwaOutput(process.argv[1], process.argv[2]);' "$REPO_ROOT" "$TARBALL")
  fi
  if [ -d "$REPO_ROOT/src/ux-sim/worlds" ]; then
    (cd "$REPO_ROOT" && bun -e 'import { packWorldsOutput } from "./scripts/lib/pack-pwa-output.ts"; packWorldsOutput(process.argv[1], process.argv[2]);' "$REPO_ROOT" "$TARBALL")
  fi
  # ONE-FINISHED-PACKAGE: kept for the machines that take it instead of packing. The checksum is written last, so a package without one is not finished.
  # Only one with this commit's own screen: an install may go on with an older screen, and that one stays here.
  # The folder holds one package. Whatever goes wrong here, this install goes on.
  if [ -n "${ELANOUS_INSTALL_KEEP_PACKAGE:-}" ] && git -C "$REPO_ROOT" diff --quiet HEAD -- 2>/dev/null \
    && grep -q "\"$(git -C "$REPO_ROOT" rev-parse HEAD)\"" "$REPO_ROOT/apps/pwa/out/elanous-pwa-build.json" 2>/dev/null; then
    KEEP_DIR="$(dirname "$ELANOUS_INSTALL_KEEP_PACKAGE")"
    { mkdir -p "$KEEP_DIR" && find "$KEEP_DIR" -maxdepth 1 -type f -name '*.tgz*' -delete \
      && cp "$TARBALL" "$ELANOUS_INSTALL_KEEP_PACKAGE" && sha256_of "$TARBALL" > "$KEEP_DIR/.sum-$$" && mv "$KEEP_DIR/.sum-$$" "$ELANOUS_INSTALL_KEEP_PACKAGE.sha256"; } \
      || echo "⚠ the finished package was not kept for other machines" >&2
  fi
  fi
  INSTALL_TARBALL="$TARBALL"
  METADATA_SOURCE="$REPO_ROOT"
  # Only a checkout install is this repo. A missing git or a failed
  # rev-parse stays an empty value, same as before — the install does not die.
  METADATA_COMMIT="$(git -C "$REPO_ROOT" rev-parse HEAD 2>/dev/null || true)"
  # 체크아웃 설치는 package.json 버전이 늘 같다 — 폴더를 «버전 ⊕ 짧은 커밋»으로 지어야 재설치가
  # 앞 판을 덮지 않는다(롤백 = current 심링크 하나). 추적 파일이 커밋과 다르면 `-dirty` 를 붙인다.
  if [ -n "$METADATA_COMMIT" ]; then
    VERSION_SUFFIX="-$(printf '%s' "$METADATA_COMMIT" | cut -c1-12)"
    if [ -n "$(git -C "$REPO_ROOT" status --porcelain --untracked-files=no 2>/dev/null || true)" ]; then
      VERSION_SUFFIX="$VERSION_SUFFIX-dirty"
    fi
  fi
fi

# 버전을 «설치 전에» tarball 에서 읽는다 — 그래야 versions/<version>[-<커밋 12자>] 으로 곧장 깔고, 같은 판 재설치는
# 예전처럼 같은 폴더에 덮어쓴다(옛 판 폴더는 건드리지 않는다 = 롤백 가능).
PACKAGE_VERSION="$(tar -xzOf "$INSTALL_TARBALL" package/package.json 2>/dev/null | bun -e 'const t=await Bun.stdin.text(); try { process.stdout.write(String(JSON.parse(t).version ?? "")) } catch {}' || true)"
[ -n "$PACKAGE_VERSION" ] || { echo "⛔ package version missing in tarball: $INSTALL_TARBALL" >&2; exit 1; }
case "$PACKAGE_VERSION" in */*|*..*) echo "⛔ unsafe package version: $PACKAGE_VERSION" >&2; exit 1 ;; esac

# INST1 — an existing installation is never moved silently: no downgrade without --allow-downgrade
# (10-01: a running mbp went 0.2.7 → 0.2.6 unnoticed), and an interactive re-run asks before updating.
INSTALLED_VERSION=""
if [ -f "$PREFIX/install.json" ]; then
  INSTALLED_VERSION="$(bun -e 'try { const j=JSON.parse(await Bun.file(process.argv.at(-1)).text()); process.stdout.write(String(j.version ?? "")) } catch {}' "$PREFIX/install.json" || true)"
fi
if [ -n "$INSTALLED_VERSION" ]; then
  ORDER="$(bun -e 'const [a,b]=process.argv.slice(-2); try { process.stdout.write(String(Bun.semver.order(a,b))) } catch { process.stdout.write("0") }' "$PACKAGE_VERSION" "$INSTALLED_VERSION" || echo 0)"
  # SELF-UPDATE-DEV-OVER-RELEASE — `self-update --dev`/`--catch-up` proved this dev build comes after the installed release
  # (same x.y.z line · commit past the release) and names that release here. Honoured only for exactly that shape:
  # the named version is the installed one, the installed one is a release, and the package is a prerelease of the same x.y.z.
  if [ "$ORDER" = "-1" ] && [ -n "${ELANOUS_INSTALL_DEV_OVER_RELEASE:-}" ] && [ "${ELANOUS_INSTALL_DEV_OVER_RELEASE}" = "$INSTALLED_VERSION" ]; then
    case "$INSTALLED_VERSION" in
      *-*|*+*) ;;
      *) case "$PACKAGE_VERSION" in
           "$INSTALLED_VERSION"-*) ORDER=1; echo "$(t "Installing dev build $PACKAGE_VERSION over release $INSTALLED_VERSION (same line, after the release)." "릴리스 $INSTALLED_VERSION 위에 같은 판의 dev 빌드 $PACKAGE_VERSION 을(를) 설치합니다(릴리스 뒤 커밋).")" ;;
         esac ;;
    esac
  fi
  if [ "$ORDER" = "-1" ] && [ "$ALLOW_DOWNGRADE" -eq 0 ]; then
    echo "⛔ $(t "elanous $INSTALLED_VERSION is installed; $PACKAGE_VERSION is older, so nothing was changed. To go back on purpose, rerun with --allow-downgrade." "elanous $INSTALLED_VERSION 이(가) 설치돼 있고 $PACKAGE_VERSION 은(는) 더 낮은 판이라 아무것도 바꾸지 않았습니다. 일부러 내리려면 --allow-downgrade 를 붙여 다시 실행하세요.")" >&2
    exit 3
  fi
fi
VERSION_NAME="$PACKAGE_VERSION${VERSION_SUFFIX:-}"
# A dev update owns publication. Never exchange an already pinned realpath.
case "${ELANOUS_DEV_STAGE:-}" in *[!a-f0-9-]*) echo "Invalid dev stage" >&2; exit 1 ;; esac
if [ -n "${ELANOUS_DEV_STAGE:-}" ] && [ -e "$PREFIX/versions/$VERSION_NAME" ]; then
  VERSION_NAME="$PACKAGE_VERSION-$ELANOUS_DEV_STAGE${VERSION_SUFFIX:-}"
fi
VERSION_DIR="$PREFIX/versions/$VERSION_NAME"
# LAND-RUN-NO-RESULT-VERSION-DIR-SWAP (12-17 21:20 · 4 land jobs «no land result»): reinstalling the same name used to
# `bun add` into the live folder, and land-run/finisher jobs started from it died on ENOENT (land-desk.ts · uv_cwd ·
# a missing module). An installed folder is never rewritten in place: the new copy is built in a staging folder, the
# old folder is renamed aside (running jobs keep their cwd and open files · prune removes it once nothing holds it),
# and the staging folder takes the name in one atomic exchange — paths inside versions/<name>/ never go missing.
INSTALL_DIR="$VERSION_DIR"
[ -d "$VERSION_DIR" ] || VERSION_DIR_CREATED=1
if [ -f "$VERSION_DIR/node_modules/elanous/package.json" ]; then
  STAGE_DIR="$PREFIX/versions/.stage-$VERSION_NAME-$$"
  INSTALL_DIR="$STAGE_DIR"
fi
mkdir -p "$INSTALL_DIR"
if [ ! -f "$INSTALL_DIR/package.json" ]; then
  printf '{"private":true}\n' > "$INSTALL_DIR/package.json"
fi
if [ "$OWN_BUN" -eq 1 ]; then
  # The Bun the installed copy ran on until now. The earlier copies keep it, so a rollback to one of them starts as before.
  EARLIER_BUN="$(sed -n "s/^exec '\\([^']*\\)' .*/\\1/p" "$PREFIX/bin/elanous" 2>/dev/null | head -n 1 || true)"
  [ "$EARLIER_BUN" != "$RUN_BUN" ] || EARLIER_BUN="$(readlink "$RUN_BUN" || true)"
  for earlier in "$PREFIX"/versions/*/; do
    [ -x "$EARLIER_BUN" ] && [ "$earlier" != "$VERSION_DIR/" ] && [ ! -e "${earlier}bun" ] || continue
    link_version_bun "${earlier%/}" "$EARLIER_BUN" || true
  done
  link_version_bun "$INSTALL_DIR" "$BUN_EXEC" || { echo "⛔ $INSTALL_DIR cannot be written — current was not changed" >&2; exit 1; }
fi
# 🩸 2026-09-24 빈 GCP VM 실측: `--offline` 만 쓰면 bun 캐시가 빈 새 기계에서 의존성이 «전부» failed to resolve — 어떤
#    새 기계에서도 설치가 안 됐다(이 맥은 캐시가 차 있어 가려졌다). ⇒ 캐시로 먼저(빠르고 네트워크 없음) ⊕ 실패하면 레지스트리.
# Record absence before Bun creates the entry; an existing entry is never adopted.
OWNED_CACHE_DIGEST=""
OWNED_CACHE_NEW=0
if [ -n "$OWNED_CACHE_LOCK" ]; then
  OWNED_CACHE_DIGEST="$(bun -e 'const h=require("node:crypto").createHash("sha512"); for await (const c of Bun.file(process.argv.at(-1)).stream()) h.update(c); process.stdout.write(h.digest("hex"));' "$INSTALL_TARBALL")" || { echo 'Could not identify private cache archive.' >&2; exit 1; }
  OWNED_CACHE_ENTRY="$PREFIX/cache/@T@sha512-${OWNED_CACHE_DIGEST:0:32}@@@1"
  if [ ! -e "$OWNED_CACHE_ENTRY" ] && [ ! -L "$OWNED_CACHE_ENTRY" ]; then OWNED_CACHE_NEW=1; fi
fi
# Bun is the only runtime prerequisite. Skip lifecycle scripts: Bun otherwise runs optional
# utf-8-validate native builds on bare Ubuntu and fails without Python/compiler. Optional prebuilt
# packages (for example sharp) remain in the dependency graph.
if ! (cd "$INSTALL_DIR" && bun add --no-save --ignore-scripts --offline "$INSTALL_TARBALL" >/dev/null 2>&1); then
  echo "$(t 'Downloading the parts Elanous needs. This takes about a minute.' '엘라누스에 필요한 부품을 내려받는 중입니다. 1분쯤 걸립니다.')" >&2
  # bun prints «Blocked N postinstalls» and progress noise here — keep it out of the screen unless this step fails.
  ADD_LOG="$(mktemp "${TMPDIR:-/tmp}/elanous-bun-add.XXXXXX")"
  ADD_RC=0
  (cd "$INSTALL_DIR" && bun add --no-save --ignore-scripts "$INSTALL_TARBALL") >"$ADD_LOG" 2>&1 || ADD_RC=$?
  if [ "$ADD_RC" -ne 0 ]; then
    tail -n 20 "$ADD_LOG" >&2
    rm -f "$ADD_LOG"
    exit "$ADD_RC"
  fi
  rm -f "$ADD_LOG"
fi
echo "$(t "If something does not work later, run 'elanous doctor --fix --yes': it looks for what is missing and repairs it." "나중에 안 되는 것이 있으면 'elanous doctor --fix --yes' 를 입력하세요. 빠진 것을 찾아 고칩니다.")" >&2
if [ -n "${STAGE_DIR:-}" ]; then
  if [ ! -f "$STAGE_DIR/node_modules/elanous/package.json" ] || [ ! -f "$STAGE_DIR/node_modules/elanous/bin/elanous.mjs" ]; then
    echo "⛔ incomplete install in $STAGE_DIR (package or bin/elanous.mjs missing) — $VERSION_DIR and current were not changed" >&2
    exit 1
  fi
  RETIRED_DIR="$PREFIX/versions/.retired-$VERSION_NAME-$(date -u '+%Y%m%dT%H%M%SZ')-$$"
  # One atomic exchange (macOS renamex_np RENAME_SWAP · Linux renameat2 RENAME_EXCHANGE) so versions/<name>/ is never
  # absent. If the filesystem or OS cannot exchange directories, leave the existing installation untouched.
  if ! SWAP_MODE="$("$BUN_EXEC" -e '
    const { renameSync } = require("node:fs");
    const [live, stage, retired] = process.argv.slice(-3);
    const z = (s) => Buffer.from(s + "\0");
    let swapped = false;
    try {
      const { dlopen, FFIType } = require("bun:ffi");
      if (process.platform === "darwin") {
        const lib = dlopen("/usr/lib/libSystem.B.dylib", { renamex_np: { args: [FFIType.ptr, FFIType.ptr, FFIType.u32], returns: FFIType.i32 } });
        swapped = lib.symbols.renamex_np(z(stage), z(live), 2) === 0;
      } else if (process.platform === "linux") {
        const lib = dlopen("libc.so.6", { renameat2: { args: [FFIType.i32, FFIType.ptr, FFIType.i32, FFIType.ptr, FFIType.u32], returns: FFIType.i32 } });
        swapped = lib.symbols.renameat2(-100, z(stage), -100, z(live), 2) === 0;
      }
    } catch { swapped = false; }
    // After the exchange the old copy sits at the staging name; a failed rename leaves it there for prune (never deleted here).
    if (swapped) { try { renameSync(stage, retired); } catch {} process.stdout.write("exchange"); }
    else { throw new Error("atomic directory exchange unavailable; existing installation was not changed"); }
  ' "$VERSION_DIR" "$STAGE_DIR" "$RETIRED_DIR")"; then
    echo "⛔ could not swap the new copy into $VERSION_DIR — the running copy stays · current was not changed" >&2
    exit 1
  fi
  STAGE_DIR=""
  echo "kept the running copy of $VERSION_NAME aside as versions/$(basename "$RETIRED_DIR") ($SWAP_MODE · removed by self-update prune once no process holds it)" >&2
fi
# PWA-RUNTIME-LEAN: the package carries the static PWA (apps/pwa/out) built from this commit.
# Turn it into the .pwa-generations symlink layout so `nexus build` and later swaps work in place
# without moving it aside, and without installing apps/pwa/node_modules. Never fails the install:
# on any problem the packaged directory stays as it is and keeps being served.
PWA_ADOPT="$VERSION_DIR/node_modules/elanous/apps/pwa/scripts/static-generation.ts"
if [ -f "$PWA_ADOPT" ] && [ -e "$VERSION_DIR/node_modules/elanous/apps/pwa/out" ]; then
  "${BUN_EXEC:-bun}" "$PWA_ADOPT" adopt-packaged 2>&1 | tail -n 1 >&2 || true
fi
# Never activate an incomplete version dir: the package and its entry must be in place before `current` moves.
if [ ! -f "$VERSION_DIR/node_modules/elanous/package.json" ] || [ ! -f "$VERSION_DIR/node_modules/elanous/bin/elanous.mjs" ]; then
  echo "⛔ incomplete install in $VERSION_DIR (package or bin/elanous.mjs missing) — current was not changed" >&2
  exit 1
fi
mkdir -p "$PREFIX/bin"
# 절대 bun 경로를 설치 때 박고 엔트리는 current 를 거친다 — cron/systemd 의 짧은 PATH 와 판 전환 모두 지원.
WRAPPER="$PREFIX/bin/.elanous-$$"
BUN_MISSING_MSG="$(t 'bun not found: %s — run the installer again' 'bun 을 찾을 수 없습니다: %s — 설치기를 다시 실행하세요')"
{
  printf '#!/bin/sh\n'
  printf '# elanous-wrapper\n'
  printf '[ -n "${ELANOUS_HOME:-}" ] || export ELANOUS_HOME=%s\n' "$(shell_quote "$PREFIX")"
  printf '[ -n "${ELANOUS_STATE_DIR:-}" ] || export ELANOUS_STATE_DIR="$HOME/.elanous"\n'
  printf 'case ":$PATH:" in *:%s:*) ;; *) export PATH=%s:"$PATH" ;; esac\n' "$(shell_quote "$PREFIX/bin")" "$(shell_quote "$PREFIX/bin")"
  # HQ-CLI-RESIDENT: a gate-shaped read (work next · msg list · work hq-tool) is answered by the local nexus before bun starts.
  printf '[ -r %s ] && . %s\n' "$(shell_quote "$PREFIX/current/node_modules/elanous/bin/hq-fast.sh")" "$(shell_quote "$PREFIX/current/node_modules/elanous/bin/hq-fast.sh")"
  printf 'if [ ! -x %s ]; then\n' "$(shell_quote "$RUN_BUN")"
  printf '  printf '\''%s\\n'\'' %s >&2\n' "$BUN_MISSING_MSG" "$(shell_quote "$RUN_BUN")"
  printf '  exit 127\n'
  printf 'fi\n'
  printf 'exec %s %s "$@"\n' "$(shell_quote "$RUN_BUN")" "$(shell_quote "$PREFIX/current/node_modules/elanous/bin/elanous.mjs")"
} > "$WRAPPER"
chmod +x "$WRAPPER"
mv -f "$WRAPPER" "$PREFIX/bin/elanous"
ELN="$PREFIX/bin/eln"
ELN_ON_PATH="$(command -v eln 2>/dev/null || true)"
if { [ -n "$ELN_ON_PATH" ] && [ "$ELN_ON_PATH" != "$ELN" ]; } ||
   { { [ -e "$ELN" ] || [ -L "$ELN" ]; } &&
     { [ -L "$ELN" ] || [ ! -f "$ELN" ] || [ "$(sed -n '2p' "$ELN")" != '# elanous-wrapper' ]; }; }; then
  echo "⚠ eln: $(t 'already used by another program, so it was not created — run elanous instead.' '이미 다른 프로그램이 eln 을 써서 만들지 않았습니다 — elanous 로 실행하세요.')"
  ELN_AVAILABLE=0
else
  cp "$PREFIX/bin/elanous" "$ELN.$$" && mv -f "$ELN.$$" "$ELN"
  ELN_AVAILABLE=1
fi
# els = `elanous side …` 바로가기. eln 과 같은 방식: 다른 프로그램이 els 를 쓰면 만들지 않는다.
ELS="$PREFIX/bin/els"
ELS_ON_PATH="$(command -v els 2>/dev/null || true)"
if { [ -n "$ELS_ON_PATH" ] && [ "$ELS_ON_PATH" != "$ELS" ]; } ||
   { { [ -e "$ELS" ] || [ -L "$ELS" ]; } &&
     { [ -L "$ELS" ] || [ ! -f "$ELS" ] || [ "$(sed -n '2p' "$ELS")" != '# elanous-wrapper' ]; }; }; then
  echo "⚠ els: $(t 'already used by another program, so it was not created — run elanous side instead.' '이미 다른 프로그램이 els 를 써서 만들지 않았습니다 — elanous side 로 실행하세요.')"
else
  printf '#!/bin/sh\n# elanous-wrapper\nexec "$(dirname "$0")/elanous" side "$@"\n' > "$ELS.$$"
  chmod +x "$ELS.$$"
  mv -f "$ELS.$$" "$ELS"
fi
# 대화형 셸은 bun 도 같은 bin 에서 찾는다(래퍼 자체는 이 링크나 PATH 에 의존하지 않는다).
case "$BUN_EXEC" in
  "$PREFIX/bin/bun"|"$PREFIX/bin/bun/") ;;   # 자기 자신에게 잇지 않는다(고리)
  *) ln -sfn "$RUN_BUN" "$PREFIX/bin/bun" ;;
esac

INSTALLED_PACKAGE="$VERSION_DIR/node_modules/elanous/package.json"
VERSION="$(bun -e 'const p=JSON.parse(await Bun.file(process.argv.at(-1)).text()); process.stdout.write(p.version)' "$INSTALLED_PACKAGE")"
[ -n "$VERSION" ] || { echo "⛔ package version missing: $INSTALLED_PACKAGE" >&2; exit 1; }
INSTALLED_AT="$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
bun -e '
  const [version,versionDir,source,installedAt,checkoutCommit,installChannel,packagePath]=process.argv.slice(-7);
  let packed = {};
  try { packed = await Bun.file(packagePath).json() ?? {}; } catch {}
  const commit = checkoutCommit || (/^[0-9a-f]{40}$/.test(packed.commit ?? "") ? packed.commit : "");
  const channel = installChannel === "official" && /^\d+\.\d+\.\d+$/.test(version) ? "official" : "dev";
  const builtAt = Number.isSafeInteger(packed.builtAt) && packed.builtAt > 0 && (!checkoutCommit || checkoutCommit === packed.commit) ? packed.builtAt : undefined;
  const owner = process.env.ELANOUS_INSTALL_OWNER === "desktop-app" ? "desktop-app" : undefined;
  console.log(JSON.stringify({version,versionDir,source,installedAt,channel,builtAt,...(commit ? {commit} : {}),...(owner ? {owner} : {})}));
' "$VERSION" "versions/$VERSION_NAME" "$METADATA_SOURCE" "$INSTALLED_AT" "${METADATA_COMMIT:-}" "$INSTALL_CHANNEL" \
  "$VERSION_DIR/node_modules/elanous/src/version/packed-revision.json" > "$PREFIX/.install-$$.json"
# 판 폴더에도 같은 것을 둔다 — `elanous --version` 은 «자기 판»의 것을 읽는다(롤백한 판이 마지막 설치의 커밋을 말하지 않게).
cp "$PREFIX/.install-$$.json" "$VERSION_DIR/install.json"
if [ -n "${ELANOUS_DEV_STAGE:-}" ]; then
  mv -f "$PREFIX/.install-$$.json" "$PREFIX/.stage-$ELANOUS_DEV_STAGE.json"
  VERSION_ACTIVATED=1
  if [ "$(uname -s)" = Darwin ]; then
    chmod +x "$VERSION_DIR"/node_modules/node-pty/prebuilds/*/spawn-helper 2>/dev/null || true
  fi
  exit 0
fi
# Publish one complete dependency tree and identity. Pinned graph jobs keep their old realpath.
bun -e '
  const fs = require("node:fs");
  const [prefix, target] = process.argv.slice(-2);
  const next = prefix + "/.current-" + process.pid;
  fs.symlinkSync(target, next);
  try { fs.renameSync(next, prefix + "/current"); } finally { fs.rmSync(next, { force: true }); }
' "$PREFIX" "versions/$VERSION_NAME"
VERSION_ACTIVATED=1
mv -f "$PREFIX/.install-$$.json" "$PREFIX/install.json"
# Record the archive identity only after publication. Reinstalling the same
# archive must not displace the last distinct one. History alone does not confer
# ownership: only separately recorded private-cache entries may be removed.
bun -e '
  const fs = require("node:fs"), crypto = require("node:crypto"), path = require("node:path");
  const [prefix, archive, ownedLock, isNew] = process.argv.slice(-4);
  const file = path.join(prefix, "cache-archive-history.json"), temp = file + "." + process.pid, lock = file + ".lock";
  let held = false;
  try {
    // Do not guess after an interrupted or concurrent writer: report and leave
    // the old history intact. A stale lock needs human inspection.
    fs.mkdirSync(lock); held = true;
    const hasher = crypto.createHash("sha512");
    for await (const chunk of Bun.file(archive).stream()) hasher.update(chunk);
    const digest = hasher.digest("hex");
    let old = {};
    try { old = JSON.parse(fs.readFileSync(file, "utf8")); } catch (e) { if (e.code !== "ENOENT") throw e; }
    const valid = s => typeof s === "string" && /^[a-f0-9]{128}$/.test(s);
    if ((old.current !== undefined && !valid(old.current)) || (old.previous !== undefined && !valid(old.previous))) throw new Error("invalid archive history");
    const previous = old.current === digest ? old.previous : old.current;
    const history = { current: digest, ...(valid(previous) && previous !== digest ? { previous } : {}) };
    fs.writeFileSync(temp, JSON.stringify(history) + "\n", { mode: 0o600 });
    fs.renameSync(temp, file);
    if (ownedLock) {
      try {
        const root = path.join(prefix, "cache"), manifest = path.join(prefix, "owned-cache-entries.json");
        let entries = [];
        try {
          if (!fs.lstatSync(manifest).isFile()) throw new Error("manifest is not a regular file");
          const saved = JSON.parse(fs.readFileSync(manifest, "utf8"));
          if (saved.schema !== 1 || !Array.isArray(saved.entries)) throw new Error("invalid manifest");
          entries = saved.entries;
        } catch (e) { if (e.code !== "ENOENT") throw e; }
        if (entries.some(x => !x || !valid(x.digest) || !Number.isSafeInteger(x.dev) || !Number.isSafeInteger(x.ino) || !valid(x.packageHash))) throw new Error("invalid manifest entry");
        const entryPath = d => path.join(root, `@T@sha512-${d.slice(0, 32)}@@@1`);
        const inspect = d => {
          const dir = entryPath(d), st = fs.lstatSync(dir);
          if (!st.isDirectory()) throw new Error("not a directory");
          const packageFile = path.join(dir, "package.json");
          if (!fs.lstatSync(packageFile).isFile()) throw new Error("package metadata is not a regular file");
          const bytes = fs.readFileSync(packageFile), pkg = JSON.parse(bytes);
          if (pkg.name !== "elanous" || typeof pkg.version !== "string" || !pkg.version) throw new Error("unrecognized package");
          return { digest: d, dev: st.dev, ino: st.ino, packageHash: crypto.createHash("sha512").update(bytes).digest("hex") };
        };
        if (isNew === "1") {
          const entry = inspect(digest);
          entries = entries.filter(x => x.digest !== digest);
          entries.push(entry);
        }
        const save = () => {
          fs.writeFileSync(manifest + "." + process.pid, JSON.stringify({ schema: 1, entries }) + "\n", { mode: 0o600 });
          fs.renameSync(manifest + "." + process.pid, manifest);
        };
        // Persist ownership before deleting anything, so a cut cannot invent ownership.
        save();
        const kept = [];
        for (const entry of entries) {
          // Bun truncates archive digests in directory names; never delete a
          // directory whose key also belongs to either protected archive.
          if (entry.digest.slice(0, 32) === history.current.slice(0, 32) || (history.previous && entry.digest.slice(0, 32) === history.previous.slice(0, 32))) { kept.push(entry); continue; }
          try {
            const observed = inspect(entry.digest);
            if (observed.dev !== entry.dev || observed.ino !== entry.ino || observed.packageHash !== entry.packageHash) throw new Error("entry identity changed");
            fs.rmSync(entryPath(entry.digest), { recursive: true });
          } catch (e) {
            // ENOENT can name missing metadata inside an existing entry, not just a missing entry.
            console.error(`Could not remove owned cache entry ${entryPath(entry.digest)}: ${e.message}`);
            kept.push(entry);
          }
        }
        entries = kept;
        save();
      } catch (e) { console.error(`Could not clean private cache: ${e.message}`); }
    }
  } catch (e) {
    console.error(`Could not record cache archive history: ${e.message}`);
  } finally {
    try { fs.rmSync(temp, { force: true }); } catch {}
    if (held) try { fs.rmdirSync(lock); } catch {}
  }
' "$PREFIX" "$INSTALL_TARBALL" "$OWNED_CACHE_LOCK" "$OWNED_CACHE_NEW" || echo 'Could not record cache archive history.' >&2
# Report tarball cache entries whose identity cannot be established. Never remove
# them: Bun's tarball keys do not identify the package they contain.
bun -e '
  const fs = require("node:fs"), path = require("node:path");
  const root = process.argv.at(-1);
  let names;
  try { names = fs.readdirSync(root); } catch (e) {
    if (e.code !== "ENOENT") console.error(`Could not inspect Bun cache ${root}: ${e.message}`);
    process.exit(0);
  }
  for (const name of names) {
    if (!name.startsWith("@T@")) continue;
    const entry = path.join(root, name);
    try {
      if (!fs.lstatSync(entry).isDirectory()) throw new Error("not a directory");
      const pkg = JSON.parse(fs.readFileSync(path.join(entry, "package.json"), "utf8"));
      if (typeof pkg.name !== "string" || !pkg.name || typeof pkg.version !== "string" || !pkg.version) throw new Error("missing package identity");
    } catch { console.error(`Unrecognized Bun cache entry retained: ${entry}`); }
  }
' "${BUN_INSTALL_CACHE_DIR:-${BUN_INSTALL:-$HOME/.bun}/install/cache}" || echo 'Could not inspect Bun cache.' >&2
[ "$OWN_BUN_READY" -eq 0 ] || [ -z "$EARLIER_BUN" ] || [ "$EARLIER_BUN" = "$BUN_EXEC" ] || repoint_services "$EARLIER_BUN"

# Darwin only: bun blocks dependency lifecycle scripts in the install prefix,
# so the repo postinstall chmod never reaches this copy of spawn-helper.
# Missing file or chmod failure must not fail the install.
if [ "$(uname -s)" = "Darwin" ]; then
  if [ -n "${ELANOUS_INSTALL_SPAWN_HELPER_CHMOD:-}" ]; then
    "$ELANOUS_INSTALL_SPAWN_HELPER_CHMOD" "$PREFIX"/current/node_modules/node-pty/prebuilds/*/spawn-helper 2>/dev/null || true
  else
    chmod +x "$PREFIX"/current/node_modules/node-pty/prebuilds/*/spawn-helper 2>/dev/null || true
  fi
fi

# The guardian's host-baseline may run less often than an upgrade permits.
# Ask the newly installed relay door now, but do not disturb a pinned relay,
# a different state directory, or an unknown/unreachable job.
if [ "$(uname -s)" = "Darwin" ]; then
  relay_resident="$("$PREFIX/bin/elanous" brain relay resident --hq 2>/dev/null)" || relay_resident=''
  case "$relay_resident" in
    'resident=no · '*' · stale, reinstall'*)
      if ! "$PREFIX/bin/elanous" brain relay install --hq --drain --background; then
        echo 'Warning: could not start the brain relay replacement; guardian will retry.' >&2
      fi ;;
  esac
fi

if [ "$MODIFY_PATH" -eq 1 ]; then
  if [ -z "${ELANOUS_SHELL_STARTUP:-}" ] && [ "$STARTUP" = "$HOME/.bashrc" ]; then
    # Debian's default ~/.bashrc returns before reaching appended lines for SSH commands.
    write_path_block "$STARTUP" 1 || exit 1
  else
    write_path_block "$STARTUP" 0 || exit 1
  fi
  if [ -n "${LOGIN_STARTUP:-}" ]; then
    write_path_block "$LOGIN_STARTUP" 0 || exit 1
  fi
fi

echo "$(t "Installed elanous $VERSION at $PREFIX/bin/elanous" "elanous $VERSION 을(를) 설치했습니다: $PREFIX/bin/elanous")"
[ -z "$INSTALLED_DEPS" ] || echo "installed: $INSTALLED_DEPS"

START_SETUP=$INTERACTIVE
[ "$RUN_SETUP" -eq 1 ] || START_SETUP=0
# A fresh headless install must return to its caller. A bare CLI launch requires
# stdin TTY; only an explicit setup executor can take over that headless flow.
if [ -z "$INSTALLED_VERSION" ] && [ "$RUN_SETUP" -eq 1 ] && { [ "$INTERACTIVE" -eq 1 ] || [ -n "${ELANOUS_INSTALL_SETUP_EXEC:-}" ]; }; then START_SETUP=1; fi

# Bootstrap selects only non-sudo tools and PATH; sudo items are printed as a short plan.
if ELANOUS_INSTALL_PREFIX="$PREFIX" PATH="$PREFIX/bin:$PATH" "$PREFIX/bin/elanous" bootstrap >"$TMP/bootstrap.out" 2>"$TMP/bootstrap.err"; then
  sed '/^Remaining fixable: /d' "$TMP/bootstrap.out"
  cat "$TMP/bootstrap.err" >&2
  # Repair non-sudo prerequisites, including the managed Python environment.
  # A failed repair is nonfatal; the independent doctor check below reports it.
  ELANOUS_INSTALL_PREFIX="$PREFIX" PATH="$PREFIX/bin:$PATH" "$PREFIX/bin/elanous" doctor --json >"$TMP/before.json" 2>"$TMP/before.err" || true
  if bun -e '
    const report = await Bun.file(process.argv[1]).json();
    if (!report.readiness?.items?.some(i => i.id === "python-env" && i.status === "fixable")) process.exit(1);
  ' "$TMP/before.json" 2>/dev/null; then
    ELANOUS_INSTALL_PREFIX="$PREFIX" PATH="$PREFIX/bin:$PATH" "$PREFIX/bin/elanous" python setup --yes >"$TMP/python.out" 2>"$TMP/python.err" || true
  fi
  REMAINING_FIXABLE=""
  ELANOUS_INSTALL_PREFIX="$PREFIX" PATH="$PREFIX/bin:$PATH" "$PREFIX/bin/elanous" doctor --json >"$TMP/doctor.json" 2>"$TMP/doctor.err" || true
  if REMAINING_FIXABLE="$(bun -e '
      const report = await Bun.file(process.argv[1]).json();
      if (!report.ok || !Array.isArray(report.readiness?.items)) process.exit(1);
      process.stdout.write(report.readiness.items.filter(i => i.status === "fixable").map(i => i.id).join(", "));
    ' "$TMP/doctor.json")"; then
    :
  else
    REMAINING_FIXABLE="doctor-check"
  fi
  if [ -n "$REMAINING_FIXABLE" ]; then
    # Shell-quoted so the printed command runs as copied even when the prefix has spaces.
    FIX_BIN=""
    printf -v FIX_BIN '%q' "$PREFIX/bin/elanous"
    echo "$(t "Setup: prerequisite repairs remain: $REMAINING_FIXABLE — run: $FIX_BIN doctor --fix --yes" "설정: 남은 필수 환경 복구: $REMAINING_FIXABLE — 실행: $FIX_BIN doctor --fix --yes")"
  else
    echo "$(t 'Setup: prerequisite repairs completed.' '설정: 필수 환경 복구를 완료했습니다.')"
  fi
else
  cat "$TMP/bootstrap.out"
  cat "$TMP/bootstrap.err" >&2
  RETRY_BIN=""
  RETRY_ENV_PREFIX=""
  RETRY_ENV_PATH=""
  printf -v RETRY_BIN '%q' "$PREFIX/bin/elanous"
  printf -v RETRY_ENV_PREFIX 'ELANOUS_INSTALL_PREFIX=%q' "$PREFIX"
  printf -v RETRY_ENV_PATH 'PATH=%q' "$PREFIX/bin:$PATH"
  RETRY_COMMAND="$RETRY_ENV_PREFIX $RETRY_ENV_PATH $RETRY_BIN bootstrap"
  echo "Bootstrap failed; retry: $RETRY_COMMAND" >&2
  exit 1
fi

# Keep the remaining next steps that automatic prerequisite repair does not perform.
echo ""
echo "$(t 'Next:' '다음:')"
case ":$PATH:" in
  *":$PREFIX/bin:"*) ;;
  *) if [ "$MODIFY_PATH" -eq 1 ]; then echo "  $(t "open a new shell (or: source $STARTUP)" "새 셸을 여세요(또는: source $STARTUP)")"; else echo "  $(t "add $PREFIX/bin to PATH" "$PREFIX/bin 을 PATH 에 넣으세요")"; fi ;;
esac
if [ "$START_SETUP" -eq 0 ]; then echo "  $(t "Run in a terminal: $PREFIX/bin/elanous   # first-time setup" "터미널에서 실행: $PREFIX/bin/elanous   # 첫 설정")"; fi
# Tools for people who write programs: not between a new person and the first setup that starts right below.
if [ "$START_SETUP" -eq 1 ]; then :
elif PATH="$PREFIX/bin:$PATH" command -v gh >/dev/null 2>&1; then
  if ! PATH="$PREFIX/bin:$PATH" gh auth status >/dev/null 2>&1; then echo "  gh auth login"; fi
else
  echo "  $(t 'install gh, then: gh auth login' 'gh 를 설치한 뒤: gh auth login')"
fi
if [ "$START_SETUP" -eq 1 ]; then :
elif [ "$ELN_AVAILABLE" -eq 1 ]; then
  echo "  $(t 'eln harness say "<one line of what you want>" (or: elanous harness say)' 'eln harness say "<하고 싶은 일 한 줄>" (또는: elanous harness say)')"
else
  echo "  $(t 'elanous harness say "<one line of what you want>"' 'elanous harness say "<하고 싶은 일 한 줄>"')"
fi
echo "  $(t 'check anytime: elanous setup --non-interactive' '언제든 점검: elanous setup --non-interactive')"

# INST2 — finish in the same window: start first-time setup with the absolute wrapper (no source, no new shell).
if [ "$START_SETUP" -eq 1 ]; then
  echo ""
  echo "$(t 'Starting first-time setup… (skip it next time with --no-setup)' '첫 설정을 시작합니다… (다음에 건너뛰려면 --no-setup)')"
  case ":$PATH:" in
    *":$PREFIX/bin:"*) ;;
    *) echo "  $(t "(new shells will find elanous on PATH; this window uses $PREFIX/bin/elanous)" "(새 셸에서는 PATH 로 elanous 를 찾습니다 · 이 창은 $PREFIX/bin/elanous 를 씁니다)")" ;;
  esac
  if [ "$INTERACTIVE" -eq 1 ]; then
    # INST3 (10-01 · minih tmux): pass the actual tty device, not a fresh /dev/tty open.
    SETUP_TTY=/dev/tty
    REAL_TTY="$(ps -o tty= -p $$ 2>/dev/null | tr -d ' ')"
    case "$REAL_TTY" in
      ''|'?'|'??') ;;
      *) if [ -r "/dev/$REAL_TTY" ] && [ -w "/dev/$REAL_TTY" ]; then SETUP_TTY="/dev/$REAL_TTY"; fi ;;
    esac
    if [ -n "${ELANOUS_INSTALL_SETUP_EXEC:-}" ]; then
      ELANOUS_INSTALL_SETUP_TTY="$SETUP_TTY" ELANOUS_INSTALL_FIRST_RUN=1 exec "$ELANOUS_INSTALL_SETUP_EXEC" "$PREFIX/bin/elanous"
    fi
    ELANOUS_INSTALL_FIRST_RUN=1 exec "$PREFIX/bin/elanous" <"$SETUP_TTY"
  fi
  if [ -n "${ELANOUS_INSTALL_SETUP_EXEC:-}" ]; then
    ELANOUS_INSTALL_FIRST_RUN=1 exec "$ELANOUS_INSTALL_SETUP_EXEC" "$PREFIX/bin/elanous"
  fi
  ELANOUS_INSTALL_FIRST_RUN=1 exec "$PREFIX/bin/elanous"
fi
