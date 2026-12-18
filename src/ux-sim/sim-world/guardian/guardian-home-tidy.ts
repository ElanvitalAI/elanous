import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { revertConvergeEntry, runStateConverge, type ConvergePorts, type ConvergeTarget, type LedgerEntry } from '../../../loop-agent/v3/state-converge.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUARDIAN-HOME-TIDY',
  title: 'Salvage and quarantine a stray checkout in a fake HOME',
  async run({ universeRoot, recorder }) {
    const root = join(universeRoot, 'home-tidy');
    const home = join(root, 'home');
    const bin = join(root, 'bin');
    const checkout = join(home, 'stray');
    mkdirSync(checkout, { recursive: true }); mkdirSync(bin, { recursive: true });
    mkdirSync(join(home, 'Obsidian'), { recursive: true });
    writeFileSync(join(home, 'Obsidian', 'note.md'), 'personal');
    const git = (...args: string[]) => {
      const r = spawnSync('git', ['-C', checkout, ...args], { encoding: 'utf8' });
      if (r.status !== 0) throw new Error(`git fixture failed: ${r.stderr}`);
    };
    git('init');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.test', 'commit', '--allow-empty', '-m', 'unpushed');
    git('config', 'extensions.worktreeConfig', 'true');
    git('config', '--worktree', 'elanous.harness.owner', 'HAND-11');
    git('remote', 'add', 'origin', 'https://example.test/elanous/repo.git');
    const lsof = join(bin, 'lsof');
    writeFileSync(lsof, '#!/bin/sh\nprintf "n%s\\n" "$HOME"\n'); chmodSync(lsof, 0o755);
    const compiled = lintAgentDir(resolve('graphs/loop-agents/guardian'));
    if (compiled.errors.length) return { ok: false, diff: compiled.errors.join('; ') };
    const baseline = compiled.compiled!.subs.find(s => s.id === 'host-baseline')!.stateConverge!;
    const item = baseline.items.find(i => i.id === 'home-tidy')!;
    const spec = { ...baseline, targets: { self: 'fake-host', ledger: null, hosts: [] }, items: [item] };
    const sent: Record<string, string> = {};
    const posts: Array<{ to: string; body: string }> = [];
    const exec = (_target: ConvergeTarget, program: string) => {
      const r = spawnSync('python3', ['-'], { input: program, encoding: 'utf8', timeout: 20000, env: { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}`, ELANOUS_STATE_DIR: join(root, 'target-state'), ELANOUS_STATE_DIR_SOURCE: 'explicit' } });
      return r.status === 0 ? r.stdout : null;
    };
    const ports = (at: string): ConvergePorts => ({
      at, nowMs: Date.parse(at), stateRoot: root, ledgerHosts: () => [], selfHost: () => 'fake-host', exec, sent,
      mark: (k, v) => { sent[k] = v; }, post: (_key, to, body) => { posts.push({ to, body }); return posts.length; },
    });
    const first = runStateConverge(spec, ports('2026-12-01T10:00:00.000Z'));
    const cardCount = posts.filter(p => p.to === 'HAND-11').length;
    const salvageCount = first.actions.filter(a => a.startsWith('salvage ')).length;
    const firstPreserved = existsSync(checkout);
    runStateConverge(spec, ports('2026-12-02T10:00:01.000Z'));
    const moved = !existsSync(checkout);
    const ledgerPath = join(root, 'loop-agents', 'guardian', 'host-baseline', 'LEDGER.jsonl');
    const rows = existsSync(ledgerPath) ? readFileSync(ledgerPath, 'utf8').trim().split('\n').map(line => JSON.parse(line) as LedgerEntry) : [];
    const entry = rows.find(row => row.item === 'home-tidy' && row.quarantine_origin === checkout);
    const restored = !!entry && revertConvergeEntry(entry, program => exec({ id: 'fake-host', self: true }, program)) && existsSync(checkout);
    const userCards = posts.filter(p => p.body.includes('Obsidian')).length;
    const userPreserved = readFileSync(join(home, 'Obsidian', 'note.md'), 'utf8') === 'personal';
    const pass = cardCount === 1 && salvageCount === 1 && firstPreserved && moved && !!entry && restored && userCards === 0 && userPreserved;
    recorder.event('done-when', { cardCount, salvageCount, firstPreserved, moved, ledgerOrigin: entry?.quarantine_origin ?? null, restored, userCards, userPreserved, pass });
    return pass ? { ok: true } : { ok: false, diff: 'Expected owner card and salvage on tick one, quarantine with origin ledger on tick two, successful restore, and zero user-folder cards.' };
  },
}];
