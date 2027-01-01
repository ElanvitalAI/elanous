// HQ-HOLDS-IT-BEFORE-A-FOLDER-GOES · a made-up home with real folders and real git: the whole command `hand workspace gc --worktrees --apply`.
// S: the pass took GitHub's answer as proof, and GitHub's branches can be deleted; a folder with unsaved edits went after a copy on the same server.
// Q: does each kind of finished folder stay until HQ holds its commit, is HQ asked for it, and does a folder with unsaved edits stay for good?
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { handWorktreeAgeGc } from '../../../kit/hand-workspace/cli.js';
import { liveHandWtAgeDeps, loadHandWtAgePolicy, type HandWtAgeReceipt } from '../../../kit/reap/hand-wt-age.js';
import { workspaceCommand } from '../../../worker/capsule-workspace-store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const HOUR = 3_600_000; // not-policy: units
const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HQ-HOLDS-IT-BEFORE-A-FOLDER-GOES', title: 'A finished hand, mission, batch or source folder stays until HQ holds its commit, and one with unsaved edits stays for good',
  async run(ctx) {
    try {
      const home = join(ctx.universeRoot, 'hq-holds-it'), hands = join(home, 'hands'), fleet = join(home, 'fleet-work'), state = join(home, '.elanous'), missions = join(state, 'agent-missions');
      const repo = join(home, 'source/elanous-agent'), origin = join(home, 'origin.git');
      for (const d of [repo, fleet, missions, hands]) mkdirSync(d, { recursive: true });
      git(home, 'init', '-q', '--bare', '-b', 'main', origin); git(repo, 'init', '-q', '-b', 'main'); git(repo, 'remote', 'add', 'origin', origin);
      writeFileSync(join(repo, '.gitignore'), '*.log\n'); writeFileSync(join(repo, 'base.txt'), 'base\n'); git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'base'); git(repo, 'push', '-q', 'origin', 'main'); git(repo, 'fetch', '-q');
      const folder = (path: string, over: { own?: boolean; edit?: string } = {}) => {
        mkdirSync(dirname(path), { recursive: true });
        const name = path.split('/').slice(-2).join('-'); git(repo, 'worktree', 'add', '-q', '-b', name, path);
        if (over.own !== false) { writeFileSync(join(path, 'work.txt'), name); git(path, 'add', '-A'); git(path, 'commit', '-qm', name); git(path, 'push', '-q', 'origin', name); } // GitHub has every one of them
        if (over.edit) writeFileSync(join(path, over.edit), 'nobody saved this\n');
        return path;
      };
      const mission = (path: string, over = {}) => { folder(path, over); writeFileSync(join(missions, `${path.split('/').pop()}.json`), JSON.stringify({ cwd: path, status: 'done', updatedAt: new Date(Date.now() + HOUR).toISOString() })); return path; };
      const wave = join(fleet, 'wave-1'), wt = join(hands, 'HAND-1/worktrees'), made = join(home, '.cache/op-enqueue-tsc');
      const batch = join(fleet, 'fc-old-batch'); folder(join(batch, 'checkout')); writeFileSync(join(batch, 'goals.json'), '{}'); writeFileSync(join(batch, 'batch.rc'), '0\n');
      const saved = { hand: folder(join(wt, 'saved')), mission: mission(join(wave, 'saved')), batch, source: folder(join(made, 'wt-saved')) };
      const part = folder(join(wt, 'in-main'), { own: false }); // its commit is part of what this server calls main: HQ is asked all the same, for «origin» here is a copy on the same machine
      const edits = [folder(join(wt, 'edited'), { edit: 'work.txt' }), folder(join(wt, 'new-file'), { edit: 'note.txt' }), folder(join(wt, 'edited-in-main'), { own: false, edit: 'base.txt' }), mission(join(wave, 'edited'), { edit: 'work.txt' }), folder(join(made, 'wt-edited'), { edit: 'work.txt' }), folder(join(made, 'wt-ignored'), { edit: 'left.log' })];
      const orphan = join(wt, 'orphan'); mkdirSync(orphan); writeFileSync(join(orphan, '.git'), `gitdir: ${join(home, 'gone/.git/worktrees/orphan')}\n`); writeFileSync(join(orphan, 'work.txt'), 'nobody can read what this is\n');
      const commits = [saved.hand, saved.mission, join(batch, 'checkout'), saved.source, part].map(d => git(d, 'rev-parse', 'HEAD')).sort();

      const policy = loadHandWtAgePolicy();
      let clock = Date.now() + (Math.max(policy.missionIdleHours, 72) + 24 * 30) * HOUR; // not-policy: every folder here is old enough for every rule
      const deps = { ...liveHandWtAgeDeps, now: () => new Date(clock), freeMb: () => policy.pressure.freeMbBelow - 1, busyPaths: () => [] };
      const pass = async (): Promise<HandWtAgeReceipt> => {
        const write = process.stdout.write; let output = '';
        process.stdout.write = ((s: string | Uint8Array) => { output += String(s); return true; }) as typeof process.stdout.write;
        try {
          await handWorktreeAgeGc({ json: true, apply: true, allowedBy: 'host-room.yaml#clean=1', hqHost: 'scene-hq' }, { home, root: hands, host: 'scene-worker', deps, source: { openHeads: () => new Set(), cwds: () => [] }, removedCwd: { ps: () => '' } });
        } finally { process.stdout.write = write; }
        clock += (policy.listedForMin + 1) * 60_000;
        return JSON.parse(output) as HandWtAgeReceipt;
      };
      const all = { ...saved, part }, left = () => Object.entries(all).filter(([, d]) => existsSync(d)).map(([n]) => n);
      const unsaved = () => (workspaceCommand('unsaved', state, { fleet }) as { commits: string[] }).commits.sort();

      // C1 the first pass only names the folders, and already says which commits HQ must be asked for
      await pass();
      assert.deepEqual([left(), unsaved()], [['hand', 'mission', 'batch', 'source', 'part'], commits]);
      // C2 an hour later, and HQ has not answered: nothing goes. Neither GitHub's copy nor this server's own main is enough
      const waits = await pass();
      assert.deepEqual([left(), unsaved(), waits.kept['hq-does-not-hold-it-yet']], [['hand', 'mission', 'batch', 'source', 'part'], commits, 4]);
      // C3 HQ says it holds two of them: these two go, the others stay
      const first = [saved.hand, saved.source].map(d => git(d, 'rev-parse', 'HEAD'));
      workspaceCommand('held', state, { ids: first }); await pass();
      assert.deepEqual([left(), unsaved()], [['mission', 'batch', 'part'], commits.filter(c => !first.includes(c))]);
      // C4 all held: all gone, and the record of each names HQ's copy
      workspaceCommand('held', state, { ids: unsaved() }); await pass();
      assert.deepEqual([left(), unsaved()], [[], []]);
      const rows = readFileSync(join(state, 'res/reaper/removed-folders.jsonl'), 'utf8');
      for (const c of [first[0]!, ...commits.filter(c => !first.includes(c))]) assert.ok(rows.includes(`hq:${c}`), `the record names HQ for ${c}`);
      // E1 a folder with unsaved edits, a new file, an ignored file that needs a look, or one git cannot read: it stays, also when HQ holds its commit
      workspaceCommand('held', state, { ids: edits.map(d => git(d, 'rev-parse', 'HEAD')) });
      await pass(); const last = await pass();
      assert.deepEqual([...edits, orphan].filter(d => !existsSync(d)), []);
      assert.deepEqual([readFileSync(join(edits[0]!, 'work.txt'), 'utf8'), last.salvaged, last.kept['unsaved-files']], ['nobody saved this\n', [], 3]);
      ctx.recorder.event('hq.holds.it', { waits: waits.kept, last: last.kept });
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? (error.stack ?? error.message).replace(/\s+/gu, ' ') : String(error)); }
  },
}];
