// GOAL-POST-LAND-CORE-48406-PROOF — POST-LAND-CORE-48406 (0.4.21) · the review of #48406 (HAND-TUI-LEASE-STATUS-SPAWN-STORM).
// S: #48406's scene fired six wrappers at once plus one immediate re-call — that shows single-flight inside one burst, not that the
//    host's `eln hq lease status` cold start runs at most once a minute under a steady stream of calls.
// Q: through the real refreshed wrapper, does a sustained, repeated stream of concurrent calls that crosses the holder-cache
//    boundary (the wrapper's own TTL) ask the host lease exactly once per TTL window — none just before the boundary, one (not six)
//    just after — and still answer every call through the gate?
// REAL path: refreshHandWrappers → the remote-hand wrapper (fresh_cache · ask_arbiter OS lock · gate forwarding). Fakes: the host
//   `eln` (counts lease asks) and `curl` (the gate) · the clock: before each wave the holder cache's mtime is set to «the last
//   ask + elapsed simulated seconds» (the wrapper reads cache age from mtime), so minutes pass without waiting.
// Literal expectations · no ssh · no LLM · no shadow mode.
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { refreshHandWrappers } from '../../../kit/remote-hand/wrapper-refresh.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const CALLERS = 6;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-48406-PROOF',
  title: '지속·반복 동시 호출이 holder 캐시 경계(1분)를 넘어도 호스트 lease 조회는 창마다 정확히 1회 — 경계 직전 0회 · 직후 1회(6회 아님) · 모든 호출은 gate 로 응답',
  async run(ctx) {
    const home = join(ctx.universeRoot, `sustained-${ctx.engine}-${ctx.seed}`);
    const seats = join(home, 'seats');
    const bin = join(home, '.local/share/elanous/bin');
    const asks = join(home, 'asks');
    mkdirSync(bin, { recursive: true });
    writeFileSync(asks, '');
    writeFileSync(join(bin, 'eln'), `#!/bin/sh
[ "$*" = 'hq lease status --json' ] || exit 1
echo ask >> "$HOME/asks"
sleep 0.3
echo '{"ok":true,"expired":false,"record":{"holder":"leader"}}'
`, { mode: 0o755 });
    const old = readFileSync(join(import.meta.dir, '../../../kit/remote-hand/fixtures/wrapper-1203.fixture'), 'utf8');
    const files = Array.from({ length: CALLERS }, (_, i) => {
      const file = join(seats, `HAND-${i}`, '.hq-bin/eln');
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, old.replace('HAND-OLD', `HAND-${i}`), { mode: 0o755 });
      return file;
    });
    const refreshed = refreshHandWrappers(seats);
    if (refreshed.length !== CALLERS || refreshed.some(row => !row.changed)) return simWorldFailure(JSON.stringify(refreshed), 'stale wrappers refresh');
    // the window under test is the wrapper's own holder TTL (policy-derived when the door wrote it), read back from the wrapper
    const text = readFileSync(files[0]!, 'utf8');
    const ttl = Number(/^TTL=\$\{ELANOUS_HQ_HOLDER_TTL:-(\d+)\}$/m.exec(text)?.[1]);
    const cacheRel = /^CACHE="\$HOME\/([^"]+)"$/m.exec(text)?.[1];
    if (!Number.isInteger(ttl) || ttl < 3 || !cacheRel) return simWorldFailure(JSON.stringify({ ttl, cacheRel }), 'the wrapper names its holder TTL and cache');
    const cache = join(home, cacheRel);
    writeFileSync(join(bin, 'curl'), `#!/bin/sh
while [ $# -gt 0 ]; do
  case "$1" in
    -o) out=$2; shift ;;
    -D) headers=$2; shift ;;
    --data-urlencode) case "$2" in seat=*) seat=\${2#seat=} ;; esac; shift ;;
  esac
  shift
done
printf '%s' "$seat" > "$out"
printf 'x-eln-exit: 0\\n' > "$headers"
printf 200
`, { mode: 0o755 });
    const env = { HOME: home, PATH: bin + ':' + process.env.PATH, ELANOUS_HQ_GATE_URL: 'https://fake-gate.invalid', NODE_ENV: 'test' as const };
    const invoke = async (file: string) => {
      const p = Bun.spawn([file, 'msg', 'list'], { env, stdout: 'pipe', stderr: 'pipe' });
      const [out, , code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
      return { out, code };
    };
    const count = () => readFileSync(asks, 'utf8').split('\n').filter(Boolean).length;
    // simulated seconds of each wave: a steady stream through three TTL windows · «just before» = TTL−2 (one real second may tick
    // between setting the mtime and the wrapper's `date +%s`) · «just after» = TTL (age ≥ TTL is stale)
    const waves = [0, 1, Math.floor(ttl / 3), Math.floor(ttl / 2), ttl - 2, ttl, ttl + 1, ttl + Math.floor(ttl / 2), 2 * ttl - 2, 2 * ttl, 2 * ttl + 1];
    let lastAsk = 0;
    const rows: Array<{ t: number; asked: number; window: number }> = [];
    for (const t of waves) {
      if (count() > 0) {
        const mtime = Math.floor(Date.now() / 1000) - (t - lastAsk);
        utimesSync(cache, mtime, mtime);
      }
      const before = count();
      // one wave = every seat at once, then one more call right after (the burst #48406 proved) — repeated across the boundary
      const replies = await Promise.all(files.map(invoke));
      const again = await invoke(files[t % CALLERS]!);
      const asked = count() - before;
      if (asked > 0) lastAsk = t;
      rows.push({ t, asked, window: Math.floor(t / ttl) });
      if (replies.some((r, i) => r.code !== 0 || r.out !== `HAND-${i}`) || again.code !== 0 || again.out !== `HAND-${t % CALLERS}`)
        return simWorldFailure(JSON.stringify({ t, replies, again }), 'every call in the stream answers through the gate');
    }
    const perWindow = [0, 1, 2].map(w => rows.filter(r => r.window === w).reduce((n, r) => n + r.asked, 0));
    const beforeEdge = rows.filter(r => r.t === ttl - 2 || r.t === 2 * ttl - 2).map(r => r.asked);
    const atEdge = rows.filter(r => r.t === ttl || r.t === 2 * ttl).map(r => r.asked);
    ctx.recorder.event('lease-sustained', { ttl, calls: waves.length * (CALLERS + 1), asks: count(), perWindow, rows });
    if (JSON.stringify(perWindow) !== '[1,1,1]' || beforeEdge.some(n => n !== 0) || atEdge.some(n => n !== 1))
      return simWorldFailure(JSON.stringify({ ttl, perWindow, beforeEdge, atEdge, rows }), 'one host lease ask per TTL window: none just before the boundary, exactly one just after');
    return { ok: true };
  },
}];
