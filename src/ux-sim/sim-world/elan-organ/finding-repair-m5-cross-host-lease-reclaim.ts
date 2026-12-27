import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseOrganSpec, withVerbCalls } from '../../../kit/elan-organ/spec.js';
import { shippedVerbCatalog } from '../../../graph-runner/verb-catalog.js';
import { liveOrganDeps } from '../../../kit/elan-organ/live-wiring.js';
import { runUnionVerification } from '../../../kit/elan-organ/union-live.js';
import { readReceiptRows } from '../../../kit/receipt/index.js';
import { fileLeaseStore } from '../../../nexus/cell-writer-lease.js';
import { HostOfflineError, type SubagentEnvelope } from '../../../worker/subagent-scale-out.js';
import { createHash } from 'node:crypto';
import { checkCell } from './elan-organ-cross-host.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FINDING-REPAIR-M5-CROSS-HOST-LEASE-RECLAIM',
  title: 'Cross-host failures, fully qualified host identities, and real organ ownership',
  async run(ctx) {
    const checks: { part: string; event: string; expect: unknown; observed: unknown }[] = [];
    const root = ctx.universeRoot;
    const run = `retry-${ctx.seed}`; let pid = 0; let target: string | undefined;
    const lost: string[] = []; const attempts: string[] = [];
    const answer = (env: SubagentEnvelope, host: string) => ({ ok: true,
      output: [run, env.argv!.at(-1), createHash('sha256').update(host).digest('hex'), ++pid].join('|') });
    const result = await runUnionVerification(join(root, 'retry'), {
      localCeiling: 0,
      hosts: () => ['worker.site-a', 'worker.site-b', 'worker.site-c'].map(name => ({ name, target: 'child-harness', online: true, freeSlots: 5 })),
      runLocal: async env => answer(env, 'worker.site-c'),
      runRemote: async (env, host) => {
        target ??= env.argv!.at(-1);
        if (env.argv!.at(-1) === target) {
          attempts.push(host);
          if (lost.length < 2) { lost.push(host); throw new HostOfflineError(host); }
        }
        return answer(env, host);
      },
    }, run);
    checks.push({ part: 'C1', event: 'two offline hosts, successful retry, no PASS',
      expect: [2, 3, 1, false, 0, [], 0], observed: [new Set(lost).size, attempts.length, result.repeatedFailures, result.ok,
        result.leasesLeft, result.missing, readReceiptRows(join(root, 'retry', 'union-receipts.jsonl')).length] });

    // Execute the exact shipped child command, with only the machine identity and test process supplied by the outside world.
    const machineHashes: string[] = [];
    const source = join(root, 'hostname.c'); const library = join(root, 'hostname.so');
    writeFileSync(source, `#include <string.h>\n#include <stdlib.h>\n#include <sys/utsname.h>\nint gethostname(char *s, size_t n) { const char *v = getenv("SCENE_HOSTNAME"); strncpy(s, v, n); return 0; }\nint uname(struct utsname *u) { memset(u, 0, sizeof(*u)); strcpy(u->sysname, "Linux"); strncpy(u->nodename, getenv("SCENE_HOSTNAME"), sizeof(u->nodename)-1); return 0; }\n`);
    const cc = Bun.spawnSync(['gcc', '-shared', '-fPIC', source, '-o', library]);
    if (!cc.success) return { ok: false, diff: `expected host device to compile, observed ${cc.stderr.toString()}` };
    const preload = join(root, 'test-device.ts');
    writeFileSync(preload, `Bun.spawnSync = () => ({ success: true });\n`);
    const child = async (env: SubagentEnvelope, machine: string) => {
      const p = Bun.spawn([process.execPath, '--preload', preload, ...env.argv!.slice(1)],
        { stdout: 'pipe', stderr: 'pipe', env: { ...process.env, LD_PRELOAD: library, SCENE_HOSTNAME: machine } });
      const output = await new Response(p.stdout).text(); const err = await new Response(p.stderr).text();
      const exit = await p.exited;
      if (exit !== 0) throw Error(`child failed: ${err}`);
      machineHashes.push(output.trim().split('|')[2]!);
      return { ok: true, output };
    };
    const hostRun = await runUnionVerification(join(root, 'hosts'), {
      localCeiling: 1,
      hosts: () => [{ name: 'worker.site-b', target: 'child-harness', online: true, freeSlots: 5 }],
      runLocal: env => child(env, ' Worker.Site-A '), runRemote: env => child(env, 'worker.site-b'),
    }, `hosts-${ctx.seed}`);
    checks.push({ part: 'C2', event: 'actual child distinguishes full hostnames', expect: [true, 2, 2],
      observed: [hostRun.ok, hostRun.hosts, new Set(machineHashes).size] });

    // The actual liveOrganDeps selects `organ:${spec.id}` itself. Only the machine bodies and future clock are synthetic.
    const parsed = parseOrganSpec(readFileSync('graphs/loop-agents/_organs/land-repair/organ.yaml', 'utf8'));
    if (!parsed.spec) return { ok: false, diff: `expected live organ declaration, observed ${parsed.errors.join(', ')}` };
    const spec = withVerbCalls(parsed.spec, shippedVerbCatalog().catalog);
    const prevConfig = getElanousConfigDirOverride();
    const prevSource = getElanousConfigDirOverrideSource();
    // An explicit SimKit config-dir takes precedence over ELANOUS_STATE_DIR.
    // Bind the live door and our ledger reader to the same isolated universe.
    setElanousConfigDir(join(root, 'live'));
    try {
      const deps = await liveOrganDeps(spec, join(root, 'live'), { federation: false });
      const store = fileLeaseStore(join(root, 'live', 'nexus', 'cell-writer-leases.jsonl'));
      const need = { organ: spec.id, lease: 'slot-1', isolation: 'none', verbs: [], exclude: [] };
      const brain = { declared: null, grade: null, route: 'test', family: 'codex', channel: 'native', model: 'test', skipped: [] } as const;
      const open = (body: string, host: string) => deps.door.open(need, brain, async () => ({ elan: body, body, host, done: new Promise(() => {}) }));
      const first = await open('body-a', 'worker.site-a');
      const future = new Date(Date.now() + 365 * 24 * 60 * 60_000);
      const expired = deps.door.expired?.('slot-1', 'body-a', future);
      deps.door.release(spec.id, 'slot-1');
      const closed = store.read().filter(row => row.assignment?.worker === 'body-a' && row.endedAt);
      const second = await open('body-b', 'worker.site-b');
      const rows = store.read();
      checks.push({ part: 'C3', event: 'live owner expiry, release and cross-host replacement',
        expect: [false, `ORGAN:${spec.id.toUpperCase()}`, true, 1, false, 'worker.site-b'],
        observed: ['refused' in first, rows[0]?.seat, expired, closed.length, 'refused' in second,
          [...rows].reverse().find(row => row.assignment?.worker === 'body-b')?.assignment?.host] });
    } finally {
      if (prevConfig === undefined) resetElanousConfigDir(); else setElanousConfigDir(prevConfig, prevSource);
    }
    return checkCell(checks);
  },
}];
