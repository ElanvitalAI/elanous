import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { GitWorld } from '../../../kit/smart-merge/fixture.js';
import { loadSmartMergeGraphPolicy } from '../../../land-graph/smart-merge/live.js';
import { serverBrains } from '../../../land-graph/smart-merge/server-brains.js';
import { clashSolver } from './clash-line-takes-all.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// the clash of CLASH-COVERED-LINE (#57513): both sides rewrote one line, so the joined line must be excused by a reader
const file = (snap: string, line: string) => `${snap}const yamlFiles = (p: string): string[] => [p];\nexport function walk(entry: { name: string; isDirectory(): boolean }, path: string): string[] {\n${line}  return [];\n}\n`;
const SNAP = "export const isRunSnapshotDir = (n: string): boolean => n.endsWith('.json.graph');\n";
const BASE = '  if (entry.isDirectory()) return yamlFiles(path);\n';
const OWN = "  if (entry.isDirectory()) return entry.name === 'graph-runs' || entry.name.endsWith('.json.graph') ? [] : yamlFiles(path);\n", MAIN = '  if (entry.isDirectory()) return isRunSnapshotDir(entry.name) ? [] : yamlFiles(path);\n';
const JOINED = "  if (entry.isDirectory()) return entry.name === 'graph-runs' || isRunSnapshotDir(entry.name) ? [] : yamlFiles(path);\n";
const TEST = "import { expect, test } from 'bun:test';\nimport { walk } from './walk';\n\nconst dir = (name: string) => ({ name, isDirectory: () => true });\ntest('run folders are skipped', () => {\n  expect(walk(dir('graph-runs'), 'p')).toEqual([]);\n  expect(walk(dir('a.json.graph'), 'p')).toEqual([]);\n  expect(walk(dir('x'), 'p')).toEqual(['p']);\n});\n";
const SAME = 'in a new conversation, the same as the solver';

/** 12-26 16:52–17:24: the first free brain stood at its cap, the second solved, the reading fell to the second too and the answer was thrown
 *  away as «nobody else could check it» (#49444, #51757; 1 of 20 answers solved). The solver's brain now reads in a new conversation. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLASH-SAME-BRAIN-READS-IN-NEW-TALK', title: 'With no other free brain the brain that solved a clash reads its answer in a new conversation, and the row says who read',
  async run(ctx) {
    const state = join(ctx.universeRoot, `same-brain-${ctx.seed}`), worlds: GitWorld[] = [];
    const policy = loadSmartMergeGraphPolicy(), first = policy.llm.relayBrains[0]!;
    const frames = (list: unknown[]) => new Response(list.map(f => JSON.stringify(f)).join('\n') + '\n', { headers: { 'content-type': 'application/x-ndjson' } });
    const say = (backend: string, text: string) => frames([{ admitted: { backend } }, { event: { type: 'text', delta: text } }, { done: true }]);
    const capped = () => frames([{ error: { code: 'payer-at-cap', retryable: false, status: 429, detail: 'the plan is at its cap' } }]); // not-policy: the relay's own words
    type Told = { result?: { outcome: string; cls?: string; detail?: string }; receipt?: { mainPatch: string }; brains?: string[] };
    /** One clash with its own relay. `away` = the first free backend answers nobody. `covers` = the word about the line that would go. */
    const solveWith = async (n: number, away: boolean, covers: string) => {
      const seen = { solver: [] as string[], covered: [] as string[], coveredAsk: [] as string[] };
      const relay = Bun.serve({ port: 0, hostname: '127.0.0.1', async fetch(req) { // not-policy: any free port
        const raw = await req.text(), { backend } = JSON.parse(raw) as { backend: string };
        if (away && backend === first) return capped();
        if (/does the merged file still do everything that line did/u.test(raw)) { seen.covered.push(backend); seen.coveredAsk.push(raw); return say(backend, covers); }
        if (/Extract only what the quoted LOST explanation/u.test(raw)) return say(backend, JSON.stringify({ side: 'main', input: 'a non-directory entry', instead: 'returns wrong', certainty: 'clear' }));
        if (/Is there an input or state for which the merged file/u.test(raw)) {
          return say(backend, raw.includes("return ['wrong']") ? 'LOST: main; a non-directory entry; returns wrong instead of an empty array' : 'KEPT');
        }
        seen.solver.push(backend);
        const BOTH = file(SNAP, JOINED.replace(' || isRunSnapshotDir', " || entry.name.endsWith('.json.graph') || isRunSnapshotDir")).replace('  return [];', "  return ['wrong'];"), ONE = file(SNAP, JOINED);
        return say(backend, seen.solver.length === 1 ? BOTH : ONE);
      } });
      try {
        const out = await clashSolver(state, relay.port!, worlds)(n, { 'src/walk.ts': file('', BASE) }, { 'src/walk.ts': file('', OWN), 'src/walk.test.ts': TEST }, { 'src/walk.ts': file(SNAP, MAIN) }) as Told;
        return { out, seen };
      } finally { relay.stop(true); }
    };
    const before = process.env.ELANOUS_BRAIN_RELAY_TOKEN;
    try {
      const why = (t: Told): string => [t.result?.cls, String(t.result?.detail).slice(0, 700), JSON.stringify(t.brains)].join(': '); // not-policy: length of a failure text
      mkdirSync(state, { recursive: true });
      const YES = "COVERS `entry.name === 'graph-runs' || isRunSnapshotDir(entry.name)` tests both names";

      // 1. the first free brain is away and the second solved: the second reads in a new conversation, the head is solved, the row says so
      const alone = await solveWith(1, true, YES);
      assert.equal(alone.out.result?.outcome, 'merged', why(alone.out));
      assert.ok(!alone.seen.solver.includes(first), 'the brain that is away solved nothing');
      assert.deepEqual(alone.seen.covered, [alone.seen.solver.at(-1)], 'the question went once, to the brain that wrote the answer');
      assert.ok(alone.out.brains?.some(n => n.includes('read the line that would go') && n.includes(SAME) && n.includes(alone.seen.covered[0]!)), `the row names the reader and says it is the solver's: ${JSON.stringify(alone.out.brains)}`);
      assert.ok(!/"role"\s*:\s*"assistant"/u.test(alone.seen.coveredAsk[0]!), 'the reading is a new conversation: no earlier answer turn is in it');
      assert.match(alone.seen.coveredAsk[0]!, /--- the pull request's change \(base to branch\)/u, 'it holds the lines and both sides');

      // 2. the new conversation says no: refused as any reader's no
      const no = await solveWith(2, true, "MISSING the folder 'graph-runs' is no longer skipped");
      assert.notEqual(no.out.result?.outcome, 'merged');
      assert.equal(no.out.result?.cls, 'branch-edits-what-main-removed', why(no.out));

      // 3. the other free brain is alive: it reads, and nothing says «the same as the solver» about that line
      const two = await solveWith(3, false, YES);
      assert.equal(two.out.result?.outcome, 'merged', why(two.out));
      assert.notEqual(two.seen.covered[0], two.seen.solver.at(-1), 'another brain than the one that wrote the answer');
      assert.ok(!two.out.brains?.some(n => n.includes('read the line that would go') && n.includes(SAME)), JSON.stringify(two.out.brains));
      assert.ok(two.out.brains?.some(n => n.includes(`${two.seen.covered[0]} read the line that would go`)), `the reader is named: ${JSON.stringify(two.out.brains)}`);

      // 4. a guarded file keeps every line, with the other brain away too: nobody is asked; and the lost-lines reader takes the same road
      process.env.ELANOUS_BRAIN_RELAY_TOKEN = 'key';
      const asked: string[] = [];
      const relay = Bun.serve({ port: 0, hostname: '127.0.0.1', async fetch(req) { // not-policy: any free port
        const { backend } = await req.json() as { backend: string }; asked.push(backend);
        return backend === first ? capped() : say(backend, '1 STANDS line 3');
      } });
      try {
        const b = serverBrains(policy, undefined, { ELANOUS_BRAIN_RELAY_URL: `http://127.0.0.1:${relay.port}` });
        const o = (path: string) => ({ path, solver: policy.llm.brains[1]!, own: '@@ -1,1 +1,1 @@\n-a\n+b\n', main: '', solved: '' });
        assert.match(String(await b.namedLines(o('src/vault/secrets.ts'), ['// one'])), /a guarded file keeps every line/u);
        assert.deepEqual(await b.coveredLine(o('src/vault/secrets.ts'), 'const a = 1;', 'dead'), { ok: false, why: 'a guarded file keeps every line' });
        assert.deepEqual(asked, [], 'a guarded file is shown to no reader');
        assert.equal(await b.namedLines(o('src/a.ts'), ['// one']), null, 'the lost lines of an ordinary file are read by the solver\'s brain when the other is away');
        assert.deepEqual(asked, [first, policy.llm.relayBrains[1]!], 'the other brain is asked first, then the solver\'s own');
        assert.ok(b.notes().some(n => n.includes('read the lost lines') && n.includes(SAME)), JSON.stringify(b.notes()));
      } finally { relay.stop(true); }
      ctx.recorder.event('clash-same-brain-reads-in-new-talk', { solved: 2, refused: 1, guarded: 1 }); // not-policy: the fixtures above
      return { ok: true };
    } catch (e) { return simWorldFailure(String(e)); }
    finally { if (before === undefined) delete process.env.ELANOUS_BRAIN_RELAY_TOKEN; else process.env.ELANOUS_BRAIN_RELAY_TOKEN = before; for (const w of worlds) w.dispose(); }
  },
}];
