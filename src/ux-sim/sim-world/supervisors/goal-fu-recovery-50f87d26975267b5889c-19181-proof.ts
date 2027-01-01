import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { makeHqRelayProvider } from '../../../llm/brain-relay/client.js';
import { cleanupRelayFixture, makeEnv, makePack, readStreamText, runSwapInChild, spawnRelay, TOKEN, writeChildScript } from '../../../llm/brain-relay/relay-overlap-fixture.js';
import { simkitPorts } from '../../simkit/isolation.js';
import { installRelayAgent } from '../../../llm/brain-relay/install.js';
import { readCurrentGen, relayBuild, writeCurrentGen, writePeerInfo } from '../../../llm/brain-relay/resident.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

async function proveRetry(ctx: SimWorldScenarioContext) {
    const home = join(ctx.universeRoot, 'home'), stateDir = join(home, 'state'), dir = join(stateDir, 'brain-relay');
    let clock = 0, probes = 0;
    const calls: string[] = [];
    const row = (gen: number, pid: number) => ({ pid, gen, buildId: relayBuild().buildId, handoverUrl: `http://127.0.0.1:${gen}`, startedAt: new Date(0).toISOString(), mainListening: gen === 1,
      running: gen === 1 ? 1 : 0, parkedKeys: [], occupancy: { backend: {}, payer: {} }, updatedAt: '', busy: gen === 1 });
    writeCurrentGen(dir, 1); writePeerInfo(dir, row(1, process.pid));
    const result = await installRelayAgent({ stateDir, home, execPath: 'bun', cliPath: 'eln' }, {
      platform: 'darwin', uid: () => 501, now: () => clock, sleep: ms => { clock += ms; }, write() {}, read: () => null, breach: () => {}, token: 'simulation-token',
      launchctl: ([verb]) => { if (verb === 'bootstrap') writePeerInfo(dir, row(2, process.ppid)); return { status: 0, stdout: '', stderr: '' }; },
      probeHandover: url => url.endsWith(':1') ? (++probes === 1 ? null : row(1, process.pid)) : row(2, process.ppid),
      postHandover: (url, path) => { calls.push(`${url.at(-1)} ${path.split('/').at(-1)}`); return { ok: true }; },
    });
    const current = readCurrentGen(dir);
    ctx.recorder.event('relay-handover', { ok: result.ok, generation: result.gen, current, calls });
    if (!result.ok || result.gen !== 2 || current !== 2 || probes !== 2 || JSON.stringify(calls) !== '["1 yield","2 take","1 confirm"]')
      return { ok: false as const, reason: 'handover failed', diff: JSON.stringify({ result, current, calls }) };
    return { ok: true as const };
}

const relayHandover: SimWorldScenario = {
  id: 'GOAL-FU-RECOVERY-50F87D26975267B5889C-19181-PROOF',
  title: 'A busy relay is handed over to a replacement',
  async run(ctx) {
    const retry = await proveRetry(ctx);
    if (!retry.ok) return retry;
    const live = join(ctx.universeRoot, 'live'); mkdirSync(live, { recursive: true });
    const pack = join(live, 'pack'); makePack(pack, 4);
    const port = simkitPorts()[0];
    if (!port) return { ok: false, reason: 'no reserved port', diff: 'SimKit did not allocate a port' };
    const env = { ...makeEnv(live, pack), HOME: live, CLAUDE_CONFIG_DIR: '', RESOURCE_FACTS_LEDGER: join(live, 'ledger.jsonl'), ELANOUS_HQ_ELN: '' };
    try {
      writeCurrentGen(join(live, 'brain-relay'), 1);
      const script = writeChildScript(live);
      const old = await spawnRelay(env, script, { port, gen: 1 });
      const provider = (capsule: string) => makeHqRelayProvider('claude', { url: () => `http://127.0.0.1:${port}`, token: () => TOKEN,
        capsuleBase: () => capsule, fallback: async () => null, mayPay: () => false, log: () => {} });
      let ended = false;
      const answer = readStreamText(provider('old'), [{ role: 'user', content: 'STREAM:4000' }], 'old').finally(() => { ended = true; });
      await Bun.sleep(150);
      const swap = await runSwapInChild(env, script, { home: live, stateDir: live, port });
      if (!swap.ok || swap.gen !== 2 || ended) return { ok: false, reason: 'live handover failed', diff: JSON.stringify({ swap, ended }) };
      const next = await readStreamText(provider('new'), [{ role: 'user', content: 'STREAM:20' }], 'new');
      const previous = await answer;
      const exit = await old.proc.exited;
      ctx.recorder.event('live-handover', { next, previous, exit });
      if (next !== 'g2-0:g2-1:g2-2:g2-3:done' || previous !== 'g1-0:g1-1:g1-2:g1-3:done' || exit !== 0)
        return { ok: false, reason: 'live relay outputs', diff: JSON.stringify({ next, previous, exit }) };
      return { ok: true };
    } finally { cleanupRelayFixture(); }
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  relayHandover,
  { id: 'GOAL-LAND-REPAIR-64733-PROOF', title: 'A temporarily unanswered relay is retried before handover', run: proveRetry },
];
