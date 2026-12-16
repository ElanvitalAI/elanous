import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { detectStaleBaseRevert } from '../../../land-guard/stale-base-revert.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'STALE-BASE-REVERT-SPLIT-AWARE',
  title: 'Split preserves both main edits and identifies a lost or rolled-back translation',
  async run(ctx) {
    const dir = mkdtempSync(join(ctx.universeRoot, 'split-'));
    const git = (...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
    const write = (path: string, text: string) => writeFileSync(join(dir, path), text);
    const commit = (message: string) => {
      git('add', '-A');
      git('-c', 'user.name=fixture', '-c', 'user.email=test@example.org', 'commit', '-qm', message);
      return git('rev-parse', 'HEAD');
    };
    git('init', '-qb', 'main');
    const keys = ['open', 'save', 'close', 'edit', 'undo', 'copy', 'paste', 'cut', 'find', 'run', 'stop', 'exit'];
    const rows = (value: string, names = keys) => names.map(k => '  ' + k + ': ' + value + '\n').join('');
    const source = 'strings.yaml';
    const main = (en: string, ko: string) => write(source, 'en:\n' + rows(en) + 'ko:\n' + rows(ko));
    main('old', 'old'); commit('base');
    main('new', 'old'); commit('English update');
    main('new', '새'); const owner = commit('Korean update');
    git('switch', '-qc', 'split');
    mkdirSync(join(dir, 'strings'));
    if (ctx.seed % 2) write(source, 'shards: [a, b]\n');
    else git('rm', '-q', source);
    write('strings/a.yaml', 'en:\n' + rows('"new"'));
    const check = (name: string, body: string) => {
      write('strings/b.yaml', 'ko:\n' + body);
      const result = detectStaleBaseRevert(dir, 'main', commit(name));
      ctx.recorder.event(name, { ok: result.ok, hits: result.hits, moved: result.moved });
      return result;
    };
    const good = check('complete', rows('"새"'));
    write('unrelated.yaml', 'ko:\n  open: 새\n');
    const missing = check('missing', rows('새', keys.slice(1)));
    const stale = check('rollback', rows('새').replace('open: 새', 'open: old'));
    const beforeRename = git('rev-parse', 'HEAD');
    git('mv', 'strings/b.yaml', 'strings/c.yaml');
    const rename = detectStaleBaseRevert(dir, beforeRename, commit('rename'));
    git('switch', '-q', 'main');
    git('switch', '-qc', 'stale');
    main('new', 'old');
    const plain = detectStaleBaseRevert(dir, 'main', commit('stale copy'));
    const precise = [missing, stale].every(r => !r.ok && r.hits.length === 1 && r.hits[0]?.commit === owner
      && r.hits[0].lines === 1 && r.card?.includes('ko.open') && r.card.includes(owner.slice(0, 9)));
    return good.ok && good.moved?.length === 2 && precise && rename.ok && !plain.ok
      ? { ok: true } : { ok: false, reason: 'split preservation, blame or non-split regression', diff: JSON.stringify({ good, missing, stale, rename, plain }) };
  },
}];
