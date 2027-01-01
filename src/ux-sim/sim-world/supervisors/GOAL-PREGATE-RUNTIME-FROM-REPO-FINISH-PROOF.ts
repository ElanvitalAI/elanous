import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { railLedgerRun } from '../../../cli/rail-ledger-cli.js';
import { readRailRows } from '../../../kit/stage-ledger/rail.js';
import { watchPregate } from '../../../kit/pregate-runtime/watch.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PREGATE-RUNTIME-FROM-REPO-FINISH',
  title: 'Rail installs the pinned pregate, watch alerts on drift, and receipt keeps the revision',
  async run(ctx) {
    const root = ctx.universeRoot, repo = join(root, 'repo'), runtimeDir = join(root, 'runtime'), stateRoot = join(root, 'state');
    const tools = join(repo, 'seat-state/RES/tools');
    mkdirSync(tools, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
    git('init', '-q');
    writeFileSync(join(tools, 'pregate.py'), 'print("pinned")\n');
    git('add', '.');
    git('-c', 'user.name=Sim', '-c', 'user.email=sim@example.org', 'commit', '-qm', 'pinned');
    const sha = git('rev-parse', 'HEAD');
    const now = new Date('2026-12-26T00:00:00Z');
    mkdirSync(join(stateRoot, 'land-rail'), { recursive: true });
    writeFileSync(join(stateRoot, 'land-rail/main-status.json'), JSON.stringify({ status: 'green', head: sha, checkedAt: now.toISOString() }));
    const messages: string[] = [], errors: string[] = [];
    const target = { repo, runtimeDir, notify: (s: string) => messages.push(s) };
    let calls = 0;
    const run = () => railLedgerRun(['fixture'], { stateRoot, now: () => now, host: 'fixture', out: () => {}, err: s => errors.push(s),
      env: { ELANOUS_ACTOR: 'OP', ELANOUS_WHY: 'test' }, spawn: () => { calls++; return 0; }, pregate: target });
    const first = await run();
    const hash = (p: string) => createHash('sha256').update(readFileSync(p)).digest('hex');
    const same = first === 0 && hash(join(tools, 'pregate.py')) === hash(join(runtimeDir, 'pregate.py'));
    const revision = readFileSync(join(runtimeDir, 'pregate.py.revision'), 'utf8').trim();
    const receipt = readRailRows(stateRoot).some(row => row.meta?.target === sha && row.meta?.rc === 0);
    const clean = watchPregate(target, stateRoot, sha).ok;
    writeFileSync(join(runtimeDir, 'pregate.py'), 'print("tampered")\n');
    const drift = watchPregate(target, stateRoot, sha).ok;
    const alerted = messages.some(s => s.includes(sha));
    const second = await run();
    const edited = readdirSync(runtimeDir).filter(name => name.includes('.edited.'));
    const replaced = second === 0 && calls === 2 && hash(join(runtimeDir, 'pregate.py')) === hash(join(tools, 'pregate.py'))
      && edited.length === 1 && readFileSync(join(runtimeDir, edited[0]!), 'utf8').includes('tampered');
    const observed = { same, revision: revision === sha, receipt, clean, drift, alerted, replaced };
    ctx.recorder.event('pregate-finish', observed);
    if (!same || revision !== sha || !receipt || !clean || drift || !alerted || !replaced)
      return { ok: false, diff: JSON.stringify({ observed, first, second, errors, messages }) };
    return { ok: true };
  },
}];
