import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scenarios, simWorldScenarios } from './office-helpdesk.js';
import { runHelpdesk } from '../../../office-helpdesk/entry.js';
import { parseHelpdeskRecipe } from '../../../office-helpdesk/recipe.js';
import { signRecipeBody } from '../../../browser-shared/recipe-signing.js';

async function isolated(fn: (root: string) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), 'helpdesk-'));
  try { await fn(root); } finally { rmSync(root, { recursive: true, force: true }); }
}
const expectations = JSON.parse(readFileSync(join(import.meta.dir, '../../worlds/expect/desktop/office-helpdesk.json'), 'utf8'));
for (const scene of simWorldScenarios) test(scene.id, () => isolated(async universeRoot => {
  expect(expectations.entries[`desktop/${scene.id}`].expect).toBe('green');
  expect(await scene.run({ universeRoot, recorder: { event() {} } } as never)).toEqual({ ok: true });
}));
test('repair switched off makes the same happy scene RED', () => isolated(async universeRoot => {
  expect((await scenarios(false)[0]!.run({ universeRoot, recorder: { event() {} } } as never)).ok).toBe(false);
}));
test('signed seeds validate; absent adapter pauses; unknown input never calls the job', () => isolated(async root => {
  const seeds = JSON.parse(readFileSync(join(import.meta.dir, '../../../../test/fixtures/office-helpdesk/seeds.json'), 'utf8'));
  const dir = join(root, 'recipes', 'office'); mkdirSync(dir, { recursive: true });
  for (const body of seeds) {
    const envelope = { body, sig: signRecipeBody(body, 'fixture-key') };
    expect(parseHelpdeskRecipe(envelope, 'fixture-key')).toEqual(body);
    writeFileSync(join(dir, body.name + '.json'), JSON.stringify(envelope));
  }
  const request = { symptom: 'Network adapter is not working', targetHandle: 'handle:synthetic-target' };
  expect(await runHelpdesk(request, { root, signingKey: 'fixture-key' })).toMatchObject({ status: 'paused', reason: 'needs-OFFICE-FANOUT-JOB' });
  let calls = 0;
  const job = { async run() { calls++; return { status: 'done' as const }; } };
  expect(await runHelpdesk({ ...request, symptom: 'Unknown' }, { root, signingKey: 'fixture-key', job })).toMatchObject({ status: 'diagnosis' });
  expect(calls).toBe(0);
}));
test('network recipe runs the declared operations; stop after diagnosis prevents repair', () => isolated(async root => {
  const body = JSON.parse(readFileSync(join(import.meta.dir, '../../../../test/fixtures/office-helpdesk/seeds.json'), 'utf8'))[1];
  const dir = join(root, 'recipes', 'office'); mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'network.json'), JSON.stringify({ body, sig: signRecipeBody(body, 'fixture-key') }));
  const request = { symptom: body.symptoms[0], targetHandle: 'handle:synthetic-target' };
  const operations: string[] = [];
  const result = await runHelpdesk(request, { root, signingKey: 'fixture-key', job: { async run(_target, step) {
    operations.push(step.operation);
    return { status: 'done', cim: true, eventLog: true, finding: 'adapter-unresponsive', observed: 'network-ready', captureHandle: 'handle:network-capture' };
  } } });
  expect(result.status).toBe('done');
  expect(operations).toEqual(['cim-event-log', 'network-adapter-reset', 'skydive']);
  const controller = new AbortController(); let calls = 0;
  expect(await runHelpdesk(request, { root, signingKey: 'fixture-key', signal: controller.signal, job: { async run() {
    calls++; controller.abort(); return { status: 'done', cim: true, eventLog: true, finding: 'adapter-unresponsive' };
  } } })).toMatchObject({ status: 'paused', reason: 'stopped' });
  expect(calls).toBe(1);
}));
