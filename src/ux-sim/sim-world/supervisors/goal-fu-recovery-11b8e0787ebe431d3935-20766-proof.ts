import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createMissionOutStore, runMissionOutWorker } from '../../../agent-mission/mission-out.js';
import { RELAY_OFF } from '../../../llm/brain-relay/policy.js';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-11B8E0787EBE431D3935-20766-PROOF',
  title: 'Sim runner refuses retired config environment',
  async run(ctx) {
    const marker = join(ctx.universeRoot, 'probe-started');
    const preload = join(ctx.universeRoot, 'fake-network.ts');
    writeFileSync(preload, `globalThis.fetch = async () => { require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'started'); throw new Error('offline'); };\n`);
    const env = { ...process.env, ELANOUS_SIM_WORLD_STATE_ROOT: ctx.universeRoot, ELANOUS_SIM_WORLD_ID: 'supervisors',
      ELANOUS_SIM_WORLD_SCENARIO: 'unused', ELANOUS_SIM_WORLD_OS_SANDBOXED: '1', ELANOUS_SIM_WORLD_NETWORK_PROBE: '1',
      ELANOUS_SIM_WORLD_KERNEL_REQUEST: '', ELANOUS_SIM_WORLD_PARENT_PID: String(process.pid) };
    const invoke = (config: string | undefined) => spawnSync(process.execPath, ['--preload', preload, resolve('scripts/sim-world-runner.ts')],
      { env: { ...env, ELANOUS_CONFIG_DIR: config }, encoding: 'utf8' });
    const rejected = invoke(join(ctx.universeRoot, 'retired-config'));
    const refusedBeforeScene = rejected.status === 2 && rejected.stderr.includes('ELANOUS_CONFIG_DIR is not supported') && !existsSync(marker);
    const accepted = invoke(undefined);
    const normalPath = accepted.status === 0 && accepted.stdout.includes('"networkBlocked":true') && existsSync(marker);
    ctx.recorder.event('runner.config-refusal', { refusedBeforeScene, normalPath, status: rejected.status });
    if (!refusedBeforeScene || !normalPath) return simWorldFailure('runner config refusal failed', JSON.stringify({ refusedBeforeScene, normalPath, status: rejected.status, stderr: rejected.stderr }));

    // The mission worker is real; only its remote brain and HQ shipment are simulated.
    const root = join(ctx.universeRoot, 'mission');
    const cwd = join(root, 'work');
    mkdirSync(cwd, { recursive: true });
    const git = (...args: string[]) => {
      const p = spawnSync('git', args, { cwd, encoding: 'utf8' });
      if (p.status !== 0) throw new Error(p.stderr);
      return p.stdout.trim();
    };
    // Git's shippable common-dir path cannot contain the universe's @engine suffix.
    const gitRoot = mkdtempSync(join(tmpdir(), 'relay-refusal-proof-'));
    try {
    git('init', '-q', '--separate-git-dir', join(gitRoot, 'git'));
    git('-c', 'user.email=sim@example.invalid', '-c', 'user.name=Sim', 'commit', '-qm', 'base', '--allow-empty');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    const base = git('rev-parse', 'HEAD');
    const store = createMissionOutStore(root);
    const record = store.create({ agent: 'acp-hq-relay', cwd, prompt: '# Repair the config refusal\nInvestigate the failure and commit a verified repair.', outputPath: join(root, 'internal'), targetOutputPath: join(root, 'result') });
    const policy = { ...RELAY_OFF, enabled: true, order: ['claude'], backends: { claude: { id: 'claude', route: 'claude', payer: 'claude-code', maxSessions: 1, enabled: true } } };
    let turns = 0;
    let shippedHead = '';
    const relayFetch = (async (input, init) => {
      if (String(input).endsWith('/close')) return Response.json({ parkedEnded: 0 });
      const request = JSON.parse(String(init?.body));
      if (String(input).endsWith('/ship-mission')) {
        shippedHead = request.expectedHead;
        return Response.json({ head: shippedHead, url: 'https://github.example/owner/repo/pull/17' });
      }
      turns++;
      const event = turns === 1
        ? { type: 'tool_call', id: 'repair', name: 'RunShell', args: { command: `ELANOUS_CONFIG_DIR=retired ${JSON.stringify(process.execPath)} ${JSON.stringify(resolve('scripts/sim-world-runner.ts'))} > runner-output.txt 2>&1; status=$?; [ "$status" = 2 ] && grep -q 'ELANOUS_CONFIG_DIR is not supported' runner-output.txt && git add runner-output.txt && git -c user.email=sim@example.invalid -c user.name=Sim commit -qm 'record runner refusal'` } }
        : { type: 'text', delta: 'Repair committed and verified.' };
      return new Response([JSON.stringify({ admitted: { ref: 'claude:sim' } }), JSON.stringify({ event }), JSON.stringify({ done: true })].join('\n'), { headers: { 'content-type': 'application/x-ndjson' } });
    }) as typeof fetch;
    await runMissionOutWorker(root, record.missionId, undefined, { relay: { env: { PATH: process.env.PATH, HOME: root, ELANOUS_LLM_MODEL: 'hq:claude', ELANOUS_MISSION_RELAY_HOST: 'sim' }, slotsDir: join(root, 'slots'), relayPolicy: policy, relay: { url: () => 'http://hq.invalid', token: () => 'sim', fetch: relayFetch } } });
    const end = store.read(record.missionId);
    const head = git('rev-parse', 'HEAD');
    const delivered = end?.status === 'completed' && !end.error && head !== base && shippedHead === head && git('show', 'HEAD:runner-output.txt').includes('ELANOUS_CONFIG_DIR is not supported') && turns === 2;
    ctx.recorder.event('relay.repair-delivered', { delivered, status: end?.status, turns });
    if (!delivered) return simWorldFailure('relay did not deliver committed repair', JSON.stringify({ status: end?.status, error: end?.error, shipped: shippedHead === head, turns }));
    return { ok: true };
    } finally { rmSync(gitRoot, { recursive: true, force: true }); }
  },
}];
