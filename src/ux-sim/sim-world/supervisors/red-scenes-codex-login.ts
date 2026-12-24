// RED-SCENES-CODEX-LOGIN — replay the existing production-path scenes with isolated fixtures.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios as resolver } from '../worker/capsule-child-codex-resolve.js';
import { simWorldScenarios as expiry, simWorldDevices } from '../worker/codex-owner-mirror-expiry.js';
import { simWorldScenarios as parity } from '../worker/GOAL-CAPSULE-LIVE-BRAIN-PARITY-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export { simWorldDevices };
const sceneIds = [
  'CAPSULE-CHILD-CODEX-RESOLVE', 'CAPSULE-CHILD-CODEX-RESOLVE-EVENT',
  'CODEX-OWNER-MIRROR-EXPIRY', 'CODEX-OWNER-MIRROR-EXPIRY-EDGES', 'CODEX-OWNER-MIRROR-EXPIRY-EVENT',
  'GOAL-CAPSULE-LIVE-BRAIN-PARITY-PROOF', 'GOAL-CAPSULE-LIVE-BRAIN-PARITY-PROOF-LOGIN-LOSS',
  'CLAUDE-ACCOUNT-SWITCH-LEDGER-SYNC',
] as const;

async function collectFailures(ids: readonly string[], run: (id: string) => Promise<void>): Promise<string[]> {
  const failures: string[] = [];
  for (const id of ids) {
    try { await run(id); }
    catch (error) { failures.push(`${id}: ${String(error)}`); }
  }
  return failures;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RED-SCENES-CODEX-LOGIN', title: 'Codex login and brain route recovery', devices: ['GUARDIAN-WORLD'],
  async run(ctx) {
    const all = [...resolver, ...expiry, ...parity];
    const visited: string[] = [];
    const probe = await collectFailures(['failed', 'next'], async id => {
      visited.push(id);
      if (id === 'failed') throw new Error('synthetic failure');
    });
    if (visited.join(',') !== 'failed,next' || probe.join(',') !== 'failed: Error: synthetic failure') {
      return { ok: false, diff: 'failed subscene was hidden or blocked the next subscene' };
    }
    const failures = await collectFailures(sceneIds, async id => {
      const universeRoot = join(ctx.universeRoot, id);
      mkdirSync(universeRoot, { recursive: true });
      let result: { ok: boolean; diff?: string };
        if (id === 'CLAUDE-ACCOUNT-SWITCH-LEDGER-SYNC') {
          // The ledger's real policy reader must not see the invoking host's account bans or logins.
          const script = `import { simWorldScenarios } from ${JSON.stringify(new URL('./claude-account-switch-ledger-sync.ts', import.meta.url).href)};
            const result = await simWorldScenarios[0].run({ universeRoot: process.env.HOME, seed: ${JSON.stringify(ctx.seed)}, recorder: { event() {} } });
            console.log(JSON.stringify(result));`;
          const child = Bun.spawn([process.execPath, '-e', script], {
            env: { HOME: universeRoot, TMPDIR: universeRoot, PATH: process.env.PATH, NODE_ENV: 'production' },
            stdout: 'pipe', stderr: 'pipe',
          });
          const [code, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
          if (code !== 0) throw new Error(`ledger child exit ${code}: ${err}`);
          result = JSON.parse(out.trim().split('\n').at(-1)!);
        } else {
          const scene = all.find(item => item.id === id);
          if (!scene) throw new Error('missing');
          result = await scene.run({ ...ctx, scenarioId: id, universeRoot });
        }
      ctx.recorder.event('subscene', { id, ok: result.ok });
      if (result.ok !== true) throw new Error(result.diff ?? 'not ok');
    });
    return failures.length === 0 ? { ok: true } : { ok: false, diff: failures.join('\n') };
  },
}];
