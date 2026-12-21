// Exercise the real wrapper refresh and gate forwarding with a synthetic host and arbiter.
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { hostPath, hostPathAbsolute } from '../../../worker/host-layout.js';
import { dirname, join } from 'node:path';
import { refreshHandWrappers } from '../../../kit/remote-hand/wrapper-refresh.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-48406-REALTIME-PROOF',
  title: 'Remote hand wrappers coalesce host lease queries',
  async run(ctx) {
    const home = join(ctx.universeRoot, `lease-${ctx.engine}-${ctx.seed}`);
    const seats = join(home, 'seats');
    const bin = join(home, '.local/share/elanous/bin');
    const asks = join(home, 'asks');
    mkdirSync(bin, { recursive: true });
    writeFileSync(asks, '');
    writeFileSync(join(bin, 'eln'), `#!/bin/sh
[ "$*" = 'hq lease status --json' ] || exit 1
echo ask >> "$HOME/asks"
sleep 0.5
echo '{"ok":true,"expired":false,"record":{"holder":"leader"}}'
`, { mode: 0o755 });
    const old = readFileSync(join(import.meta.dir, '../../../kit/remote-hand/fixtures/wrapper-1203.fixture'), 'utf8');
    const files = Array.from({ length: 6 }, (_, i) => {
      const file = join(seats, `HAND-${i}`, '.hq-bin/eln');
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, old.replace('HAND-OLD', `HAND-${i}`), { mode: 0o755 });
      return file;
    });
    const refreshed = refreshHandWrappers(seats);
    if (refreshed.length !== 6 || refreshed.some(row => !row.changed)) {
      return { ok: false, reason: 'Stale wrappers not refreshed', diff: JSON.stringify(refreshed) };
    }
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
printf 'x-eln-exit: 0\n' > "$headers"
printf 200
`, { mode: 0o755 });
    {
      const env = { HOME: home, PATH: bin + ':' + process.env.PATH, ELANOUS_HQ_GATE_URL: 'https://fake-gate.invalid' };
      const invoke = async (file: string) => {
        const p = Bun.spawn([file, 'msg', 'list'], { env, stdout: 'pipe', stderr: 'pipe' });
        const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
        return { out, err, code };
      };
      const replies = await Promise.all(files.map(invoke));
      const again = await invoke(files[0]!);
      const count = readFileSync(asks, 'utf8').trim().split('\n').filter(Boolean).length;
      ctx.recorder.event('lease-storm', { refreshed: refreshed.length, replies, again, asks: count });
      if (count !== 1 || replies.some((r, i) => r.code !== 0 || r.out !== `HAND-${i}`) || again.code !== 0 || again.out !== 'HAND-0') {
        return { ok: false, reason: 'Gate forwarding or single-flight host cache failed', diff: JSON.stringify({ count, replies, again }) };
      }
      // Use real wall time and filesystem mtimes: no injected clock or mtime
      // rewrites. Requests span the actual 60-second expiry boundary.
      const cache = hostPathAbsolute(hostPath('hq', { id: 'holder' }), home);
      const base = Math.floor(statSync(cache).mtimeMs / 1000);
      const windows: Array<{ elapsed: number; asks: number }> = [];
      for (const elapsed of [0, 10, 20, 30, 40, 50, 61]) {
        const delay = (base + elapsed) * 1000 - Date.now();
        if (delay > 0) await Bun.sleep(delay);
        const batch = await Promise.all(files.map(invoke));
        const asksNow = readFileSync(asks, 'utf8').trim().split('\n').filter(Boolean).length;
        windows.push({ elapsed: Date.now() / 1000 - base, asks: asksNow });
        const expected = elapsed === 61 ? 2 : 1;
        if (asksNow !== expected || batch.some((r, i) => r.code !== 0 || r.out !== `HAND-${i}`)) {
          return { ok: false, reason: 'Sustained wrapper requests exceeded the lease ask budget or failed to forward', diff: JSON.stringify({ windows, batch }) };
        }
      }
      ctx.recorder.event('lease-sustained', { windows });
      return { ok: true };
    }
  },
}];
