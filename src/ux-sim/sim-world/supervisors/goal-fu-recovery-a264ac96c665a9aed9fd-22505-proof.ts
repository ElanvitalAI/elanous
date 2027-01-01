import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMissionOutStore } from '../../../agent-mission/mission-out.js';
import { prepareHqRelayMission } from '../../../agent-mission/hq-relay-mission.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-A264AC96C665A9AED9FD-22505-PROOF',
  title: 'HQ relay ships missions without goal headings',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'relay');
    const cwd = join(root, 'work');
    const gitRoot = mkdtempSync(join(tmpdir(), 'recovery-relay-'));
    mkdirSync(cwd, { recursive: true });
    const git = (...args: string[]) => {
      const result = Bun.spawnSync(['git', ...args], { cwd, stderr: 'pipe' });
      if (!result.success) throw new Error(result.stderr.toString());
    };
    try {
      git('init', '-q', '--separate-git-dir', join(gitRoot, 'repo.git'));
      git('-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', 'commit', '-qm', 'base', '--allow-empty');
      git('update-ref', 'refs/remotes/origin/main', 'HEAD');
      const record = createMissionOutStore(root).create({ agent: 'acp-hq-relay', cwd, prompt: 'Implement the reported recovery without a heading.', outputPath: join(root, 'internal'), targetOutputPath: join(root, 'result') });
      const titles: unknown[] = [];
      const fetchRelay = (async (_input, init) => {
        const request = JSON.parse(String(init?.body));
        titles.push(request.title);
        if (!request.title) return Response.json({ error: 'Goal heading is missing; pull request creation refused.' }, { status: 400 });
        return Response.json({ head: request.expectedHead, url: 'https://hq.invalid/pull/501' });
      }) as typeof fetch;
      const worker = await prepareHqRelayMission(record, { env: { PATH: process.env.PATH, HOME: root, ELANOUS_LLM_MODEL: 'hq:sim', ELANOUS_MISSION_RELAY_HOST: 'sim' }, slotsDir: join(root, 'slots'), shipQueueDir: join(root, 'queue'), relay: { url: () => 'http://hq.invalid', token: () => 'test', fetch: fetchRelay } });
      try {
        writeFileSync(join(cwd, 'work.txt'), 'work');
        git('add', 'work.txt');
        git('-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', 'commit', '-qm', 'Repair recovery');
        try { await worker.publish(); } catch (error) { return simWorldFailure('HQ shipment refused', String(error)); }
      } finally { await worker.release(); }
      if (JSON.stringify(titles) !== JSON.stringify(['Repair recovery'])) return simWorldFailure('missing commit-subject title', JSON.stringify(titles));
      ctx.recorder.event('headingless-shipment', { title: titles[0] });
      return { ok: true };
    } finally { rmSync(gitRoot, { recursive: true, force: true }); }
  },
}];
