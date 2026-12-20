// Exercise the real wrapper refresh and gate forwarding with a synthetic host and arbiter.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { refreshHandWrappers } from '../../../kit/remote-hand/wrapper-refresh.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HAND-TUI-LEASE-STATUS-SPAWN-STORM',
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
      return { ok: true };
    }
  },
}];
