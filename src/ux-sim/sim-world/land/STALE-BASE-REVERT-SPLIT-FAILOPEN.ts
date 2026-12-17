// STALE-BASE-REVERT-SPLIT-FAILOPEN-FU (OP 12-17): the split exemption of the stale-base-revert guard (a main file the PR
// deleted or renamed, its content redistributed into new files) is granted only when the shards' key union carries EVERY
// deleted key. Before: one carrying destination (< 2), an unreadable YAML (alias/anchor → no keys) or an old owner (outside
// the 48 h window) fell back to «the PR deleted it on purpose» = exempt; text lines were compared trimmed. Real git throughout.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { detectStaleBaseRevert, type StaleRevertResult } from '../../../land-guard/stale-base-revert.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'STALE-BASE-REVERT-SPLIT-FAILOPEN',
  title: 'Split exemption only when the shard union carries every deleted key — partial, unreadable or re-indented refuse',
  async run(ctx) {
    const keys = ['open', 'save', 'close', 'edit', 'undo', 'copy', 'paste', 'cut', 'find', 'run', 'stop', 'exit'];
    const rows = (value: string, names = keys, indent = '  ') => names.map(k => `${indent}${k}: ${value}\n`).join('');
    const repo = (name: string) => {
      const dir = mkdtempSync(join(ctx.universeRoot, `${name}-`));
      const git = (...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', env: { ...process.env, ...dates } }).trim();
      let dates: Record<string, string> = {};
      const write = (path: string, text: string) => { mkdirSync(join(dir, path, '..'), { recursive: true }); writeFileSync(join(dir, path), text); };
      const commit = (message: string, at?: string) => {
        dates = at ? { GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at } : {};
        git('add', '-A');
        git('-c', 'user.name=fixture', '-c', 'user.email=test@example.org', 'commit', '-qm', message);
        dates = {};
        return git('rev-parse', 'HEAD');
      };
      git('init', '-qb', 'main');
      return { dir, git, write, commit, check: () => detectStaleBaseRevert(dir, 'main', 'split') };
    };
    const results: Record<string, StaleRevertResult> = {};
    const verdicts: string[] = [];
    const expectRow = (name: string, r: StaleRevertResult, ok: boolean, why?: (r: StaleRevertResult) => boolean) => {
      results[name] = r;
      ctx.recorder.event(name, { ok: r.ok, hits: r.hits, moved: r.moved });
      if (r.ok !== ok || (why && !why(r))) verdicts.push(`${name}: ok=${r.ok} expected ${ok} · ${JSON.stringify(r.hits)}`);
    };

    // ① union covers every deleted key → exempt (both shards in strings/ carry their half).
    {
      const r = repo('covered');
      r.write('strings.yaml', 'en:\n' + rows('old') + 'ko:\n' + rows('old')); r.commit('base');
      r.write('strings.yaml', 'en:\n' + rows('new') + 'ko:\n' + rows('새')); r.commit('translations (#9001)');
      r.git('switch', '-qc', 'split'); r.git('rm', '-q', 'strings.yaml');
      r.write('strings/en.yaml', 'en:\n' + rows('new')); r.write('strings/ko.yaml', 'ko:\n' + rows('새')); r.commit('split strings');
      expectRow('covered', r.check(), true, (x) => (x.moved?.length ?? 0) >= 1);
    }
    // ② a partial split: only ONE file carries the English keys, the Korean half is gone (two new YAML files, one unrelated) —
    //    before: < 2 destinations = «not a split» = the PR's own deletion exemption.
    {
      const r = repo('partial');
      r.write('strings.yaml', 'en:\n' + rows('old') + 'ko:\n' + rows('old')); r.commit('base');
      const owner = (r.write('strings.yaml', 'en:\n' + rows('new') + 'ko:\n' + rows('새')), r.commit('translations (#9002)'));
      r.git('switch', '-qc', 'split'); r.git('rm', '-q', 'strings.yaml');
      r.write('i18n/en.yaml', 'en:\n' + rows('new')); r.write('ci.yaml', 'jobs:\n  build: true\n'); r.commit('move english');
      expectRow('partial', r.check(), false, (x) => x.hits.some(h => h.commit === owner && (h.missing ?? []).includes('ko.open')));
    }
    // ②c only ONE new file: strings.yaml deleted, strings/en.yaml carries English, Korean gone (before: < 2 added files = no split).
    {
      const r = repo('one-shard');
      r.write('strings.yaml', 'en:\n' + rows('old') + 'ko:\n' + rows('old')); r.commit('base');
      const owner = (r.write('strings.yaml', 'en:\n' + rows('new') + 'ko:\n' + rows('새')), r.commit('translations (#9008)'));
      r.git('switch', '-qc', 'split'); r.git('rm', '-q', 'strings.yaml');
      r.write('strings/en.yaml', 'en:\n' + rows('new')); r.commit('only english');
      expectRow('one-shard', r.check(), false, (x) => x.hits.some(h => h.commit === owner && (h.missing ?? []).includes('ko.open')));
    }
    // ②d a rename that lost keys (git mv strings.yaml → i18n.yaml · ko dropped) — a single destination.
    {
      const r = repo('rename-lost');
      r.write('strings.yaml', 'en:\n' + rows('old') + 'ko:\n' + rows('old', keys.slice(0, 3))); r.commit('base');
      const owner = (r.write('strings.yaml', 'en:\n' + rows('new') + 'ko:\n' + rows('새', keys.slice(0, 3))), r.commit('translations (#9009)'));
      r.git('switch', '-qc', 'split'); r.git('mv', 'strings.yaml', 'i18n.yaml');
      r.write('i18n.yaml', 'en:\n' + rows('new')); r.commit('rename, ko lost');
      expectRow('rename-lost', r.check(), false, (x) => x.hits.some(h => h.commit === owner && (h.missing ?? []).includes('ko.open')));
    }
    // ②d' #47534 r1cf: git mv keeping most of the file, 3 of 15 keys dropped (owner inside the window and inside the merge-base).
    {
      const r = repo('rename-drop-few');
      r.write('strings.yaml', 'en:\n' + rows('old') + 'ko:\n' + rows('old', keys.slice(0, 3))); r.commit('base');
      const owner = (r.write('strings.yaml', 'en:\n' + rows('new') + 'ko:\n' + rows('새', keys.slice(0, 3))), r.commit('translations (#9012)'));
      r.git('switch', '-qc', 'split'); r.git('mv', 'strings.yaml', 'i18n.yaml');
      r.write('i18n.yaml', 'en:\n' + rows('new', keys.slice(0, 9)) + 'ko:\n' + rows('새', keys.slice(0, 3))); r.commit('rename, three en keys dropped');
      expectRow('rename-drop-few', r.check(), false, (x) => x.hits.some(h => h.commit === owner && (h.missing ?? []).includes('en.exit')));
    }
    // ②d'' a KEPT YAML file that moves three keys into two new files and silently drops two more (< half its keys): a key path
    //    that was in the merge-base and is in no destination is dropped, whatever the ratio (OP 12-18 r1cf rule).
    {
      const r = repo('kept-drop-few');
      r.write('strings.yaml', 'en:\n' + rows('old')); r.commit('base');
      const owner = (r.write('strings.yaml', 'en:\n' + rows('new')), r.commit('english (#9013)'));
      r.git('switch', '-qc', 'split');
      r.write('strings.yaml', 'en:\n' + rows('new', keys.slice(0, 7)));
      r.write('menu-a.yaml', 'en:\n' + rows('new', keys.slice(7, 9))); r.write('menu-b.yaml', 'en:\n' + rows('new', keys.slice(9, 10)));
      r.commit('move three keys, drop two');
      expectRow('kept-drop-few', r.check(), false, (x) => x.hits.some(h => h.commit === owner && (h.missing ?? []).includes('en.exit')));
    }
    // ②e two flat (non-subdirectory) files, only ONE deleted key carried (before: < 2 carried keys = boilerplate = no split).
    {
      const r = repo('one-key');
      r.write('strings.yaml', 'en:\n' + rows('old')); r.commit('base');
      const owner = (r.write('strings.yaml', 'en:\n' + rows('new')), r.commit('english (#9010)'));
      r.git('switch', '-qc', 'split'); r.git('rm', '-q', 'strings.yaml');
      r.write('menu.yaml', 'en:\n  open: new\n'); r.write('ci.yaml', 'jobs:\n  build: true\n'); r.commit('keep one key');
      expectRow('one-key', r.check(), false, (x) => x.hits.some(h => h.commit === owner && (h.missing ?? []).includes('en.save')));
    }
    // ②b a split that drops a key owned by an OLD commit (30 days · outside the 48 h window) — still a lost key.
    {
      const r = repo('old-owner');
      r.write('strings.yaml', 'en:\n' + rows('v1')); const old = r.commit('base', '2026-11-01T00:00:00Z');
      r.git('switch', '-qc', 'split'); r.git('rm', '-q', 'strings.yaml');
      r.write('strings/a.yaml', 'en:\n' + rows('v1', keys.slice(0, 6))); r.write('strings/b.yaml', 'en:\n' + rows('v1', keys.slice(6, -1))); r.commit('split, exit lost');
      expectRow('old-owner', r.check(), false, (x) => x.hits.some(h => h.commit === old && (h.missing ?? []).includes('en.exit')));
    }
    // ③ YAML alias / anchor: the keys cannot be told apart → «split not judged» refusal, never the deletion exemption.
    {
      const r = repo('alias');
      r.write('strings.yaml', 'defaults: &d\n' + rows('x') + 'en:\n  <<: *d\n  open: new\n'); r.commit('anchored (#9003)');
      r.git('switch', '-qc', 'split'); r.git('rm', '-q', 'strings.yaml');
      r.write('strings/a.yaml', 'defaults:\n' + rows('x')); r.write('strings/b.yaml', 'en:\n' + rows('x') + '  open: new\n'); r.commit('split anchored');
      expectRow('alias-source', r.check(), false, (x) => x.hits.some(h => h.subject.includes('split not judged')));
    }
    {
      const r = repo('alias-shard');
      r.write('strings.yaml', 'en:\n' + rows('new')); r.commit('plain (#9004)');
      r.git('switch', '-qc', 'split'); r.git('rm', '-q', 'strings.yaml');
      r.write('strings/a.yaml', 'en: &e\n' + rows('new', keys.slice(0, 6))); r.write('strings/b.yaml', 'more: *e\nen2:\n' + rows('new', keys.slice(6))); r.commit('split with alias');
      expectRow('alias-shard', r.check(), false, (x) => x.hits.some(h => h.subject.includes('split not judged')));
    }
    {
      // an anchor alone (no alias in sight) is still a shape the key walk does not judge — refuse rather than guess
      const r = repo('anchor-only');
      r.write('strings.yaml', 'en:\n' + rows('new')); r.commit('plain (#9007)');
      r.git('switch', '-qc', 'split'); r.git('rm', '-q', 'strings.yaml');
      r.write('strings/a.yaml', 'en: &e\n' + rows('new', keys.slice(0, 6))); r.write('strings/b.yaml', 'en2:\n' + rows('new', keys.slice(6))); r.commit('split with anchor');
      expectRow('anchor-only', r.check(), false, (x) => x.hits.some(h => h.subject.includes('split not judged')));
    }
    {
      // a multi-document YAML source (---) is not one key map — refuse rather than read the first document only
      const r = repo('multi-doc');
      r.write('strings.yaml', 'en:\n' + rows('new') + '---\nko:\n' + rows('새')); r.commit('two documents (#9011)');
      r.git('switch', '-qc', 'split'); r.git('rm', '-q', 'strings.yaml');
      r.write('strings/en.yaml', 'en:\n' + rows('new')); r.write('strings/ko.yaml', 'ko:\n' + rows('새')); r.commit('split documents');
      expectRow('multi-doc', r.check(), false, (x) => x.hits.some(h => h.subject.includes('split not judged')));
    }
    // ④ text split compared as written: a line that only changed its indentation is not carried.
    {
      const r = repo('indent');
      const lines = keys.map((k, i) => (i % 2 ? '    ' : '  ') + `call(${k});`);
      r.write('source.txt', lines.join('\n') + '\n'); const owner = r.commit('calls (#9005)');
      r.git('switch', '-qc', 'split'); r.git('rm', '-q', 'source.txt');
      const shifted = [...lines]; shifted[1] = shifted[1]!.trimStart();
      r.write('first.txt', shifted.slice(0, 6).join('\n') + '\n'); r.write('last.txt', shifted.slice(6).join('\n') + '\n'); r.commit('split calls');
      expectRow('indent', r.check(), false, (x) => x.hits.some(h => h.commit === owner && (h.missing ?? []).includes('call(save);')));
      r.write('first.txt', lines.slice(0, 6).join('\n') + '\n'); r.commit('keep indentation');
      expectRow('indent-kept', r.check(), true);
    }
    // ⑤ no regression: a deleted file nothing carries (two unrelated new YAML files) is still the PR's own deletion.
    {
      const r = repo('plain-delete');
      r.write('old.yaml', 'en:\n' + rows('new')); r.commit('soon gone (#9006)');
      r.git('switch', '-qc', 'split'); r.git('rm', '-q', 'old.yaml');
      r.write('ci.yaml', 'jobs:\n  build: true\n'); r.write('docs.yaml', 'title: x\n'); r.commit('drop old');
      expectRow('plain-delete', r.check(), true);
    }
    return verdicts.length ? { ok: false, reason: 'split exemption fail-open', diff: `rows ${verdicts.map(v => v.split(':')[0]).join(',')} — ${verdicts.join(' | ')}` } : { ok: true };
  },
}];
