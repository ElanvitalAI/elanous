import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import type { SimWorldScenario } from '../types.js';

const ids = ['MISSION-START-SAME-BRANCH-REFUSED', 'MISSION-START-SAME-BRANCH-OTHER-FOLDER', 'MISSION-START-UNREADABLE-RECORD', 'MISSION-START-BRANCH-FREE-AGAIN', 'MISSION-START-BRANCH-SAME-MOMENT', 'MISSION-START-OTHER-BRANCH'] as const;
const helper = join(import.meta.dir, 'mission-branch-command.ts');
const assert = (condition: unknown, message: string) => { if (!condition) throw new Error(message); };

async function exercise(id: typeof ids[number], base: string) {
  const repo = join(base, 'repo'), home = join(base, 'home'), state = join(base, 'state');
  mkdirSync(repo, { recursive: true }); mkdirSync(home, { recursive: true });
  const git = (...args: string[]) => { const result = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' }); if (result.status !== 0) throw new Error(result.stderr); };
  git('init', '-q'); git('checkout', '-qb', 'first');
  // A commit is needed for branch switches and detached HEAD.
  git('-c', 'user.name=Sim', '-c', 'user.email=sim@example.test', 'commit', '--allow-empty', '-qm', 'init');
  const launch = (root = state, prompt = 'work') => new Promise<{ code: number | null; stdout: string; stderr: string; value: any }>((resolve, reject) => {
    const p = spawn(process.execPath, [helper, 'mission', 'run', '--agent', 'codex', '--prompt', prompt, '--out', join(base, `out-${Math.random()}`), '--workdir', repo, '--json'], { env: { ...process.env, HOME: home, SIM_STATE_ROOT: root, SIM_LIVE_PID: String(process.pid), ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'test' } });
    let stdout = '', stderr = ''; p.stdout.on('data', x => { stdout += x; }); p.stderr.on('data', x => { stderr += x; });
    p.on('error', reject); p.on('close', code => { try { resolve({ code, stdout, stderr, value: JSON.parse(stdout) }); } catch { reject(new Error(`command output ${stdout} stderr ${stderr}`)); } });
  });
  if (id === 'MISSION-START-BRANCH-SAME-MOMENT') {
    const results = await Promise.all([launch(), launch()]);
    const accepted = results.filter(x => x.value.status === 'running');
    const refused = results.filter(x => x.value.refused);
    assert(accepted.length === 1 && refused.length === 1 && refused[0]!.value.missionId === accepted[0]!.value.missionId, `race ${JSON.stringify(results)}`);
  } else if (id === 'MISSION-START-UNREADABLE-RECORD') {
    const folder = join(state, 'agent-missions'); mkdirSync(folder, { recursive: true });
    const bad = join(folder, 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.json'); writeFileSync(bad, '{');
    const result = await launch();
    assert(result.value.status === 'running', `unreadable refused ${JSON.stringify(result)}`);
    assert(result.stderr.split(bad).length - 1 === 1, `unreadable log ${result.stderr}`);
  } else {
    const firstRoot = id === 'MISSION-START-SAME-BRANCH-OTHER-FOLDER' ? join(repo, '.elanous-test') : state;
    const first = await launch(firstRoot, 'first');
    assert(first.value.status === 'running', `first launch ${JSON.stringify(first)}`);
    const path = join(firstRoot, 'agent-missions', `${first.value.missionId}.json`);
    if (id === 'MISSION-START-BRANCH-FREE-AGAIN') {
      const record = JSON.parse(readFileSync(path, 'utf8'));
      writeFileSync(path, JSON.stringify({ ...record, status: 'completed' }));
      assert((await launch()).value.status === 'running', 'completed mission blocked');
      const current = JSON.parse(readFileSync(path, 'utf8'));
      writeFileSync(path, JSON.stringify({ ...current, status: 'running', workerPid: 2147483647 }));
      // The just-created second mission is live: make it terminal before testing dead PID.
      const folder = join(state, 'agent-missions');
      const second = (await import('node:fs')).readdirSync(folder).filter(x => x.endsWith('.json') && x !== `${first.value.missionId}.json`)[0]!;
      const secondPath = join(folder, second); writeFileSync(secondPath, JSON.stringify({ ...JSON.parse(readFileSync(secondPath, 'utf8')), status: 'completed' }));
      assert((await launch()).value.status === 'running', 'dead mission blocked');
    } else if (id === 'MISSION-START-OTHER-BRANCH') {
      git('checkout', '-qb', 'second'); assert((await launch()).value.status === 'running', 'other branch blocked');
      git('checkout', '--detach', '-q'); assert((await launch()).value.status === 'running', 'detached head blocked');
    } else {
      const second = await launch(state, 'different goal');
      assert(second.value.refused && second.value.missionId === first.value.missionId, `refusal ${JSON.stringify(second)}`);
    }
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = ids.map(id => ({
  id, title: id,
  async run(ctx) {
    const base = mkdtempSync(join(ctx.universeRoot ?? tmpdir(), 'mission-branch-sim-'));
    try { await exercise(id, base); ctx.recorder.event('mission.branch', { id, verified: true }); return { ok: true }; }
    catch (error) { return { ok: false, reason: 'mission branch assertion failed', diff: String(error) }; }
    finally { rmSync(base, { recursive: true, force: true }); }
  },
}));
