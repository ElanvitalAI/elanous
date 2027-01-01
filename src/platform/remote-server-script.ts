// ADD-A-SERVER-OVER-SSH — everything the app ever says to a server: this one fixed POSIX script, read by `sh -s -- <verb> [word]` from its
// standard input. No word of it is built from a name, so nothing a person or a server says becomes shell text. No sudo, no key, no firewall,
// no address: the service it starts is the product's own user service, which listens on 127.0.0.1.
// Answers are lines «ELN-PLACE <key> <value>»; whatever a login file prints around them is ignored.

import policy from '../../graphs/policies/desktop-remote-server.yaml';

export const PLACE_LINE = 'ELN-PLACE ';

/** The header with the key of the door; the door takes it off before Elanous sees the request. */
export const DOOR_HEADER = 'x-elanous-door';

/**
 * The door at the server's end of the way. Elanous there trusts what comes from its own computer, and through a forwarded port every program of the
 * person's computer would come from there. So ssh leads to this door instead, a socket in a folder only this person can open, and nothing passes
 * without the key that only the app has. It lives and ends with that one ssh. It holds no key, only its hash. Run by the Bun (or Node) that
 * Elanous there runs on, so it is there for older versions too. No single quote in it: it stands between two in the script below.
 */
const DOOR = String.raw`
const net = require("node:net"), fs = require("node:fs"), { createHash, timingSafeEqual } = require("node:crypto");
const [dir, hash, port] = process.argv.slice(-3), want = Buffer.from(hash, "hex");
fs.mkdirSync(dir, { mode: 0o700 });
const end = () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} process.exit(0); };
for (const signal of ["SIGHUP", "SIGINT", "SIGTERM"]) process.on(signal, end);
process.stdin.on("end", end).on("close", end).on("error", end).resume();
net.createServer((here) => {
  let held = Buffer.alloc(0), body = 0, open = false, shut = false;
  const there = net.connect(Number(port), "127.0.0.1");
  there.on("error", () => here.destroy()).on("drain", () => here.resume()).pipe(here);
  here.on("error", () => there.destroy()).on("close", () => there.destroy());
  const no = (status) => { shut = true; there.unpipe(here); there.destroy(); here.end("HTTP/1.1 " + status + "\r\ncache-control: no-store\r\ncontent-length: 0\r\nconnection: close\r\n\r\n"); };
  const pass = (part) => { if (!there.write(part)) here.pause(); };
  here.on("data", (part) => {
    if (shut) return;
    held = held.length ? Buffer.concat([held, part]) : part;
    while (held.length) {
      if (open) { pass(held); held = Buffer.alloc(0); return; }
      if (body) { const n = Math.min(body, held.length); pass(held.subarray(0, n)); held = held.subarray(n); body -= n; continue; }
      const at = held.indexOf("\r\n\r\n");
      if (at < 0 || at > 131072) { if (held.length > 131072) no("431 Request Header Fields Too Large"); return; }
      const [first, ...lines] = held.toString("latin1", 0, at).split("\r\n"), kept = [first];
      held = held.subarray(at + 4);
      let key = null, length = null;
      for (const line of lines) {
        const colon = line.indexOf(":"), name = line.slice(0, colon).toLowerCase(), value = line.slice(colon + 1).trim();
        if (colon < 1 || /[^!-~]/.test(name)) return no("400 Bad Request");
        if (name === "${DOOR_HEADER}") { if (key !== null) return no("400 Bad Request"); key = value; continue; }
        if (name === "content-length") { if (length !== null || !/^[0-9]{1,15}$/.test(value)) return no("400 Bad Request"); length = Number(value); }
        // A socket, or a body without a length: from here on this connection is one stream of the one who has shown the key.
        if (name === "upgrade" || name === "transfer-encoding") open = true;
        kept.push(line);
      }
      if (key === null || !timingSafeEqual(createHash("sha256").update(key).digest(), want)) return no("401 Unauthorized");
      body = length || 0;
      pass(Buffer.from(kept.join("\r\n") + "\r\n\r\n", "latin1"));
    }
  });
}).on("error", () => { process.exitCode = 1; end(); }).listen(dir + "/s", () => { process.stdout.write("${PLACE_LINE}door\n"); });
`;

/** Where the app puts its own package at the server: one folder for each computer that sends, readable for that person only. */
export const incoming = (id: string): string => `"$HOME/${policy.package.folder}.${id}"`;
/** The one command besides the script: what comes in is the package itself. */
export const takePackage = (id: string): string => `sh -c 'umask 077; cat >${incoming(id)}/elanous.tgz'`;

export const serverScript = (): string => `set -u
say() { printf '${PLACE_LINE}%s\\n' "$*"; }
PATH="$PATH:/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin"; export PATH
if [ -z "\${XDG_RUNTIME_DIR:-}" ] && [ -d "/run/user/$(id -u)" ]; then XDG_RUNTIME_DIR="/run/user/$(id -u)"; export XDG_RUNTIME_DIR; fi
OS=$(uname -s)
find_eln() {
  for p in "\${XDG_DATA_HOME:-$HOME/.local/share}/elanous/bin/elanous" "$HOME/.local/share/elanous/bin/elanous" "$HOME/.local/bin/elanous" /opt/homebrew/bin/elanous /usr/local/bin/elanous; do
    if [ -x "$p" ]; then printf '%s' "$p"; return 0; fi
  done
  "\${SHELL:-/bin/sh}" -lc 'command -v elanous' </dev/null 2>/dev/null | grep '^/' | tail -n 1
}
# What Elanous there runs on: the Bun beside it, the one its start file names, or one of the person's own.
find_run() {
  E=$(find_eln); [ -n "$E" ] || return 1
  for p in "$(dirname "$E")/bun" "$(sed -n "s/^exec '\\([^']*bun\\)'.*/\\1/p" "$E" 2>/dev/null | head -n 1)" "$HOME/.bun/bin/bun" "$(command -v bun 2>/dev/null)" "$(command -v node 2>/dev/null)"; do
    if [ -n "$p" ] && [ -x "$p" ]; then printf '%s' "$p"; return 0; fi
  done
  return 1
}
# The port of this person's own running service: the process must be theirs, so another person's service on the same server is never taken for it.
own_pid() {
  f="$HOME/.elanous/nexus/runtime.json"; [ -r "$f" ] || return 1
  pid=$(tr -d ' \\n' <"$f" | sed -n 's/.*"pid":\\([0-9][0-9]*\\).*/\\1/p')
  [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null && [ "$(ps -o uid= -p "$pid" | tr -d ' ')" = "$(id -u)" ] || return 1
  printf '%s' "$pid"
}
own_port() {
  own_pid >/dev/null || return 1
  port=$(tr -d ' \\n' <"$HOME/.elanous/nexus/runtime.json" | sed -n 's/.*"httpPort":\\([0-9][0-9]*\\).*/\\1/p'); [ -n "$port" ] || return 1
  curl -fsS --max-time "\${1:-4}" -o /dev/null "http://127.0.0.1:$port/v1/health" 2>/dev/null || return 1
  printf '%s' "$port"
}
own_version() { tr -d ' \\n' <"$HOME/.elanous/nexus/runtime.json" | sed -n 's/.*"nexusVersion":"\\([^"]*\\)".*/\\1/p'; }
linger() {
  [ "$OS" = Linux ] || return 0
  command -v loginctl >/dev/null 2>&1 || { say linger none; return 0; }
  case "$(loginctl show-user "$(id -un)" -p Linger 2>/dev/null)" in Linger=yes) say linger yes ;; *) say "linger no $(id -un)" ;; esac
}
wait_up() {
  until=$(($(date +%s)+$1))
  while :; do P=$(own_port 20) && { say port "$P"; return 0; }; [ "$(date +%s)" -lt "$until" ] || return 1; sleep 1; done
}
# It runs, and work may run in it, however slowly it answers. (A number left in the file may belong to another program by now.)
own_runs() { pid=$(own_pid) && case "$(ps -ww -o command= -p "$pid" 2>/dev/null)" in *nexus*) return 0 ;; esac; return 1; }
start_up() {
  E=$(find_eln); [ -n "$E" ] || { say fail missing; return 1; }
  if P=$(own_port); then say port "$P"; return 0; fi
  command -v curl >/dev/null 2>&1 || { say fail tool curl; return 1; }
  # Registering it anew ends what runs in it, so that is never done to one that is alive: it is given time to answer.
  if own_runs; then wait_up 150 && return 0; say fail start; return 1; fi
  if [ "$OS" = Darwin ] && launchctl print "gui/$(id -u)/com.elanous.nexus" >/dev/null 2>&1; then
    launchctl kickstart "gui/$(id -u)/com.elanous.nexus" >/dev/null 2>&1 && wait_up 45 && return 0
    if own_runs; then wait_up 100 && return 0; say fail start; return 1; fi
  # Elanous ran here before as a service (never by itself, which leaves that log) and is not loaded now: someone may be installing it this minute.
  elif [ "$OS" = Darwin ] && [ -d "$HOME/.elanous/nexus" ] && [ ! -f "$HOME/.elanous/nexus/logs/place-start.log" ]; then wait_up 60 && return 0
  fi
  case "$OS" in
    Darwin) "$E" nexus install --launchd </dev/null 2>&1 | tail -n 3; launchctl print "gui/$(id -u)/com.elanous.nexus" >/dev/null 2>&1; ok=$? ;;
    *) ok=1; if command -v systemctl >/dev/null 2>&1; then "$E" nexus install --systemd-user </dev/null 2>&1 | tail -n 3; case "$(systemctl --user is-active elanous-nexus.service 2>/dev/null)" in active|activating|reloading) ok=0 ;; esac; fi ;;
  esac
  # No service manager for this person (a container, a session without one): the program runs by itself until the server restarts.
  if [ "$ok" -ne 0 ] && ! wait_up 5 >/dev/null; then
    mkdir -p "$HOME/.elanous/nexus/logs"
    if command -v setsid >/dev/null 2>&1; then S=setsid; else S=; fi
    nohup $S "$E" nexus run --foreground </dev/null >>"$HOME/.elanous/nexus/logs/place-start.log" 2>&1 &
    say kept no
  fi
  wait_up 150 || { say fail start; return 1; }
}
# The package the app sent: $1 = the computer that sent it, $2 = its sha256 as the app read it, $3 = the app's version. Nothing of it runs before both are
# right, and the server gets that version or none. Bun and the parts come from the internet: which of the two did not is said.
install_up() {
  D=${incoming('$1')}; P="$D/elanous.tgz"
  trap 'rm -rf "$D"' EXIT; trap 'exit 1' HUP INT TERM PIPE
  if command -v sha256sum >/dev/null 2>&1; then HAVE=$(sha256sum <"$P"); else HAVE=$(shasum -a 256 <"$P"); fi
  [ -n "$2" ] && [ "$2" = "\${HAVE%% *}" ] || { say fail sent; return 1; }
  [ "$(tar -xOzf "$P" package/package.json 2>/dev/null | sed -n 's/^ *"version": *"\\([^"]*\\)".*/\\1/p' | head -n 1)" = "$3" ] || { say fail release; return 1; }
  tar -xOzf "$P" package/scripts/install.sh >"$D/install.sh" 2>/dev/null && [ -s "$D/install.sh" ] || { say fail release; return 1; }
  say installing "$3"
  { bash "$D/install.sh" --source "$P" --yes --no-setup </dev/null 2>&1; echo $? >"$D/rc"; } | tee "$D/log"
  if [ "$(cat "$D/rc")" != 0 ] || [ -z "$(find_eln)" ]; then
    if grep -qE 'its Bun could not be downloaded|필요한 Bun 을 받지 못|bun bootstrap failed|Bun bootstrap did not' "$D/log"; then say fail bun
    elif grep -qE 'Downloading the parts|부품을 내려받는 중' "$D/log" && grep -qiE 'error: .*(download|resolve|manifest|tarball|registry|connect|fetch|timeout)|ConnectionRefused|ENOTFOUND|FailedToOpenSocket' "$D/log"; then say fail parts
    else say fail install; fi
    return 1
  fi
  say installed "$3"
}
case "\${1:-}" in
  hello) say done ;;
  probe)
    say os "$OS"; say clock "$(date +%s)"
    E=$(find_eln)
    if [ -z "$E" ]; then say missing
    elif P=$(own_port); then
      say port "$P"; say version "$(own_version)"
    else say version "$("$E" --version </dev/null 2>/dev/null | awk 'NR == 1 { print $1 }')"
    fi
    linger; say done ;;
  room)
    # $2 = the computer that sends and this sending, $3 = its version, $4 = MB that must be free. What an interrupted sending left is thrown away.
    for t in curl bash tar; do command -v "$t" >/dev/null 2>&1 || { say "fail tool $t"; exit 0; }; done
    E=$(find_eln); D=${incoming('$2')}; rm -rf ${incoming('${2%-*}')}-*
    if [ -n "$E" ] && [ "$("$E" --version </dev/null 2>/dev/null | awk 'NR == 1 { print $1 }')" = "$3" ]; then say have; say done; exit 0; fi
    FREE=$(df -Pk "$HOME" 2>/dev/null | awk 'NR == 2 { print int($4 / 1024) }')
    [ "\${FREE:-$4}" -ge "$4" ] && mkdir -m 700 "$D" || { say "fail disk \${FREE:-0}"; exit 0; }
    say done ;;
  leave) rm -rf ${incoming('$2')}; say done ;;
  install) install_up "$2" "$3" "$4" && say done ;;
  work)
    # What ends when Elanous there starts again: its open terminals, and every other program it started. Not measured = no word, which counts as work.
    if R=$(own_pid); then
      say work $(ps -axo pid=,ppid=,tty= 2>/dev/null | awk -v root="$R" '{ p[NR] = $1; q[NR] = $2; t[NR] = $3; if ($1 == root) seen = 1 }
        END { if (!seen) exit; f[root] = 1; do { more = 0; for (i = 1; i <= NR; i++) if ((q[i] in f) && !(p[i] in f)) { f[p[i]] = 1; more = 1; if (t[i] ~ /^([?]+|-)?$/) n++; else tty[t[i]] = 1 } } while (more); for (x in tty) c++; print c + 0, n + 0 }')
    else say work 0 0; fi
    say done ;;
  door)
    R=$(find_run) || { say fail tool bun; exit 0; }
    cd / && exec "$R" -e '${DOOR}' "$2" "$3" "$4" ;;
  start) start_up && linger && say done ;;
  restart)
    if R=$(own_pid); then
      case "$OS" in
        Darwin) launchctl kickstart -k "gui/$(id -u)/com.elanous.nexus" >/dev/null 2>&1 ;;
        *) systemctl --user restart elanous-nexus.service >/dev/null 2>&1 ;;
      esac
      # No service manager for this person: the program was started by itself, so it is ended and started the same way.
      n=0; while [ "$n" -lt 20 ] && [ "$(own_pid)" = "$R" ]; do [ "$n" -ne 2 ] || kill "$R" 2>/dev/null; n=$((n+1)); sleep 1; done
    fi
    start_up && linger && say version "$(own_version)" && say done ;;
  token)
    E=$(find_eln); [ -n "$E" ] || { say fail missing; exit 0; }
    if [ "\${3:-}" = first ]; then "$E" token revoke --label "$2" </dev/null >/dev/null 2>&1; fi
    "$E" token issue --ttl "$4" --label "$2" </dev/null 2>&1 | sed -n -e 's/^issued id=\\([0-9a-f]*\\) .* expires=\\([^ ]*\\) .*/${PLACE_LINE}id \\1 \\2/p' -e 's/^\\(elt_[A-Za-z0-9_-]*\\)$/${PLACE_LINE}token \\1/p'
    say done ;;
  ai)
    # Is an AI signed in here? It only looks: nothing is started, saved or asked, no key is read out. Not known = no word about it.
    E=$(find_eln); [ -n "$E" ] || { say fail missing; exit 0; }
    case "$("$E" ai --json </dev/null 2>/dev/null | tr -d ' \\n')" in *'"connected":true'*) say ai yes ;; *'"providers":['*) say ai none ;; esac
    say done ;;
  unlock)
    # Takes the one line with this public key out of the person's own list; every other line, its owner and its rights stay as they are.
    f="$HOME/.ssh/authorized_keys"; [ ! -L "$f" ] || f=$(readlink -f "$f")
    if [ -f "$f" ] && grep -qF -- "$2" "$f"; then
      t="$f.elanous.$$"; cp -p "$f" "$t" && { grep -vF -- "$2" "$f" >"$t"; [ $? -le 1 ]; } && mv -f "$t" "$f" || rm -f "$t"
    fi
    grep -qsF -- "$2" "$f" || say unlocked
    say done ;;
  revoke)
    E=$(find_eln); [ -n "$E" ] || { say fail missing; exit 0; }
    "$E" token revoke "$2" </dev/null >/dev/null 2>&1; "$E" token list </dev/null 2>/dev/null | grep -q "^$2" || say revoked
    say done ;;
esac
`;
