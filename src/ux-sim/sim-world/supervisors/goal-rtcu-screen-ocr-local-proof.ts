import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import sharp from 'sharp';
import { parse } from 'yaml';
import { registerBrowserAnnotateCommand } from '../../../cli/browser-annotate-cli.js';
import { runScenario, type ScenarioTransport } from '../../../land-graph/win-scenario-runner.js';
import { winPolicy, winStore } from '../../../land-graph/win-real-machine.js';
import { LLMVisionProvider } from '../../../ocr/llm-vision.js';
import { TesseractProvider } from '../../../ocr/tesseract.js';
import { runVisionScreenQuery } from '../../../voice/vision-screen-query.js';
import type { ScreenOcrReader, ScreenOcrRow } from '../../../rtcu/screen-ocr-local.js';
import type { SimWorldScenario } from '../types.js';

// Synthetic recognizer events enter the registered provider's real run() method.
// No subprocess is introduced: setsid/double-fork/sync-busy/reaper/windows/inherited-fd are n/a.
export async function exerciseScreenOcr(includeBusyInTable = false) {
  const image = Buffer.from('synthetic-screen-frame');
  let visionCalls = 0;
  const table: { case: string; baseline: number; visionCalls: number; avoided: number; ocr: ScreenOcrRow }[] = [];
  const cases = [
    { name: 'clear', text: 'Save\nCancel', confidence: 96, status: 'accepted', calls: 0 },
    { name: 'uncertain', text: 'Save', confidence: 24, status: 'low-confidence', calls: 1 },
    { name: 'empty', text: ' \n ', confidence: 99, status: 'empty', calls: 1 },
    { name: 'missing-confidence', text: 'Save', confidence: undefined, status: 'low-confidence', calls: 1 },
    { name: 'invalid-confidence', text: 'Save', confidence: 101, status: 'low-confidence', calls: 1 },
  ];
  for (const c of cases) {
    const local = new TesseractProvider({ recognize: async bytes => {
      assert.deepEqual(bytes, image);
      return { text: c.text, confidence: c.confidence };
    } });
    const before = visionCalls;
    const provider = new LLMVisionProvider({ localOcr: input => local.run(input), llm: async () => {
      visionCalls++; return 'Vision text';
    } });
    const result = await provider.run({ file: image, filename: 'screen.png', mimeType: 'image/png', preferredOutput: 'text' });
    assert.equal(result.ok, true);
    if (!result.ok) throw new Error('OCR failed');
    assert.equal(visionCalls - before, c.calls);
    assert.equal(result.text, c.calls ? 'Vision text' : 'Save\nCancel');
    assert.deepEqual(result.raw.ocr, { status: c.status, rows: c.name === 'empty' ? 0 : c.name === 'clear' ? 2 : 1,
      ...(c.confidence !== undefined && c.confidence <= 100 ? { confidence: c.confidence } : {}),
      visionCalls: c.calls, visionCallsAvoided: 1 - c.calls });
    table.push({ case: c.name, baseline: 1, visionCalls: visionCalls - before, avoided: 1 - c.calls, ocr: result.raw.ocr as ScreenOcrRow });
  }
  const unavailable: ScreenOcrReader = async () => ({ ok: false, provider: 'tesseract', stage: 'unavailable', message: 'missing' });
  for (const [name, read] of [
    ['unavailable', unavailable], ['failed', async () => { throw new Error('broken'); }],
    ['timeout', () => new Promise<never>(() => {})],
  ] as const) {
    let calls = 0;
    const result = await new LLMVisionProvider({ localOcr: read, llm: async () => { calls++; return 'fallback'; } })
      .run({ file: image, filename: 'screen.png', mimeType: 'image/png', preferredOutput: 'text' });
    assert.equal(calls, 1);
    assert.ok(result.ok);
    assert.equal((result.raw.ocr as { status: string }).status, name);
    table.push({ case: name, baseline: 1, visionCalls: calls, avoided: 0, ocr: result.raw.ocr as ScreenOcrRow });
  }
  // Hold the default provider's outside recognizer open, rather than replacing
  // the local reader: the product's own busy guard must handle the overlap.
  const originalRun = TesseractProvider.prototype.run;
  let release!: () => void;
  let started!: () => void;
  const running = new Promise<void>(resolve => { started = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  let reads = 0, busyVisionCalls = 0;
  const heldProvider = new TesseractProvider({ recognize: async bytes => {
    assert.deepEqual(bytes, image);
    reads++;
    started();
    await gate;
    return { text: 'First local text', confidence: 96 };
  } });
  TesseractProvider.prototype.run = function (input) {
    return originalRun.call(heldProvider, input);
  };
  const busyProvider = new LLMVisionProvider({ llm: async () => { busyVisionCalls++; return 'Busy fallback'; } });
  const input = { file: image, filename: 'screen.png', mimeType: 'image/png', preferredOutput: 'text' as const };
  const first = busyProvider.run(input);
  try {
    await running;
    const second = await busyProvider.run(input);
    assert.equal(reads, 1);
    assert.equal(busyVisionCalls, 1);
    assert.ok(second.ok);
    assert.equal(second.text, 'Busy fallback');
    assert.deepEqual(second.raw.ocr, { status: 'busy', rows: 0, visionCalls: 1, visionCallsAvoided: 0 });
    // Preserve the original aggregate contract; the registered scene reports the extra busy case.
    if (includeBusyInTable) table.push({ case: 'busy', baseline: 1, visionCalls: busyVisionCalls, avoided: 0, ocr: second.raw.ocr as ScreenOcrRow });
  } finally {
    release();
    try { await first; } finally { TesseractProvider.prototype.run = originalRun; }
  }
  const firstResult = await first;
  assert.ok(firstResult.ok);
  assert.equal(firstResult.text, 'First local text');
  assert.equal((firstResult.raw.ocr as ScreenOcrRow).status, 'accepted');
  assert.equal(reads, 1);
  assert.equal(busyVisionCalls, 1);
  // Layout/custom-prompt work must never be answered with plain OCR text.
  for (const prompt of [undefined, 'Describe the layout']) {
    let calls = 0;
    const result = await new LLMVisionProvider({ prompt, localOcr: async () => { throw new Error('must not read'); },
      llm: async () => { calls++; return 'layout'; } })
      .run({ file: image, filename: 'screen.png', mimeType: 'image/png', preferredOutput: prompt ? 'text' : 'markdown' });
    assert.ok(result.ok);
    assert.equal((result.raw.ocr as { status: string }).status, 'not-text-request');
    assert.equal(calls, 1);
  }
  let spoken = '', calls = 0;
  const local = new TesseractProvider({ recognize: async () => ({ text: 'Save\nCancel', confidence: 96 }) });
  const voice = await runVisionScreenQuery({ transcript: 'read the screen text' }, {
    resolveFocusedSurface: () => ({ args: {}, surfaceLabel: 'fixture' }),
    dispatchScreenshot: async () => ({ bodyBase64: image.toString('base64') }),
    localOcr: input => local.run(input), visionProvider: async () => { calls++; return 'vision'; },
    speak: async text => { spoken = text; },
  });
  assert.equal(voice.outcome, 'spoken');
  assert.equal(spoken, 'Save\nCancel');
  assert.equal(calls, 0);
  return table;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RTCU-SCREEN-OCR-LOCAL-PROOF',
  title: 'Local screen OCR rows and measured vision-call reduction with fallback',
  async run(ctx) {
    const table = await exerciseScreenOcr(true);
    const totals = { baseline: table.reduce((n, row) => n + row.baseline, 0),
      visionCalls: table.reduce((n, row) => n + row.visionCalls, 0),
      avoided: table.reduce((n, row) => n + row.avoided, 0) };
    assert.deepEqual(totals, { baseline: 9, visionCalls: 8, avoided: 1 });
    ctx.recorder.event('rtcu.screen-ocr.vision-reduction', { table, totals });
    const scenarioRoot = join(ctx.universeRoot, 'scenario-failover-dryrun');
    mkdirSync(scenarioRoot, { recursive: true });
    const head = 'a'.repeat(40);
    const frame = await sharp({ create: { width: 2, height: 2, channels: 3, background: 'white' } }).png().toBuffer();
    const sha256 = createHash('sha256').update(frame).digest('hex');
    const rows = [
      { id: 'install', result: 'pass', install: { rc: 0, dir: true, key: true, fresh: true, busy: false, ms: 1 } },
      { id: 'first-window', result: 'pass' },
      { id: 'no-wsl', result: 'fail' },
    ].map(row => ({ ...row, ms: 1, sha256 }));
    const store = winStore(scenarioRoot, () => 'b'.repeat(40));
    const baseHost = { tags: ['os:windows', 'role:win-test'], roles: [], hq: false, paid: false,
      paidApproved: false, health: 'healthy' } as const;
    const hosts = [{ ...baseHost, host: 'host-down' }, { ...baseHost, host: 'host-a' }];
    let probedDown = 0, deploys = 0, runs = 0, visionRequests = 0;
    const outcome = await runScenario({
      store,
      root: scenarioRoot,
      pr: 196,
      head,
      scenario: 'first-run-no-wsl',
      dryRun: false,
      capture: true,
      hosts,
      transport(scenarioHost, folder): ScenarioTransport {
        if (scenarioHost === 'host-down') {
        return {
          async probe() { probedDown++; throw new Error('unreachable'); },
          async deploy() { throw new Error('unreachable host must not deploy'); },
          async *run() { throw new Error('unreachable host must not run'); },
          async stop() { return true; },
          async fetch() { throw new Error('unreachable host must not fetch'); },
        };
        }
        assert.equal(scenarioHost, 'host-a');
        return {
        async probe() {},
        async deploy(steps, settings) {
          deploys++;
          assert.deepEqual(steps.map(s => s.id), ['install', 'first-window', 'no-wsl', 'doctor', 'atelier']);
          assert.equal(settings.capture?.vision, 'uia-v1');
        },
        async *run() {
          runs++;
          for (const row of rows) yield JSON.stringify(row);
        },
        async stop() { return true; },
        async fetch(files) {
          for (const file of files) {
            writeFileSync(join(folder, file), file === 'timeline.json'
            ? JSON.stringify({
              reason: 'recording-unavailable',
              steps: rows.map((row, i) => ({
                id: row.id, start_ms: i, end_ms: i + 1, frames: null, masks: [],
                ...(row.result === 'fail' ? { snapshot_source: 'window' } : {}),
                vision: { origin: [0, 0], tree: { role: 'Window', children: [] } },
              })),
            })
            : frame);
          }
        },
        };
      },
      guardianVision: {
        available: () => true,
        async *chat(_messages, options) {
        visionRequests++;
        assert.equal(options?.tools, undefined);
        assert.deepEqual(store.show(196).map(r => r.result), ['fail']);
        yield '{"action":"click","x":1,"y":1,"approved":true}';
        },
      },
    });
    assert.equal(outcome.result, 'fail');
    assert.deepEqual([probedDown, deploys, runs, visionRequests], [1, 1, 1, 1]);
    assert(outcome.planLog && outcome.log);
    const receiptRoot = join(scenarioRoot, winPolicy().receipt_dir);
    const stepsLog = JSON.parse(readFileSync(join(receiptRoot, outcome.log), 'utf8'));
    assert.deepEqual(stepsLog.attempts, [
      { host: 'host-down', status: 'unavailable', reason: 'unreachable' },
      { host: 'host-a', status: 'ready' },
    ]);
    const planRow = JSON.parse(readFileSync(join(receiptRoot, outcome.planLog), 'utf8'));
    assert.deepEqual(planRow, {
      after: 'no-wsl',
      dryRun: true,
      executed: 0,
      status: 'draft',
      file: 'vision-plan.draft.yaml',
      irreversible: true,
    });
    const draft = parse(readFileSync(join(receiptRoot, outcome.planLog, '..', planRow.file), 'utf8'));
    assert.deepEqual(draft, {
      schema: 1,
      after: 'no-wsl',
      approved: false,
      dryRun: true,
      action: 'click',
      x: 1,
      y: 1,
      irreversible: true,
    });
    const receipt = store.show(196)[0];
    assert.equal(receipt?.result, 'fail');


    // Exercise the shipped CLI, counting actual calls at the synthetic viewer boundary.
    const fetchCalls: string[] = [];
    const output: string[] = [];
    const exits: number[] = [];
    const program = new Command();
    registerBrowserAnnotateCommand(program, {
      out: { log: text => output.push(text) },
      exit: code => exits.push(code),
      support: {
        probe: { sshHostname: async () => '100.64.0.2',
          peers: async () => [{ dnsName: 'support.tailnet.invalid', ips: ['100.64.0.2'] }] },
        consent: async () => false,
        fetch: Object.assign(async (input: string | URL | Request) => {
          fetchCalls.push(String(input));
          return new Response(null, { status: 200 });
        }, { preconnect: fetch.preconnect }) as typeof fetch,
      },
    });
    await program.parseAsync(['browser', 'remote-support', '--host', 'support'], { from: 'user' });
    assert.equal(JSON.parse(output[0]!).code, 'consent-denied');
    assert.deepEqual(exits, [1]);
    assert.deepEqual(fetchCalls, []);
    ctx.recorder.event('rtcu.unexpected-screen.dryrun-live', {
      attempts: stepsLog.attempts, plan: planRow, liveRuns: runs,
      remoteConnectionsWithoutConsent: fetchCalls.length,
    });

    return { ok: true };
  },
}, {
  id: 'GOAL-LAND-REPAIR-64640-PROOF',
  title: 'OCR busy fallback preserves the original aggregate',
  async run(ctx) {
    const legacy = await exerciseScreenOcr();
    const withBusy = await exerciseScreenOcr(true);
    // source: #64640 — the original aggregate and the added busy fallback.
    assert.equal(legacy.length, 8);
    assert.equal(legacy.reduce((sum, row) => sum + row.visionCalls, 0), 7);
    assert.equal(withBusy.length, 9);
    assert.equal(withBusy.reduce((sum, row) => sum + row.visionCalls, 0), 8);
    assert.deepEqual(withBusy.find(row => row.case === 'busy'), {
      case: 'busy', baseline: 1, visionCalls: 1, avoided: 0,
      ocr: { status: 'busy', rows: 0, visionCalls: 1, visionCallsAvoided: 0 },
    });
    ctx.recorder.event('rtcu.screen-ocr.aggregate-repair', { legacy, withBusy });
    return { ok: true };
  },
}];
