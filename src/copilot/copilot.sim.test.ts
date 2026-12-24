// COPILOT-GOAL-CONDUCTOR · COPILOT-MIXED-CLI-PARITY — focused tests: pure verbs against the shipped policy (literals) ⊕ the two
// scenes (the real graph file over the real handlers with fake bodies · src/ux-sim/sim-world/copilot/).
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios as toDone } from '../ux-sim/sim-world/copilot/copilot-goal-to-done.js';
import { simWorldScenarios as parity } from '../ux-sim/sim-world/copilot/copilot-mixed-parity.js';
import type { SimWorldScenarioContext } from '../ux-sim/sim-world/types.js';
import { CopilotEventLog, copilotEventProblems, readCopilotEvents } from './events.js';
import { assignParts, diffSnapshots, ignoredPath, loadCopilotPolicy, parityVerdict, parseClarified, parsePlan, planProblems, programHere } from './goal.js';
import { asksOf, runCheck, type CopilotPorts } from './graph.js';
import { folderReadText, folderSnapshot } from './folder.js';
import { writeFileSync } from 'node:fs';

const policy = loadCopilotPolicy();

test('homepage file check rejects a frame and accepts a real page', async () => {
  const root = mkdtempSync(join(tmpdir(), 'homepage-check-'));
  try {
    const ports = { policy, snapshot: (dir: string) => folderSnapshot(dir, policy), readText: folderReadText } as CopilotPorts;
    const check = { id: 'page', kind: 'file', path: 'index.html' } as const;
    writeFileSync(join(root, 'index.html'), '<h1>Site</h1><textarea></textarea>');
    expect((await runCheck(check, root, ports, 'Make me a homepage')).ok).toBe(false);
    writeFileSync(join(root, 'index.html'), '<h1>Our bakery</h1><p>Fresh bread is baked every morning with locally grown ingredients for our neighborhood.</p><p>Visit us Monday through Saturday for bread, pastries, and coffee.</p>');
    expect((await runCheck(check, root, ports, 'Make me a homepage')).ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

describe('copilot verbs', () => {
  test('clarify: checks parsed · ids deduped · a path leaving the folder is refused · no check and no question is refused', () => {
    const ok = parseClarified('```json\n{"deliverable":"r","doneWhen":[{"id":"c1","kind":"file","path":"r.md","contains":"T"},{"id":"c1","kind":"command","argv":["true"]},{"kind":"judge","question":"q?","paths":["r.md"]},{"kind":"bogus"}],"questions":[]}\n```', policy);
    expect('error' in ok ? ok.error : ok.doneWhen.map((c) => `${c.id}:${c.kind}`)).toEqual(['c1:file', 'c1x:command', 'c3:judge']);
    expect(parseClarified('{"doneWhen":[{"id":"c1","kind":"file","path":"../x"}]}', policy)).toEqual({ error: 'a done-when path leaves the folder' });
    expect(parseClarified('{"doneWhen":[],"questions":[]}', policy)).toEqual({ error: 'done-when has 0 checks (< 1)' });
    expect(parseClarified('no json', policy)).toEqual({ error: 'clarify answer is not a JSON object' });
  });

  test('a command check whose program is not on this computer is left out while another check remains', () => {
    const answer = JSON.stringify({ deliverable: 'page', doneWhen: [
      { id: 'c1', kind: 'file', path: 'index.html', contains: '<html' },
      { id: 'c2', kind: 'command', argv: ['python3', '-c', 'print(1)'], expectExit: 0 }] });
    const kinds = (here: boolean, text = answer) => { const c = parseClarified(text, policy, () => here); return 'error' in c ? c.error : c.doneWhen.map((x) => x.kind); };
    expect(kinds(false)).toEqual(['file']);
    expect(kinds(true)).toEqual(['file', 'command']);
    expect(kinds(false, '{"doneWhen":[{"id":"c1","kind":"command","argv":["python3","-V"]}]}')).toEqual(['command']);
    // Windows: the Store placeholder answers for python and runs nothing
    expect(programHere('python', () => 'C:\\Users\\a\\AppData\\Local\\Microsoft\\WindowsApps\\python.exe')).toBe(false);
    expect(programHere('python', () => 'C:\\Python313\\python.exe')).toBe(true);
    expect(programHere('python3', () => null)).toBe(false);
    expect(programHere('./check.sh', () => null)).toBe(true);
  });

  test('plan: waves by depends_on · a cycle · an unowned check · a check with two parts are problems', () => {
    const checks = [{ id: 'c1', kind: 'file', path: 'a' }, { id: 'c2', kind: 'file', path: 'b' }] as const;
    const parts = parsePlan('{"parts":[{"id":"p2","kind":"doc","brief":"b","dependsOn":["p1"],"checks":["c2"]},{"id":"p1","kind":"code","brief":"a","checks":["c1"]}]}');
    if ('error' in parts) throw new Error(parts.error);
    expect(planProblems(parts, checks, policy)).toEqual({ problems: [], waves: [['p1'], ['p2']] });
    const cyc = parsePlan('{"parts":[{"id":"a","kind":"doc","brief":"x","dependsOn":["b"],"checks":["c1","c2"]},{"id":"b","kind":"doc","brief":"y","dependsOn":["a"],"checks":["c1"]}]}');
    if ('error' in cyc) throw new Error(cyc.error);
    expect(planProblems(cyc, checks, policy).problems).toEqual(['check c1 has two parts (a · b)', 'dependency cycle among a, b']);
    expect(planProblems([], checks, policy).problems).toEqual(['no parts', 'check c1 has no part', 'check c2 has no part']);
  });

  test('assign: supply × fit × load · floor · exhausted body skipped · nothing left = unassigned', () => {
    const parts = [{ id: 'p1', title: '', kind: 'code', brief: 'x', dependsOn: [], checks: [] }, { id: 'p2', title: '', kind: 'doc', brief: 'y', dependsOn: [], checks: [] }];
    const mixed = policy.modes.mixed!;
    const a = assignParts(parts, mixed, { codex: 90, claude: 80, agy: 85 }, policy, [], {});
    expect(a.assigned.map((x) => `${x.part}:${x.body}`)).toEqual(['p1:codex', 'p2:claude']);
    const floor = assignParts(parts.slice(0, 1), mixed, { codex: 5, claude: 80, agy: 85 }, policy, [], {});
    expect(floor.assigned.map((x) => x.body)).toEqual(['claude']);
    const ex = assignParts(parts.slice(0, 1), ['codex'], { codex: 90 }, policy, [], { p1: ['codex'] });
    expect(ex.assigned).toEqual([]);
    expect(ex.unassigned[0]?.part).toBe('p1');
    // measured outcomes blend in after min_samples rows: codex failed code 3× → claude wins
    const bad = Array.from({ length: 3 }, () => ({ body: 'codex' as const, kind: 'code', ok: false }));
    expect(assignParts(parts.slice(0, 1), mixed, { codex: 90, claude: 80, agy: 85 }, policy, bad, {}).assigned[0]?.body).toBe('claude');
  });

  test('receipt diff · ignore · asks · parity', () => {
    expect(diffSnapshots({ a: { bytes: 1, sha256: 'x' }, b: { bytes: 1, sha256: 'y' } }, { a: { bytes: 1, sha256: 'z' }, c: { bytes: 2, sha256: 'w' } }))
      .toEqual({ added: ['c'], changed: ['a'], removed: ['b'] });
    expect([ignoredPath('.git/HEAD', policy.drive.ignore), ignoredPath('x/node_modules/y', policy.drive.ignore), ignoredPath('report.md', policy.drive.ignore)]).toEqual([true, true, false]);
    expect(asksOf('done\nQUESTION: which date?\nquestion: which product?')).toEqual(['which date?', 'which product?']);
    const e = { goals: 3, passed: 3, turns: 10, humanAsks: 0 };
    expect(parityVerdict(e, { ...e, turns: 16 }, policy).reasons).toEqual(['mixed turns 16 > 1.5× elanous 10']);
    expect(parityVerdict(e, { ...e, humanAsks: 1 }, policy).ok).toBe(false);
  });

  test('event log: seq continues across reopen · every event passes the schema · bad lines are skipped', () => {
    const dir = mkdtempSync(join(tmpdir(), 'copilot-events-'));
    try {
      const path = join(dir, 'events.jsonl');
      new CopilotEventLog('r1', path).emit({ type: 'goal', goal: 'g', workdir: dir, git: false, mode: 'auto' });
      const second = new CopilotEventLog('r1', path).emit({ type: 'done', verdict: 'done', rounds: 1, turns: 1, humanAsks: 0, artifacts: [], reason: 'x' });
      expect(second.seq).toBe(2);
      const events = readCopilotEvents(path);
      expect(events.map((x) => x.type)).toEqual(['goal', 'done']);
      expect(events.flatMap(copilotEventProblems)).toEqual([]);
      expect(copilotEventProblems({ v: 1, seq: 1, at: 'x', run: 'r', type: 'plan' })).toEqual(['at', 'plan.round', 'plan.parts']);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('copilot scenes', () => {
  const ctxFor = (root: string): SimWorldScenarioContext => ({
    universeRoot: root, random: () => 0.5, device: () => { throw new Error('no devices'); },
    recorder: { event: () => undefined },
  } as unknown as SimWorldScenarioContext);
  for (const scene of [...toDone, ...parity]) {
    test(scene.id, async () => {
      const root = mkdtempSync(join(tmpdir(), `copilot-${scene.id}-`));
      try { expect(await scene.run(ctxFor(root))).toEqual({ ok: true }); } finally { rmSync(root, { recursive: true, force: true }); }
    }, 60_000);
  }
});
