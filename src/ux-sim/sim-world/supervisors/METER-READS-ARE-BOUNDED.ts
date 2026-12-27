import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { situationDir } from '../../../kit/liaison/live.js';
import { runStageMeterNode, situationDue } from '../../../kit/stage-meter/node.js';
import { writeSituationNow } from '../../../loops/throughput-controller-live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'METER-READS-ARE-BOUNDED', title: 'A stalled outside read cannot prevent the situation write',
  async run(ctx) {
    const root = ctx.universeRoot;
    // The freshness boundary must not launch a writer early, but must become due at 12 minutes.
    let writes = 0;
    const fresh = await runStageMeterNode({ input: { vars: { stateRoot: root } }, nodeInput: { operation: 'situation', refresh_min: 12 } }, {
      situation: { writtenAt: () => Date.now(), write: async () => { writes++; } },
    });
    if (!('situation' in fresh) || fresh.situation !== 'fresh' || writes !== 0 || situationDue(1, 720000, 12) || !situationDue(0, 720000, 12) || typeof writeSituationNow !== 'function')
      return simWorldFailure('fresh situation should skip the writer until the 12-minute boundary');
    const bin = join(root, 'bin'); mkdirSync(bin, { recursive: true });
    const git = join(bin, 'git');
    // Each successive call delays too. The parent deadline bounds the whole chain, not each command separately.
    const calls = join(root, 'git-calls');
    writeFileSync(git, `#!/bin/sh\necho "$*" >> '${calls}'\nsleep 0.15\ncase "$*" in *rev-parse*) exit 0;; *) exec sleep 30;; esac\n`); chmodSync(git, 0o755);
    const context = join(root, 'meter-context.json');
    writeFileSync(context, JSON.stringify({ input: { vars: { stateRoot: root } }, nodeInput: { operation: 'situation', refresh_min: 12, read_budget_ms: 6000 } }));
    const start = Date.now();
    const child = Bun.spawn([process.execPath, join(import.meta.dir, '../../../kit/stage-meter/node.ts')], {
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, ELANOUS_REPO: root, ELANOUS_GRAPH_CONTEXT: context }, stdout: 'pipe', stderr: 'pipe',
    });
    const timer = setTimeout(() => child.kill('SIGKILL'), 15000);
    try {
      const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
      if (code !== 0) return simWorldFailure(`node exit ${code}: ${stderr} ${stdout}`);
      const result = JSON.parse(stdout.trim().split('\n').at(-1)!);
      const file = JSON.parse(readFileSync(join(situationDir(root), 'situation.json'), 'utf8'));
      const reads = readFileSync(calls, 'utf8');
      if (!reads.includes('rev-parse') || !reads.includes('log') || result.situation !== 'written' || file.landsPerH !== null || file.greensPerH !== null || Date.now() - start >= 15000)
        return simWorldFailure(`expected bounded unmeasured write: ${stdout} ${JSON.stringify(file)}`);
      return { ok: true };
    } finally { clearTimeout(timer); child.kill(); }
  },
}, {
  id: 'REBUILD-PR-51497-PROOF', title: 'Stage meter bounded outside reads',
  async run(ctx) { return simWorldScenarios[0]!.run(ctx); },
}];
