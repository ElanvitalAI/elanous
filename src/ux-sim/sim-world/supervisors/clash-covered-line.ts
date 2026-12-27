import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { GitWorld } from '../../../kit/smart-merge/fixture.js';
import { clashSolver } from './clash-line-takes-all.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const file = (snap: string, line: string) => `${snap}const yamlFiles = (p: string): string[] => [p];\nexport function walk(entry: { name: string; isDirectory(): boolean }, path: string): string[] {\n${line}  return [];\n}\n`;
const SNAP = "export const isRunSnapshotDir = (n: string): boolean => n.endsWith('.json.graph');\n";
// the lines of #57513, as they stood in src/self-implement/graph-unit-resolver.ts
const BASE = '  if (entry.isDirectory()) return yamlFiles(path);\n';
const OWN = "  if (entry.isDirectory()) return entry.name === 'graph-runs' || entry.name.endsWith('.json.graph') ? [] : yamlFiles(path);\n", MAIN = '  if (entry.isDirectory()) return isRunSnapshotDir(entry.name) ? [] : yamlFiles(path);\n';
const JOINED = "  if (entry.isDirectory()) return entry.name === 'graph-runs' || isRunSnapshotDir(entry.name) ? [] : yamlFiles(path);\n";
const TEST = "import { expect, test } from 'bun:test';\nimport { walk } from './walk';\n\nconst dir = (name: string) => ({ name, isDirectory: () => true });\ntest('run folders are skipped', () => {\n  expect(walk(dir('graph-runs'), 'p')).toEqual([]);\n  expect(walk(dir('a.json.graph'), 'p')).toEqual([]);\n  expect(walk(dir('x'), 'p')).toEqual(['p']);\n});\n";

/** 12-26 #57513: both sides rewrote one line for one purpose. The joined line was refused for the line it does not keep word for word, the answer
 *  with both lines for the line that can never run, six times over. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLASH-COVERED-LINE', title: 'When keeping both lines is dead code and joining them loses a line word for word, another brain says once whether the joined line does all the lost one did',
  async run(ctx) {
    const state = join(ctx.universeRoot, `covered-${ctx.seed}`), worlds: GitWorld[] = [];
    const say = (backend: string, text: string) => new Response([{ admitted: { backend } }, { event: { type: 'text', delta: text } }, { done: true }].map(f => JSON.stringify(f)).join('\n') + '\n', { headers: { 'content-type': 'application/x-ndjson' } });
    type Told = { result?: { outcome: string; cls?: string; detail?: string }; receipt?: { mainPatch: string; resolutions: { path: string; type: string; gone?: string[]; covered?: string }[] } };
    /** One clash with its own relay: `answers` are the solver's files in order (the last one again after that), `covers` is the other brain's word. */
    const solveWith = async (n: number, answers: string[], covers: string) => {
      const seen = { solver: [] as string[], covered: [] as string[] };
      const relay = Bun.serve({ port: 0, hostname: '127.0.0.1', async fetch(req) { // not-policy: any free port
        const raw = await req.text(), { backend } = JSON.parse(raw) as { backend: string };
        if (/does the merged file still do everything that line did/u.test(raw)) { seen.covered.push(backend); return say(backend, covers); }
        if (/You decide one thing/u.test(raw)) { // the reader: both lines in the merged file = the second can never run
          const merged = raw.split('--- the merged file against main')[1] ?? '';
          return say(backend, /entry\.name\.endsWith/u.test(merged) && /isRunSnapshotDir\(entry\.name\) \? \[\]/u.test(merged) ? 'LOST: the ending is tested twice; `isRunSnapshotDir(entry.name)` can no longer affect the result' : 'KEPT');
        }
        seen.solver.push(backend);
        return say(backend, answers[Math.min(seen.solver.length, answers.length) - 1]!);
      } });
      try {
        const out = await clashSolver(state, relay.port!, worlds)(n, { 'src/walk.ts': file('', BASE) }, { 'src/walk.ts': file('', OWN), 'src/walk.test.ts': TEST }, { 'src/walk.ts': file(SNAP, MAIN) }) as Told;
        return { out, seen };
      } finally { relay.stop(true); }
    };
    try {
      const why = (t: Told): string => [t.result?.cls, String(t.result?.detail).slice(0, 700)].join(': '); // not-policy: length of a failure text
      mkdirSync(state, { recursive: true });
      // the first answer says the ending twice (as door did on 12-26): every word of both sides is there, and main's function can no longer change the result
      const BOTH = file(SNAP, JOINED.replace(' || isRunSnapshotDir', " || entry.name.endsWith('.json.graph') || isRunSnapshotDir")), ONE = file(SNAP, JOINED);
      // the reader refuses «both lines», then the joined line is refused for the branch's line: the other brain says the joined line covers it
      const yes = await solveWith(1, [BOTH, ONE], "COVERS `entry.name === 'graph-runs' || isRunSnapshotDir(entry.name)` tests both names");
      assert.equal(yes.out.result?.outcome, 'merged', why(yes.out));
      assert.equal(yes.seen.covered.length, 1, 'asked once');
      assert.notEqual(yes.seen.covered[0], yes.seen.solver.at(-1), 'and of another brain than the one that wrote the answer');
      const row = yes.out.receipt!.resolutions.find(r => r.path === 'src/walk.ts');
      assert.deepEqual([row?.gone, /isRunSnapshotDir\(entry\.name\)/u.test(row?.covered ?? '')], [[OWN.trim()], true], `the line and the reason stand in the receipt: ${JSON.stringify(row)}`);
      assert.match(yes.out.receipt!.mainPatch, /^\+ {2}if \(entry\.isDirectory\(\)\) return entry\.name === 'graph-runs' \|\| isRunSnapshotDir\(entry\.name\) \? \[\] : yamlFiles\(path\);$/mu);

      // the other brain finds something missing: it ends at once with both sides named, no four more answers
      const no = await solveWith(2, [BOTH, ONE], "MISSING the folder 'graph-runs' is no longer skipped");
      assert.notEqual(no.out.result?.outcome, 'merged');
      assert.equal(no.out.result?.cls, 'branch-edits-what-main-removed', why(no.out));
      assert.match(no.out.result?.detail ?? '', /cannot stand next to main's lines.*something is missing \(the folder 'graph-runs' is no longer skipped\)/su);
      assert.deepEqual([no.seen.solver.length, no.seen.covered.length], [2, 1], 'two answers, one question, then the end');

      // no reader has refused anything: a lost line is a lost line, and nobody is asked to excuse it
      const plain = await solveWith(3, [ONE], 'COVERS anything');
      assert.notEqual(plain.out.result?.outcome, 'merged', 'a line lost without the contradiction is refused as before');
      assert.equal(plain.seen.covered.length, 0, 'the way out opens only between two opposite refusals');
      ctx.recorder.event('clash-covered-line', { pushed: 1, ended: 1, refusedAsBefore: 1 }); // not-policy: the fixtures above
      return { ok: true };
    } catch (e) { return simWorldFailure(String(e)); }
    finally { for (const w of worlds) w.dispose(); }
  },
}];
