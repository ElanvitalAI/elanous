import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseWorldPolicy } from '../../browser-world/policy.js';
import { StepLedger } from '../../browser-world/receipts.js';
import { catalogRoute, loadLlmCatalog } from '../../kit/resource-facts/llm-catalog.js';
import { runBrowserAction } from '../../tool-runtime/browser-contract-runtimes.js';
import { estimateBrowserStepUsd, type BrowserBrainPorts } from './browser-router-step.js';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { force: true, recursive: true }); });

function scene(unavailable: BrowserBrainPorts['unavailable'] = async () => null, snapshot = 'heading "Sample quotes"\ntext "Option A: $5. Option B: $9."\ntextbox "Name"') {
  const dir = mkdtempSync(join(tmpdir(), 'browser-router-'));
  dirs.push(dir);
  const calls: Array<{ route: string; input: number; output: number }> = [];
  const bodies: string[] = [];
  const policy = parseWorldPolicy();
  const contract = {
    async act(req: { action: string; body?: string }) {
      bodies.push(req.action);
      return { ok: true, body: req.body ?? 'desktop', title: 'Sample quotes', url: 'https://example.test',
        snapshot };
    },
  };
  const brains: BrowserBrainPorts = {
    unavailable,
    async answer(route, messages, output) {
      calls.push({ route: route.name, input: policy.browserModelFramingTokens + messages.reduce((sum, m) => sum + Buffer.byteLength(String(m.content)), 0), output });
      return 'Sample answer';
    },
  };
  return {
    calls, bodies, ledger: new StepLedger(dir, policy),
    run: (action: string, goal = 'Extract the quoted price') => runBrowserAction(contract, { action, body: 'desktop' }, { goal }, brains, () => dir),
  };
}

test('six browser steps use budget reads and a subscription judgement with a lower estimated total', async () => {
  const s = scene(async route => route.name === 'glm-flash' ? 'Subscription unavailable.' : null);
  for (const [action, goal] of [
    ['snapshot', 'Read the first quote'], ['read-snapshot', 'Read the second quote'],
    ['read-snapshot', 'Find the name field'], ['judge-page', 'Which quote better meets a $6 limit?'],
    ['draft-form', 'Use the name Sam'], ['read-snapshot', 'Confirm the quoted amounts'],
  ]) {
    expect(await s.run(action!, goal)).toMatchObject({ ok: true, output: 'Sample answer' });
  }
  expect(s.bodies).toEqual(Array.from({ length: 6 }, () => 'snapshot'));
  const routes = ['or-glm-flash', 'or-glm-flash', 'or-glm-flash', 'gemini-acp', 'or-glm-flash', 'or-glm-flash'];
  expect(s.calls.map(c => c.route)).toEqual(routes);
  const receipts = s.ledger.list().reverse();
  expect(receipts.map(r => 'id' in r.brain! && r.brain.id)).toEqual(routes);
  expect(receipts[3]?.brainRouting?.estimatedUsd).toBe(0);
  const catalog = loadLlmCatalog();
  const price = catalog.models.find(m => m.id === catalogRoute('or-hydrogen', catalog).model)!.price!;
  const singleModel = s.calls.reduce((sum, call) => sum + estimateBrowserStepUsd(price, call.input, call.output), 0);
  const routed = receipts.reduce((sum, r) => sum + r.brainRouting!.estimatedUsd, 0);
  const budgetPrice = catalog.models.find(m => m.id === catalogRoute('or-glm-flash', catalog).model)!.price!;
  const budgetCalls = s.calls.filter(call => call.route === 'or-glm-flash');
  expect(routed).toBe(budgetCalls.reduce((sum, call) => sum + estimateBrowserStepUsd(budgetPrice, call.input, call.output), 0));
  expect(routed).toBeLessThan(singleModel);
});

test('unavailable ACP falls through with a reason on the stored receipt', async () => {
  const s = scene(async route => route.channel === 'acp' ? 'Subscription unavailable.' : null);
  expect(await s.run('judge-page')).toMatchObject({ ok: true });
  expect(s.ledger.list()[0]?.brain).toMatchObject({ id: 'or-hydrogen', why: 'gemini-acp: Subscription unavailable.' });
});

test('a step fails explicitly when all configured brains are unavailable', async () => {
  const s = scene(async () => 'Offline.');
  expect(await s.run('judge-page')).toMatchObject({ ok: false, code: 'no-brain' });
  expect(s.calls).toEqual([]);
  expect(s.ledger.list()[0]).toMatchObject({ status: 'failed', brain: { refused: 'gemini-acp: Offline. · or-hydrogen: Offline.' } });
});

test('budget refuses a priced route before contacting it', async () => {
  const s = scene(async () => 'Offline.', '공'.repeat(parseWorldPolicy().context.pageMaxChars));
  expect(await s.run('judge-page')).toMatchObject({ ok: false, code: 'no-brain' });
  expect(s.ledger.list()[0]?.brainRouting?.skipped).toContainEqual({
    id: 'or-hydrogen', why: 'Route is inactive, unpriced, or above the step budget.',
  });
  expect(s.calls).toEqual([]);
});
