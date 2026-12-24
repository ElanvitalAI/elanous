// Observe real focused-test intervals from a single trip. SSH transport and typecheck are replaced locally;
// desk selection, remote script, git checkouts, tests, job store and receipt publication are real.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, liveDispatch, liveSameHeadGreen, loadJobKinds, runJobOnce } from '../../../kit/gate-desk/live.js';
import type { GateRemoteRunner } from '../../../self-implement/gate-remote.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GREEN-LANDED-RECEIPTS-RIDE-TOGETHER-SERIAL',
  title: 'Riders on one trip do not execute at the same time',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'serial-')), repo = join(root, 'repo'); mkdirSync(join(repo, 'src'), { recursive: true });
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    git('init', '-qb', 'main'); git('config', 'user.name', 'SimKit'); git('config', 'user.email', 'simkit@example.invalid');
    writeFileSync(join(repo, 'package.json'), JSON.stringify({ name: 'serial' }));
    mkdirSync(join(repo, 'scripts')); writeFileSync(join(repo, 'scripts/ci-typecheck-changed.ts'), 'process.exit(0);\n');
    git('add', '-A'); git('commit', '-qm', 'base'); const base = git('rev-parse', 'HEAD'); git('update-ref', 'refs/remotes/origin/main', base);
    const log = join(root, 'intervals.jsonl');
    const testSource = `import { appendFileSync } from 'node:fs';\nimport { test, expect } from 'bun:test';\nimport { value } from './shared.js';\ntest('interval', async () => { const f = ${JSON.stringify(log)}, id = process.env.ELANOUS_STATE_DIR; appendFileSync(f, JSON.stringify({id, event:'start', pid:process.pid})+'\\n'); await Bun.sleep(800); appendFileSync(f, JSON.stringify({id, event:'end', pid:process.pid})+'\\n'); expect(value).toBe(true); });\n`;
    const heads = [1, 2, 3].map(n => { git('checkout', '-q', '--detach', base); mkdirSync(join(repo, 'src'), { recursive: true }); writeFileSync(join(repo, 'src/shared.ts'), `export const value = true; // ${n}\n`); writeFileSync(join(repo, 'src/shared.test.ts'), testSource); git('add', '-A'); git('commit', '-qm', `pr-${n}`); return git('rev-parse', 'HEAD'); });
    git('checkout', '-q', '--detach', base);
    const store = liveDeskStore(root), kinds = loadJobKinds();
    const keys = heads.map((head, i) => submit(store, kinds, { kind: 'pregate-light', by: 'JUDGE', params: { pr: String(i + 1), head, merged: 'true' } }, Date.now() - 60_000).job.key);
    let trips = 0;
    const runner: GateRemoteRunner = {
      local: (_cmd, args) => { const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8' }); return { rc: args[0] === 'push' ? 0 : r.status, stdout: r.stdout, stderr: r.stderr }; },
      ssh(_host, script, timeout) {
        if (script.includes('cat > run <<')) {
          trips++;
          const command = /ELANOUS_STATE_DIR="\$W\/state" ELANOUS_GATE_REMOTE_CHILD=1 [\s\S]*? <\/dev\/null\nrc=\$\?/u.exec(script)?.[0];
          if (!command) throw new Error('unexpected remote script');
          const work = `W="$HOME/trip"; mkdir -p "$W/state"; git clone -q --shared "${repo}" "$W/t"; cd "$W/t"; git update-ref refs/remotes/origin/main ${base}; git checkout -q --detach ${heads[0]}\n${command}\nprintf '\\n__GATE_REMOTE_RC=%s\\n' "$rc" >&2`;
          script = script.replace(/(<<'END_[a-f0-9]+' .+\n)[\s\S]*?(\nEND_[a-f0-9]+\n)/u, (_, start: string, end: string) => start + work + end);
        }
        const r = spawnSync('sh', ['-s'], { input: script, timeout, cwd: root, env: { ...process.env, HOME: root, ELANOUS_GATE_RUNS_DIR: join(root, 'runs') }, encoding: 'utf8' });
        return { rc: r.status, stdout: r.stdout, stderr: r.stderr, ...(r.error ? { error: String(r.error) } : {}) };
      },
    };
    const first = store.read(keys[0]!)!; store.write({ ...first, status: 'running', host: hostname(), startedAt: new Date().toISOString() });
    const step = () => runJobOnce(root, keys[0]!, Date.now, { expectedAttempt: 1, pregateBoundary: { runner, seatState: root, pull: false }, onPregateLightDone: () => {} });
    const pass = () => liveDispatch(root, Date.now(), { room: () => [], launch: () => process.pid, sameHead: () => liveSameHeadGreen({ seatState: root }) });
    let done = step(); const until = Date.now() + 90_000;
    while (done?.status === 'running' && Date.now() < until) { await Bun.sleep(300); pass(); done = step(); }
    // Let any incorrectly detached riders finish before reading their actual intervals.
    await Bun.sleep(2500);
    const events = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(x => JSON.parse(x) as { id: string; event: string; pid: number }) : [];
    let active = 0; let overlap = false;
    for (const e of events) { if (e.event === 'start') { if (++active > 1) overlap = true; } else if (e.event === 'end') active--; }
    ctx.recorder.event('serial-intervals', { events });
    if (overlap) return simWorldFailure('C1.1 overlapping rider tests: ' + JSON.stringify(events));
    if (events.filter(e => e.event === 'start').length !== 3 || active !== 0) return simWorldFailure('C1.1 missing completed runs: ' + JSON.stringify(events));
    const got = keys.map(k => store.read(k));
    if (trips !== 1 || store.read(keys[0]!)?.riders?.length !== 2 || got.some(j => j?.status !== 'done' || j.result?.rc !== 0 || !j.result.receiptPath)) return simWorldFailure('C1.1 trip did not run every queued receipt: ' + JSON.stringify({ trips, got }));
    return { ok: true };
  },
}];
