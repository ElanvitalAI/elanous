// WEAVE-CRON-FIRST-FIRE-GATE proof (§13-2): a new schedule row feeding a write / external-send node waits for a person before
// its first firing — through the real workflow daemon emit, the real schedule source and the real Automations picker helpers.
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { automationCron, writePayload } from '../../apps/pwa/src/components/workflows/triggers/automations-picker.js';
import { createWorkflowRuntimeDaemon } from '../workflow-runtime/daemon.js';
import type { TriggerSkipRecord } from '../workflow-runtime/trigger-skip-emit.js';
import { createScheduleSource } from '../workflow-runtime/triggers/schedule-source.js';
import type { WorkflowDeps, WorkflowEntry } from '../workflow-runtime/types.js';
import { DecisionLedger } from '../decisions/decision-ledger.js';
import { approveCronFirstFire, cronFirstFireCardRef, cronFirstFireRecordPath, cronTriggerKey, workflowCronDanger, type CronFirstFireRequest } from './cron-first-fire-gate.js';

type Tick = () => void | Promise<void>;

/** A workflow whose clock node is set by the Automations picker (Mon/Wed/Fri 09:00 unless `cron` is given). */
function automation(name: string, nodes: unknown[], cron = automationCron({ kind: 'daily', days: [1, 3, 5], time: '09:00' })!): WorkflowEntry {
  const definition = writePayload({ name, description: 'Automations picker', nodes: [{ id: 'clock', scheduleTrigger: { type: 'interval', interval: 3600000 } }, ...nodes] } as never,
    'clock', { type: 'cron', cron, timezone: 'Asia/Seoul', automation: true });
  return { source: { source: 'global', path: `/tmp/${name}.yaml` }, definition } as unknown as WorkflowEntry;
}

/** One daemon with a fake cron clock. `boot` rows exist when the daemon (and the gate) first come up; `tick(name)` fires one due
 *  window of that workflow's row; `add(entry)` is the Automations picker saving a new row while the daemon runs. */
async function scene(opts: { boot?: WorkflowEntry[]; ask?: (request: CronFirstFireRequest) => Promise<'approve' | 'deny' | 'timeout'>; root?: string } = {}) {
  const root = opts.root ?? mkdtempSync(join(tmpdir(), 'cron-first-fire-'));
  const ticks = new Map<string, Tick>();
  const runs: string[] = [];
  const skips: TriggerSkipRecord[] = [];
  const asked: CronFirstFireRequest[] = [];
  let subscribing = '';
  const daemon = createWorkflowRuntimeDaemon({
    workflows: opts.boot ?? [],
    deps: {} as WorkflowDeps,
    runWorkflow: async ({ workflow }) => { runs.push(workflow.name); return { outputs: {}, events: [], ok: true }; },
    readLifecycle: () => 'active',
    triggerSkipRecorder: record => { skips.push(record); },
    scheduleSource: createScheduleSource({ cronSchedule: (_expr, cb) => { ticks.set(subscribing, cb); return { stop: () => {} }; } }),
    cronFirstFire: { root, ...(opts.ask ? { ask: async (request: CronFirstFireRequest) => { asked.push(request); return opts.ask!(request); } } : {}) },
  });
  // The schedule source starts cron tasks in subscription order; name them by the workflow being subscribed.
  const order = [...(opts.boot ?? []).map(entry => entry.definition.name)];
  subscribing = order.shift() ?? '';
  const origSet = ticks.set.bind(ticks);
  ticks.set = (key: string, cb: Tick) => { origSet(key || subscribing, cb); subscribing = order.shift() ?? ''; return ticks; };
  await daemon.start();
  const add = (entry: WorkflowEntry) => { subscribing = entry.definition.name; daemon.registerWorkflow(entry); };
  const tick = async (name: string) => { await ticks.get(name)!(); await new Promise(resolve => setTimeout(resolve, 5)); };
  return { root, tick, add, runs, skips, asked, daemon };
}

const NOTIFY = { id: 'notify', cft: 'send-slack', config: { text: '{{summary}}' } };
const READ = [{ id: 'summary', prompt: 'Summarize the week' }];

test('U1: Automations picker Mon/Wed/Fri 09:00 → notify workflow → first tick parked for a person → after confirm the next tick fires once', async () => {
  const s = await scene();
  s.add(automation('weave-mwf', [...READ, NOTIFY]));
  await s.tick('weave-mwf'); // Mon 09:00 — no person channel answered: held, nothing ran
  expect(s.runs).toEqual([]);
  expect(s.skips).toEqual([{ workflowName: 'weave-mwf', nodeId: 'clock', variant: 'schedule', reason: 'first-fire-held' }]);
  approveCronFirstFire(s.root, { triggerKey: cronTriggerKey('weave-mwf', 'clock'), cron: '0 9 * * 1,3,5', danger: 'external-send', by: 'person' });
  await s.tick('weave-mwf'); // Wed 09:00 — fires once
  expect(s.runs).toEqual(['weave-mwf']);
  await s.tick('weave-mwf'); // Fri 09:00 — no second question
  expect(s.runs).toEqual(['weave-mwf', 'weave-mwf']);
  expect(s.skips).toHaveLength(1);
  await s.daemon.stop();
});

test('C1: the person channel is asked with the exact pairing; deny → held; approve → runs now and is not asked again', async () => {
  let answer: 'approve' | 'deny' = 'deny';
  const s = await scene({ ask: async () => answer });
  s.add(automation('weave-mwf', [...READ, NOTIFY]));
  await s.tick('weave-mwf');
  expect(s.runs).toEqual([]);
  expect(s.asked.map(r => [r.triggerKey, r.cron, r.danger, r.because])).toEqual([[cronTriggerKey('weave-mwf', 'clock'), '0 9 * * 1,3,5', 'external-send', ['notify (cft send-slack)']]]);
  answer = 'approve';
  await s.tick('weave-mwf');
  await s.tick('weave-mwf');
  expect(s.runs).toEqual(['weave-mwf', 'weave-mwf']);
  expect(s.asked).toHaveLength(2);
  expect(JSON.parse(readFileSync(cronFirstFireRecordPath(s.root), 'utf8'))[cronTriggerKey('weave-mwf', 'clock')]).toMatchObject({ cron: '0 9 * * 1,3,5', danger: 'external-send', by: 'person' });
  await s.daemon.stop();
});

test('C1: no grandfathering — a row that existed before the gate asks once too; a re-timed row and a changed risk class each ask again', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cron-first-fire-history-'));
  const s = await scene({ root, boot: [automation('weekly-report', [...READ, NOTIFY])] });
  await s.tick('weekly-report');
  expect(s.runs).toEqual([]); // existing row, never approved → held (same as the event doors)
  approveCronFirstFire(root, { triggerKey: cronTriggerKey('weekly-report', 'clock'), cron: '0 9 * * 1,3,5', danger: 'external-send', by: 'person' });
  await s.tick('weekly-report');
  expect(s.runs).toEqual(['weekly-report']);
  s.add(automation('weekly-report', [...READ, NOTIFY], '0 18 * * 5')); // re-timed → new pairing → held
  await s.tick('weekly-report');
  s.add(automation('weekly-report', [...READ, { id: 'save', skill: 'write-notes' }])); // risk class changed → held
  await s.tick('weekly-report');
  s.add(automation('another', [NOTIFY])); // a new row → held
  await s.tick('another');
  expect(s.runs).toEqual(['weekly-report']);
  expect(s.skips.map(r => `${r.workflowName}:${r.reason}`)).toEqual(['weekly-report:first-fire-held', 'weekly-report:first-fire-held', 'weekly-report:first-fire-held', 'another:first-fire-held']);
  await s.daemon.stop();
});

test('C1: write kinds fail closed — skill · bash · task · subworkflow · unknown kinds are write; http POST is external-send', async () => {
  expect(workflowCronDanger({ nodes: [{ id: 'save', skill: 'write-notes' }] })).toEqual({ danger: 'write', because: ['save (skill write-notes)'] });
  expect(workflowCronDanger({ nodes: [{ id: 'clean', bash: 'rm -rf tmp/*' }] }).danger).toBe('write');
  expect(workflowCronDanger({ nodes: [{ id: 'job', task: { title: 'x' } }] }).danger).toBe('write');
  expect(workflowCronDanger({ nodes: [{ id: 'sub', subworkflow: 'other' }] }).danger).toBe('write');
  expect(workflowCronDanger({ nodes: [{ id: 'new', futureKind: {} }] }).danger).toBe('write');
  expect(workflowCronDanger({ nodes: [{ id: 'post', http: { method: 'post', url: 'https://example.test' } }] })).toEqual({ danger: 'external-send', because: ['post (http POST)'] });
  const s = await scene();
  s.add(automation('notes', [...READ, { id: 'save', skill: 'write-notes' }]));
  await s.tick('notes');
  expect(s.runs).toEqual([]);
  expect(s.skips.map(r => r.reason)).toEqual(['first-fire-held']);
  await s.daemon.stop();
});

test('E1: a cron row feeding only read nodes fires without a person, on the first tick', async () => {
  const readOnly = [...READ, { id: 'look', http: { method: 'GET', url: 'https://example.test' } }, { id: 'pick', if: '{{x}}' }];
  expect(workflowCronDanger({ nodes: readOnly }).danger).toBe('read');
  const s = await scene({ ask: async () => { throw new Error('must not ask'); } });
  s.add(automation('digest', readOnly));
  await s.tick('digest');
  expect(s.runs).toEqual(['digest']);
  expect(s.asked).toEqual([]);
  expect(s.skips).toEqual([]);
  await s.daemon.stop();
});

test('two processes approving different rows at once keep both approvals', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cron-first-fire-race-'));
  const script = join(import.meta.dir, 'cron-first-fire-gate.ts');
  const spawn = (key: string) => Bun.spawn([process.execPath, '-e',
    `const { approveCronFirstFire } = await import(${JSON.stringify(script)}); for (let i = 0; i < 20; i++) approveCronFirstFire(${JSON.stringify(root)}, { triggerKey: ${JSON.stringify(key)} + i, cron: '0 9 * * *', danger: 'external-send', by: 'person' });`]);
  const [a, b] = [spawn('schedule:a:'), spawn('schedule:b:')];
  expect(await a.exited).toBe(0);
  expect(await b.exited).toBe(0);
  const record = JSON.parse(readFileSync(cronFirstFireRecordPath(root), 'utf8'));
  expect(Object.keys(record).filter(key => key.startsWith('schedule:a:'))).toHaveLength(20);
  expect(Object.keys(record).filter(key => key.startsWith('schedule:b:'))).toHaveLength(20);
}, 60_000);

test('person channel = the decision card («Needs you»): held → exactly one card → [허용] by a person → the next tick runs once', async () => {
  const s = await scene();
  s.add(automation('weave-mwf', [...READ, NOTIFY]));
  await s.tick('weave-mwf');
  await s.tick('weave-mwf'); // still unanswered: held again, no second card
  expect(s.runs).toEqual([]);
  const ledger = new DecisionLedger({ stateDir: s.root });
  const ref = cronFirstFireCardRef({ triggerKey: cronTriggerKey('weave-mwf', 'clock'), cron: '0 9 * * 1,3,5', danger: 'external-send' });
  const cards = ledger.list({ status: 'all' }).filter(entry => entry.refs?.includes(ref));
  expect(cards).toHaveLength(1);
  expect(cards[0]!.options.map(option => option.label)).toEqual(['허용', '거절']);
  expect(cards[0]!.scqa.c).toContain('notify (cft send-slack)');
  ledger.decide(cards[0]!.id, 'a', { kind: 'human' });
  await s.tick('weave-mwf'); // the card answer is the person's «yes»
  expect(s.runs).toEqual(['weave-mwf']);
  expect(JSON.parse(readFileSync(cronFirstFireRecordPath(s.root), 'utf8'))[cronTriggerKey('weave-mwf', 'clock')]).toMatchObject({ by: 'person', danger: 'external-send' });
  await s.tick('weave-mwf');
  expect(s.runs).toEqual(['weave-mwf', 'weave-mwf']);
  expect(ledger.list({ status: 'all' }).filter(entry => entry.refs?.includes(ref))).toHaveLength(1);
  await s.daemon.stop();
});

test('person channel: [거절] keeps it held without new cards; an automated (non-human) answer never allows; a new pairing gets its own card', async () => {
  const s = await scene();
  s.add(automation('weave-mwf', [...READ, NOTIFY]));
  await s.tick('weave-mwf');
  const ledger = new DecisionLedger({ stateDir: s.root });
  const ref = cronFirstFireCardRef({ triggerKey: cronTriggerKey('weave-mwf', 'clock'), cron: '0 9 * * 1,3,5', danger: 'external-send' });
  const card = ledger.list({ status: 'all' }).find(entry => entry.refs?.includes(ref))!;
  ledger.decide(card.id, 'b', { kind: 'human' });
  await s.tick('weave-mwf');
  await s.tick('weave-mwf');
  expect(s.runs).toEqual([]);
  expect(ledger.list({ status: 'all' }).filter(entry => entry.refs?.includes(ref))).toHaveLength(1);
  // an automated answer on another row's card does not count as a person
  s.add(automation('auto-row', [NOTIFY]));
  await s.tick('auto-row');
  const autoRef = cronFirstFireCardRef({ triggerKey: cronTriggerKey('auto-row', 'clock'), cron: '0 9 * * 1,3,5', danger: 'external-send' });
  const autoCard = ledger.list({ status: 'all' }).find(entry => entry.refs?.includes(autoRef))!;
  ledger.decide(autoCard.id, 'a', { kind: 'auto', agent: 'OP', delegation: 'test' });
  await s.tick('auto-row');
  expect(s.runs).toEqual([]);
  // the rejected row re-timed → a new pairing → its own new card
  s.add(automation('weave-mwf', [...READ, NOTIFY], '0 18 * * 5'));
  await s.tick('weave-mwf');
  expect(ledger.list({ status: 'open' }).some(entry => entry.refs?.includes(cronFirstFireCardRef({ triggerKey: cronTriggerKey('weave-mwf', 'clock'), cron: '0 18 * * 5', danger: 'external-send' })))).toBe(true);
  await s.daemon.stop();
});
