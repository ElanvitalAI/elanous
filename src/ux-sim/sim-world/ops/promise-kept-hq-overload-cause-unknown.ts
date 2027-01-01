// PROMISE-KEPT-HQ-OVERLOAD-CAUSE-UNKNOWN — Unknown-cause HQ overload opens measured-cpu order with latest CPU top 3 on second tick
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loadMandate } from '../../../kit/op-mandate/index.js';
import { buildLiveTick, readTicks, runCeoTick } from '../../../kit/op-mandate/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function seedHealthyInputs(root: string, mandate: ReturnType<typeof loadMandate>) {
  const seed = (relative: string, contents = '{}') => {
    const p = join(root, relative);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, contents);
  };
  for (const file of mandate.inputs.guardian_diagnosis?.files ?? []) seed(file);
  for (const file of Object.values(mandate.inputs.elan_reports?.elans ?? {})) seed(join('loop-agents', file));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PROMISE-KEPT-HQ-OVERLOAD-CAUSE-UNKNOWN',
    title: 'Unknown-cause HQ overload opens measured-cpu order with latest CPU top 3 on second tick',
    async run(ctx) {
      for (const unobserved of [0, 1]) {
        const root = join(ctx.universeRoot, `hq-${unobserved}`);
        const mandate = loadMandate();
        seedHealthyInputs(root, mandate);
        const snapshots = [
          ' 10 1 120 alpha worker\n 11 1 310 beta worker\n 12 1 220 gamma worker\n 13 1 20 delta worker\n 14 1 90 alpha worker\n',
          ` 10 1 400 delta worker\n 11 1 100 beta worker\n 12 1 250 gamma worker\n 13 1 30 alpha worker\n${unobserved ? ' 15 1 ? epsilon worker\n' : ''}`,
          ' 10 1 420 delta worker\n 11 1 110 beta worker\n 12 1 260 gamma worker\n 13 1 30 alpha worker\n',
        ];
        const expected = [
          'busiest beta worker 3.1, gamma worker 2.2, alpha worker 2.1',
          'busiest delta worker 4.0, gamma worker 2.5, beta worker 1.0',
        ];
        const posts: string[][] = [];
        const door = (argv: readonly string[]) => {
          posts.push([...argv]);
          ctx.recorder.seam('op-mandate.door', { argv }, { rc: 0, out: 'ok' });
          return { rc: 0, out: 'ok' };
        };
        const baseMs = Date.parse('2026-12-25T00:00:00Z');

        for (let n = 0; n < snapshots.length; n++) {
          const nowMs = baseMs + n * 900_000;
          posts.length = 0;
          const t = await buildLiveTick({
            root,
            hqRoot: root,
            nowMs,
            clock: () => nowMs,
            spawn: (argv) => {
              if (argv[0] === 'fed' && argv[1] === 'kpi') {
                return { status: 0, stdout: JSON.stringify({ landedPerHour: 50, aux: { greens: 50 } }), stderr: '' };
              }
              if (argv[0] === 'side' && argv[1] === 'ls') {
                return { status: 0, stdout: JSON.stringify({ panes: [] }), stderr: '' };
              }
              if (argv[0] === 'phase' && argv[1] === 'show') {
                return { status: 0, stdout: JSON.stringify({ active: null }), stderr: '' };
              }
              if (argv[0] === 'release' && argv[1] === 'checklist') {
                return { status: 0, stdout: JSON.stringify({ items: [] }), stderr: '' };
              }
              if (argv[0] === 'msg' && argv[1] === 'list') {
                return { status: 0, stdout: '[]', stderr: '' };
              }
              return { status: 0, stdout: 'null', stderr: '' };
            },
            ps: () => snapshots[n]!,
            start: () => ({ pid: 1, exited: Promise.resolve(0), unref: () => {}, tail: () => '' }),
            loadPerCpu: () => 3,
            git: () => null,
            cwds: () => [],
            mandate,
          });
          const row = await runCeoTick({
            root,
            nowMs,
            version: '0.4.28',
            door,
            detach: t.detach,
            ports: t.ports,
            mandate: t.mandate,
            noReader: t.noReader,
            decide: t.decide,
            flow: t.flow,
          });
          const overload = [row.heal, ...(row.also ?? [])].find(h => h?.symptom === 'hq-overload');
          const cells = posts.filter(p => p[0] === 'release' && p[2] === 'add').map(p => p[3]);
          const bodies = posts.map(p => p[p.indexOf('--body') + 1] ?? '').join('\n');

          if (n === 0) {
            ctx.recorder.step('e1-first-sight-hold');
            if (overload?.search !== 'cause-search:hq-overload' || overload.held !== 'first-sight' || !overload.argv.join(' ').includes(expected[0]!) || cells.length > 0 || overload.orders?.length) {
              return simWorldFailure(`E1: expected first-sight hold without orders and with ${expected[0]}, got ${JSON.stringify({ overload, cells })}`, 'E1 first-sight mismatch');
            }
            ctx.recorder.event('e1.verified', { search: overload.search, held: overload.held });
          } else if (n === 1) {
            ctx.recorder.step('c1-u1-second-tick-measured-cpu-order');
            const orders = overload?.orders ?? [];
            if (overload?.search !== 'cause-search:hq-overload' || overload.held || !cells.includes('HQ-OVERLOAD-CAUSE-UNKNOWN') || !bodies.includes(expected[1]!) || bodies.includes(expected[0]!)) {
              return simWorldFailure(`U1: expected HQ-OVERLOAD-CAUSE-UNKNOWN with ${expected[1]} (not ${expected[0]}), got ${JSON.stringify({ overload, cells, bodies })}`, 'U1 cell mismatch');
            }
            if (!orders.length || orders.some(o => o.cause === 'unobserved') || !orders.some(o => o.cause === 'measured-cpu') || orders.some(o => o.held || o.failed)
              || !orders.some(o => o.argv.join(' ').includes(expected[1]!) && !o.argv.join(' ').includes(expected[0]!))) {
              return simWorldFailure(`C1: expected measured-cpu order with ${expected[1]} and zero unobserved causes, got ${JSON.stringify(orders)}`, 'C1 order mismatch');
            }
            const measured = orders.find(o => o.cause === 'measured-cpu' && !o.held && !o.failed);
            const orderBody = measured?.argv[measured.argv.indexOf('--body') + 1];
            if (!orderBody || !bodies.includes(orderBody) || !new RegExp(`(?:^|[·\\s])unobserved\\s*[:=]\\s*${unobserved}(?=$|[·\\s])`, 'u').test(orderBody)) {
              return simWorldFailure(`${unobserved ? 'E1' : 'C1'}: expected sent measured-cpu order body to display unobserved: ${unobserved}, observed order body ${JSON.stringify(orderBody)} and sent bodies ${JSON.stringify(bodies)}`, 'unobserved count mismatch');
            }
            if (unobserved === 0 && !orderBody.includes('unobserved: 0')) {
              return simWorldFailure(`C1: expected the second-look order to explicitly display unobserved: 0, observed order body ${JSON.stringify(orderBody)}`, 'literal unobserved zero mismatch');
            }
            const persisted = readTicks(root, mandate).at(-1);
            const persistedOverload = [persisted?.heal, ...(persisted?.also ?? [])].find(h => h?.symptom === 'hq-overload');
            const persistedOrders = persistedOverload?.orders ?? [];
            if (!persistedOrders.some(o => o.cause === 'measured-cpu') || persistedOrders.some(o => o.cause === 'unobserved')) {
              return simWorldFailure(`C1: persisted tick row missing measured-cpu or has unobserved: ${JSON.stringify(persistedOrders)}`, 'C1 persisted mismatch');
            }
            ctx.recorder.event('c1.u1.verified', { causes: orders.map(o => o.cause), cells });
          } else {
            ctx.recorder.step('guard-cause-search-open');
            if (overload?.search !== 'cause-search:hq-overload' || overload.held !== 'cause-search-open' || overload.orders?.length || cells.length > 0) {
              return simWorldFailure(`Guard: expected cause-search-open hold without orders on tick 2, got ${JSON.stringify({ overload, cells })}`, 'Guard mismatch');
            }
            ctx.recorder.event('guard.verified', { held: overload.held });
          }
        }
      }
      return { ok: true };
    },
  },
];
