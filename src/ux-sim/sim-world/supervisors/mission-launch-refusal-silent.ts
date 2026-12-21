import { spawnElanousBun } from '../../../instance/spawn-elanous.js';
import { writeSyntheticMissionLease } from '../worker/mission-env-lease.js';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createMissionOutStore } from '../../../agent-mission/mission-out.js';
import { contractDocumentBlock } from '../../../kit/goal-contract/index.js';
import type { SimWorldScenario } from '../types.js';

const proof = { kind: 'sim', ref: 'supervisors/GOAL-CONTRACT-DOOR', status: 'exists' } as const;
const prompt = contractDocumentBlock({
  contract: 'goal-contract@1',
  core: [{ id: 'C1', claim: 'A watchdog reports worker health', security4: 'none', proof }],
  sim: { device: 'supervisors', status: 'exists' },
  edges: [{ id: 'E1', case: 'Repeated request', expect: 'pinned', proof }],
  universe: [{ id: 'U1', universe: 'test', event: 'Launch a synthetic mission', proof }],
});

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MISSION-LAUNCH-REFUSAL-SILENT-PROOF',
  title: 'Distinguish launch refusals from successful missions with lint advice',
  async run({ universeRoot: root, recorder }) {
    mkdirSync(join(root, 'seat-state'), { recursive: true });
    writeSyntheticMissionLease(root, 'codex');
    const bin = join(root, 'bin');
    mkdirSync(bin, { recursive: true });
    // Only the external hand is synthetic. The CLI, lint policy, worker and store are real.
    writeFileSync(join(bin, 'codex'), `#!/bin/sh
while [ "$#" -gt 1 ]; do
  if [ "$1" = "--output-last-message" ]; then cat >/dev/null; echo done > "$2"; exit 0; fi
  shift
done
exit 1
`, { mode: 0o755 });
    const launch = async (...args: string[]) => {
      const child = spawnElanousBun(['--config-dir', root, 'mission', 'run',
        '--agent', 'codex', '--out', join(root, 'result'), ...args], {
        stateDir: root, cwd: root, stdout: 'pipe', stderr: 'pipe', env: {
          HOME: root, NODE_ENV: 'production', PATH: [bin, dirname(process.execPath), '/usr/bin', '/bin'].join(':'),
          ELANOUS_HQ_ROOT: root, ELANOUS_NEXUS_URL: 'file:///no-nexus',
        },
      });
      const [rc, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
      recorder.event('mission-run', { rc, stdout, stderr });
      return { rc, stdout, stderr };
    };
    const red = (diff: string) => ({ ok: false as const, diff });
    const bad = ['--prompt', 'Check the watchdog without a contract'];
    const text = await launch(...bad);
    if (!text.rc || !/^REFUSED: .*principles-lint .*@launch/.test(text.stdout)) return red('Missing first-line refusal');
    const json = await launch(...bad, '--json');
    const refused = JSON.parse(json.stdout);
    if (!json.rc || refused.refused !== true || 'missionId' in refused || !refused.reason.includes('@launch')) return red('Invalid JSON refusal');
    const invalid = await launch('--json', '--unknown');
    if (!invalid.rc || !JSON.parse(invalid.stdout).refused) return red('Option error bypassed refusal');
    const good = await launch('--prompt', prompt, '--json');
    const result = JSON.parse(good.stdout);
    if (good.rc || !result.id || result.id !== result.missionId || result.status !== 'running') return red('Invalid launch result');
    const store = createMissionOutStore(root);
    for (let i = 0; i < 200 && store.read(result.id)?.status === 'running'; i++) await Bun.sleep(50);
    if (store.read(result.id)?.status !== 'completed') return red(store.read(result.id)?.error ?? 'Synthetic hand did not complete');
    if (!/^advice: principles-lint .*Consider lifecycle edges:/m.test(good.stderr)) return red('Missing advice on stderr');
    return { ok: true };
  },
}];
