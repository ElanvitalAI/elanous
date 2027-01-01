// AGY-MISSION-DIRECTIVE-PROMPT-1 — regression: the agy mission prompt contract
// (mission-out.ts renderAgyMissionPrompt + runMissionOutWorker wiring).
// Parent cell AGY-MISSION-DIRECTIVE-PROMPT landed in #43290: the agy hand
// receives one leading directive and submits via the output file — one line,
// one completion method, no post-completion self-checking.
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMissionOutStore, runMissionOutWorker } from './mission-out.js';
import { testMissionClaim } from './test-mission-claim.js';

const TASK = 'Report the result of 2 + 2.';
const OUTPUT = 'out.txt';

const root = mkdtempSync(join(tmpdir(), 'agy-directive-'));
afterAll(() => { rmSync(root, { recursive: true, force: true }); });

/** The prompt the agy hand actually receives: a scripted runAgent captures the
 *  full worker prompt (base prompt wiring included) and completes the mission
 *  so the worker exits normally. Captured ONCE — the contract is one prompt. */
let captured = '';
const captureAgyPrompt = (async () => {
  const store = createMissionOutStore(root);
  const record = store.create({
    agent: 'agy', cwd: root, prompt: TASK, outputPath: join(root, OUTPUT),
    targetOutputPath: join(root, 'target.txt'),
  });
  await runMissionOutWorker(root, record.missionId, async (rec, prompt) => {
    captured = prompt;
    await import('node:fs').then((fs) => fs.writeFileSync(rec.outputPath, '4', 'utf8'));
    return { code: 0 };
  }, testMissionClaim);
  return record;
})();
const getPrompt = async (): Promise<string> => { await captureAgyPrompt; return captured; };

describe('AGY-MISSION-DIRECTIVE-PROMPT-1: one directive and one completion method', () => {
  test('the mission prompt starts with a one-line Directive naming the output file, then the task', async () => {
    const prompt = await getPrompt();
    const firstLine = prompt.split('\n')[0]!;
    expect(firstLine.startsWith('Directive:')).toBe(true);
    // one line: the directive is a single line, the task follows after a blank line
    const rest = prompt.slice(firstLine.length);
    expect(rest.startsWith('\n\n')).toBe(true);
    expect(rest.trim()).toBe(TASK);
    // the directive names exactly the output file (JSON-quoted path)
    expect(firstLine).toContain(JSON.stringify(join(root, 'out.txt')));
  });

  test('the prompt specifies exactly one completion method: write the output file, then end the turn — no --done, no status check, no self-checking', async () => {
    const prompt = await getPrompt();
    // exactly one completion instruction: the directive line itself
    const directiveLine = prompt.split('\n')[0]!;
    const methods = /write your final answer|mission reply|--done|mission status|check (that )?(the )?(result|answer|output)|verify/gi;
    const matches = [...prompt.matchAll(methods)].map((m) => m[0]);
    // the single method: "write your final answer" appears once, in the directive line only
    const writes = matches.filter((m) => m.toLowerCase().startsWith('write'));
    expect(writes).toEqual(['write your final answer']);
    // no other completion/self-checking surface anywhere in the prompt
    const forbidden = ['mission reply', '--done', 'mission status', 'check the', 'check that', 'verify'];
    for (const word of forbidden) expect(prompt.toLowerCase()).not.toContain(word.toLowerCase());
    // the directive ends the turn immediately — no post-completion step
    expect(directiveLine.endsWith('end the turn immediately.')).toBe(true);
  });
});
