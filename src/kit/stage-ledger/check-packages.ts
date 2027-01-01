// CHECK-FOLDER-GETS-TODAYS-PACKAGES (12-31): every check folder of a server links the packages of `~/source/elanous-agent`, and nobody renewed them. The product took a new
// package on 12-30; until the next noon 21 of the servers and Macs had the packages of an older lock file, and their checks failed over a part they did not have.
// The hourly install has the new lock file in its own checkout, so it renews this folder too: the frozen lock file only, prepared beside, exchanged only while nobody works
// with it. The old packages go as soon as a terminal has started from the new ones in their place.
import { debug } from '../../debug/log.js';

/** $1 = the checkout of the install, $2 = the shared folder. One word per folder. Only a machine that has a folder of checks is touched. */
export const CHECK_PACKAGES_SCRIPT = `set -u
# Every install step starts in the home folder of its server. «$HOME» is not asked: a pretended server in a test would reach the real one.
[ -d mb-check ] || { echo 'no checks here'; exit 0; }
src=$(cd "$1" && pwd -P) && shared=$(cd "$2" 2>/dev/null && pwd -P) || { echo 'no shared folder'; exit 0; }
folders() {
  if [ -d /proc/1 ]; then for p in /proc/[0-9]*; do readlink "$p/cwd" 2>/dev/null; done
  else lsof -a -u "$(id -un)" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p'; fi | sort -u
}
# A process works with the packages when it stands in the shared folder, or below a folder that links to them.
busy() {
  folders | while IFS= read -r at; do
    case "$at" in "$shared"|"$shared"/*) echo "$at"; break;; esac
    while [ -n "$at" ] && [ "$at" != / ]; do
      [ -L "$at/$1" ] && [ "$(cd "$at/$1" 2>/dev/null && pwd -P)" = "$shared/$1" ] && { echo "$at"; break 2; }
      at=\${at%/*}
    done
  done
}
# 12-31 13:10: packages prepared without the product's own last step had a terminal helper nobody could start, and two Macs lost all work for an hour. So one real
# terminal is started from a folder before its packages are trusted. The pages have none.
terminal() {
  [ -d "$1/node_modules/node-pty" ] || return 0
  js=$(command -v node || command -v bun)
  (cd "$1" && perl -e 'alarm 30; exec @ARGV' "$js" -e 'require("node-pty").spawn("/bin/sh",["-c","exit 0"]).onExit(e=>process.exit(e.signal?1:e.exitCode))')
}
for sub in '' apps/pwa/; do
  mods="\${sub}node_modules"; live="$shared/$mods"; name=\${sub:-root}
  [ -d "$live" ] && [ ! -L "$live" ] || { echo "$name: none"; continue; }
  lock=$(cksum < "$src/\${sub}bun.lock" | tr ' ' -) || { echo "$name: no lock file"; continue; }
  if [ "$(cat "$live/.elanous-lock" 2>/dev/null)" = "$lock" ]; then
    echo "$name: today's"; continue
  fi
  [ "$(df -Pk "$shared" | awk 'NR==2{print $4}')" -ge "$(($3 * 1048576))" ] || { echo "$name: behind, not enough disk"; continue; }
  new="$shared/.packages-new/$sub"; rm -rf "$shared/.packages-new"; mkdir -p "$new"
  # The files a frozen install reads, from the commit that was just installed.
  git -C "$src" archive HEAD "\${sub}package.json" "\${sub}bun.lock" $(git -C "$src" ls-tree --name-only HEAD "\${sub}vendor" "\${sub}scripts/npm-postinstall.cjs" "\${sub}src/components/vault/plugins") | tar -C "$shared/.packages-new" -xf - || { echo "$name: behind, the lock file could not be read"; continue; }
  (cd "$new" && nice bun install --frozen-lockfile >"$shared/.packages-new/log" 2>&1) || { echo "$name: behind, the install failed: $(tail -1 "$shared/.packages-new/log" | cut -c1-160)"; continue; }
  terminal "$new" >"$shared/.packages-new/log" 2>&1 || { echo "$name: behind, no terminal starts with the new packages"; continue; }
  printf %s "$lock" > "$new/node_modules/.elanous-lock"
  user=$(busy "$mods" | head -1)
  if [ -n "$user" ]; then echo "$name: behind, a check works with it: $user"; continue; fi
  rm -rf "$live.before"
  # The old ones go at once when the new ones work in their place: a copy that stays looks like unsaved work and keeps a spot server from leaving.
  if mv "$live" "$live.before" && mv "$new/node_modules" "$live"; then
    if terminal "$shared/$sub" >/dev/null 2>&1; then rm -rf "$live.before"; echo "$name: renewed"; else rm -rf "$live"; mv "$live.before" "$live"; echo "$name: behind, no terminal starts in place, the old ones are back"; fi
  else [ -d "$live" ] || mv "$live.before" "$live"; echo "$name: behind, could not be exchanged"; fi
done
rm -rf "$shared/.packages-new"`;

/** What the server said · never throws: an install that worked stays one that worked. */
export async function renewCheckPackages(run: (argv: readonly [string, ...string[]], timeout?: number) => Promise<string>, checkout: string, shared: string, minFreeGb: number, host: string): Promise<string> {
  let said: string;
  try { said = (await run(['sh', '-c', CHECK_PACKAGES_SCRIPT, 'check-packages', checkout, shared, String(Math.ceil(minFreeGb))], 240_000)).trim().split('\n').join(' · '); } // not-policy: one frozen install took 45 s; the limit only ends a hung one
  catch (error) { said = `behind: ${String(error).slice(0, 200)}`; }
  debug.log('rail.install', 'check-packages', { host, said }, { level: said.includes('behind') ? 'warn' : 'info' });
  return said;
}
