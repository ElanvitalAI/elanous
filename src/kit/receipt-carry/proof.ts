// PROOF-STANDS — does a proof measured on one commit still hold on another? S: a red seal (the taken-out line turns its scene red) and a scene's green
// run compared whole files by hash on their own: 110 of 645 seals stood, and those of a file that lands 111 times a day lasted 13 minutes. Q: who says
// what is still true? A: this one door, for every holder of a proof. Observation: the answer names both commits and one cause. Decision: here, with
// the rule of each kind beside it. Recovery: what does not stand is measured again, only the parts named; what git could not say stands for nothing.
import { parse } from 'yaml';
import type { gitAt } from '../../git-fs/smart-run.js';

type Git = ReturnType<typeof gitAt>;
export type ProofVerdict = 'stands' | 'part-again' | 'all-again' | 'unread';
export interface ProofAnswer {
  readonly verdict: ProofVerdict;
  readonly why: string;
  /** the commit the proof was measured on, never one it was only carried to: small changes would add up unseen */
  readonly measuredAt: string;
  readonly askedAt: string;
  /** the parts to measure again */
  readonly again: readonly string[];
}
export interface ProofPart { readonly id: string; /** the seal's own diff: what was taken out or put in to turn the scene red */ readonly patch: string }
export interface ProofAsk {
  readonly git: Git;
  readonly measuredAt: string;
  readonly now: string;
  /** world/ID */
  readonly scene: string;
  readonly kind: 'undo' | 'scene-run';
  readonly parts?: readonly ProofPart[];
  /** scene-run: the product files the scene read */
  readonly productFiles?: readonly string[];
  /** money, secrets, deletion, customers: measured again every time */
  readonly neverCarry?: string;
}
/** What a rule may ask. `touched` = every file a commit between the two changed, also one that was changed back. */
export interface ProofView { readonly touched: ReadonlySet<string>; text(at: 'measured' | 'now', file: string): string | null }
export type Stands = { readonly ok: boolean; readonly why: string };
export interface ProofRules {
  undo?(ask: ProofAsk, part: ProofPart, view: ProofView): Stands;
  scene?(ask: ProofAsk, view: ProofView): Stands;
}
/** The rule of each kind. Without one, any change of code or policy since the measurement asks for a new one. */
const RULES: ProofRules = {};

const SHA = /^[0-9a-f]{40}$/, SCENE = /^([\w-]+)\/([\w-]+)$/, SPOKEN = /^docs\/|\.md$/;
const IMPORTS = /(?:\bfrom|\bimport|\brequire)\s*\(?\s*(['"`])(\.{1,2}\/[^'"`\n]+)\1/g;
class Unread extends Error {}

export function proofStands(ask: ProofAsk, rules: ProofRules = RULES): ProofAnswer {
  const parts = ask.kind === 'undo' ? ask.parts ?? [] : [], every = parts.map(p => p.id);
  const say = (verdict: ProofVerdict, why: string, again: readonly string[] = []): ProofAnswer => ({ verdict, why, measuredAt: ask.measuredAt, askedAt: ask.now, again });
  if (ask.neverCarry) return say('all-again', `never carried: ${ask.neverCarry}`, every);
  try {
    if (!SHA.test(ask.measuredAt) || !SHA.test(ask.now)) throw new Unread('a commit is not a full id');
    if (ask.kind === 'undo' && !parts.length) throw new Unread('the proof names no part');
    if (ask.measuredAt === ask.now) return say('stands', 'the same commit');
    const run = (...args: string[]): string => {
      const r = ask.git(args);
      if (r.status !== 0) throw new Unread(`git ${args[0]} gave no answer`);
      return r.stdout;
    };
    // A path that git cannot find is an answer; anything else it cannot say is not.
    const texts = new Map<string, string | null>();
    const text = (at: 'measured' | 'now', file: string): string | null => {
      const commit = at === 'now' ? ask.now : ask.measuredAt, key = `${commit}:${file}`;
      if (!texts.has(key)) texts.set(key, run('ls-tree', '-z', '--name-only', commit, '--', file).split('\0').includes(file) ? run('cat-file', 'blob', key) : null);
      return texts.get(key)!;
    };
    // The commits between, not the difference of the two ends: a repair that was taken back and put in again shows no difference.
    const apart = run('diff', '--no-renames', '--name-only', '-z', ask.measuredAt, ask.now).split('\0'), line = ask.git(['merge-base', '--is-ancestor', ask.measuredAt, ask.now]);
    if (line.status !== 0 && line.status !== 1) throw new Unread('git merge-base gave no answer');
    const between = line.status === 0 ? run('log', '--first-parent', '-m', '--no-renames', '--name-only', '--format=', '-z', `${ask.measuredAt}..${ask.now}`).split(/[\0\n]/) : [];
    const touched = new Set([...apart, ...between].filter(Boolean)), view: ProofView = { touched, text };
    const [, world, id] = SCENE.exec(ask.scene) ?? [];
    if (!world || !id) throw new Unread('the scene has no world and name');

    const packs = (at: 'measured' | 'now'): { module: string; row: string }[] => {
      const commit = at === 'now' ? ask.now : ask.measuredAt, home = ['--', `src/ux-sim/worlds/packs/${world}/`, `src/ux-sim/worlds/sim-world-${world}.yaml`];
      const r = ask.git(['grep', '-l', '-z', '-F', '-e', id, commit, ...home]);
      if (r.status !== 0 && r.status !== 1) throw new Unread('git grep gave no answer');
      return r.stdout.split('\0').filter(Boolean).map(p => p.slice(commit.length + 1)).flatMap(file => ((parse(text(at, file) ?? '') as { scenarios?: { id?: string; module?: string }[] } | null)?.scenarios ?? [])
        .filter(row => row.id === id && row.module).map(row => ({ module: row.module!, row: JSON.stringify(row) })));
    };
    const here = packs('now'), there = packs('measured');
    if (!here.length) return say('all-again', 'the scene is not on the asked commit', every);
    if (JSON.stringify(here) !== JSON.stringify(there)) return say('all-again', "the scene's own settings changed", every);
    // the scene and every helper of the scenes it goes through
    const seen = [...new Set(here.map(h => h.module))];
    for (let i = 0; i < seen.length; i++) {
      const file = seen[i]!, body = text('now', file);
      if (body === null) return say('all-again', `the scene's file is gone: ${file}`, every);
      if (touched.has(file)) return say('all-again', `the scene changed: ${file}`, every);
      for (const m of body.matchAll(IMPORTS)) {
        const stem = new URL(m[2]!, `file:///${file}`).pathname.slice(1), base = stem.replace(/\.[cm]?jsx?$/, '');
        if (!stem.startsWith('src/ux-sim/')) continue;
        const found = [stem, `${base}.ts`, `${base}.tsx`, `${base}.mts`, `${stem}/index.ts`].filter(p => /\.\w+$/.test(p)).find(p => text('now', p) !== null);
        if (!found) throw new Unread(`a scene import has no file: ${file} -> ${m[2]}`);
        if (!seen.includes(found)) seen.push(found);
      }
    }
    if ([...touched].every(f => SPOKEN.test(f))) return say('stands', 'only documents changed since');
    if (ask.kind === 'scene-run') {
      const s = rules.scene?.(ask, view) ?? { ok: false, why: 'the product changed since' };
      return s.ok ? say('stands', s.why) : say('all-again', s.why);
    }
    const fallen = parts.map(p => ({ id: p.id, ...(rules.undo?.(ask, p, view) ?? { ok: false, why: 'the product changed since' }) })).filter(p => !p.ok);
    if (!fallen.length) return say('stands', 'every part stands');
    return say(fallen.length < parts.length ? 'part-again' : 'all-again', fallen[0]!.why, fallen.map(p => p.id));
  } catch (e) {
    return say('unread', e instanceof Unread ? e.message : `could not be read: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}`, every);
  }
}
