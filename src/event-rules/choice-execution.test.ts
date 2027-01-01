import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handleGraphApprovals } from '../nexus/api/graph-approvals.js';
import { createEventDoor } from './door.js';
import { createEventRules } from './run.js';
import { EventRuleStore } from './store.js';
import { setElanousConfigDir, resetElanousConfigDir } from '../elanous-config-dir.js';
import { nexusRootDir } from '../nexus/paths.js';
import { runSimWorlds } from '../ux-sim/sim-world/kernel.js';

test('choice repair proof runs on both supervisors engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'repair-66870-'));
  try {
    const result = await runSimWorlds({ stateRoot: root, runId: 'repair-66870', worldId: 'supervisors', only: 'GOAL-LAND-REPAIR-66870-PROOF', seed: 1, engine: 'both', isolate: 'inline', expectBaseFile: null });
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass']]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
// source: #66870 — loading the supervisors packs runs both simulation engines.
}, 120_000);

test('choice activation follows live executor lifetime', () => {
  const root = mkdtempSync(join(tmpdir(), 'rule-choice-lifetime-'));
  const store = new EventRuleStore(join(root, 'rules'));
  const hands = { notify: () => {}, keep: () => {}, asks: () => {}, answered: () => {}, work: async () => 'work-1' };
  const first = createEventRules({ root, store, hands });
  const second = createEventRules({ root, store, hands });
  try {
    const id = store.add({ name: 'Order', trigger: 'phone', action: 'notify', more: { choices: [
      { label: 'Ignore', action: 'nothing' },
    ] } }).rule.id;
    store.tried(id);
    first.stop(); first.stop();
    expect(store.switch(id, true).on).toBe(true);
    store.switch(id, false);
    second.stop();
    expect(() => store.switch(id, true)).toThrow('more');
    expect(store.rule(id)?.on).toBe(false);
  } finally { first.stop(); second.stop(); store.close(); rmSync(root, { recursive: true, force: true }); }
});

test('the selected rule choice executes once for a repeated event', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rule-choice-execution-'));
  const store = new EventRuleStore(join(root, 'rules'));
  const work: string[] = [];
  const rules = createEventRules({ root, store, hands: {
    notify: () => {}, keep: () => {}, asks: () => {}, answered: () => {},
    work: async (sentence) => { work.push(sentence); return 'work-1'; },
  } });
  try {
    const made = store.add({ name: 'Order', trigger: 'phone', action: 'notify', more: { choices: [
      { label: 'Summarize', action: 'work', sentence: 'Delete the order' },
      { label: 'Ignore', action: 'nothing' },
    ] } });
    store.tried(made.rule.id);
    store.switch(made.rule.id, true);
    const door = createEventDoor(store);
    expect(door.take({ key: made.key, once: 'order-1', body: '{}' }).status).toBe(202);
    expect(door.take({ key: made.key, once: 'order-1', body: '{}' }).status).toBe(200);
    await rules.pump();
    const event = store.records()[0]!;
    expect(event.state).toBe('asking');
    expect(work).toEqual([]);
    const state = JSON.parse(readFileSync(join(root, 'graph-runs', 'event-rule-run', `${event.run}.json`), 'utf8')) as { pending: { nodeId: string; since: string } };
    const send = (agent: string) => handleGraphApprovals(new Request(`http://localhost/v1/graph-approvals/event-rule-run/${event.run}`, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': agent }, body: JSON.stringify({ decision: 'approved', choice: 'Summarize', nodeId: state.pending.nodeId, since: state.pending.since }) }), { root, authorize: () => true, authReason: () => 'noauth', ruleChoiceCurrent: rules.choiceCurrent });
    expect((await send('Mozilla/5.0 (iPhone) Mobile')).status).toBe(403);
    expect(work).toEqual([]);
    expect((await send('desktop')).status).toBe(200);
    expect((await send('desktop')).status).toBe(409);
    await rules.pump();
    await rules.pump();
    expect(work).toEqual(['Delete the order']);
    expect(store.records()[0]?.state).toBe('done');
  } finally { rules.stop(); store.close(); rmSync(root, { recursive: true, force: true }); }
});

test('a choice removed while the rule question waits does nothing', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rule-choice-gone-'));
  const store = new EventRuleStore(join(root, 'rules'));
  const work: string[] = [];
  const rules = createEventRules({ root, store, hands: {
    notify: () => {}, keep: () => {}, asks: () => {}, answered: () => {},
    work: async sentence => { work.push(sentence); return 'work-1'; },
  } });
  try {
    const made = store.add({ name: 'Order', trigger: 'phone', action: 'notify', more: { choices: [
      { label: 'Summarize', action: 'work', sentence: 'Delete the order' },
      { label: 'Ignore', action: 'nothing' },
    ] } });
    store.tried(made.rule.id); store.switch(made.rule.id, true);
    expect(createEventDoor(store).take({ key: made.key, once: 'order-2', body: '{}' }).status).toBe(202);
    await rules.pump();
    const event = store.records()[0]!;
    const state = JSON.parse(readFileSync(join(root, 'graph-runs', 'event-rule-run', `${event.run}.json`), 'utf8')) as { pending: { nodeId: string; since: string } };
    store.more(made.rule.id, { choices: [ { label: 'Other', action: 'work', sentence: 'Do something else' }, { label: 'Ignore', action: 'nothing' } ] });
    const response = await handleGraphApprovals(new Request(`http://localhost/v1/graph-approvals/event-rule-run/${event.run}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ decision: 'approved', choice: 'Summarize', nodeId: state.pending.nodeId, since: state.pending.since }) }), { root, authorize: () => true, authReason: () => 'noauth', ruleChoiceCurrent: rules.choiceCurrent });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'choice-gone', message: '이 답은 이제 없어요' });
    await rules.pump();
    expect(work).toEqual([]);
    expect(store.records()[0]?.state).toBe('asking');
  } finally { rules.stop(); store.close(); rmSync(root, { recursive: true, force: true }); }
});

test('the do-nothing choice completes without starting work', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rule-choice-nothing-'));
  const store = new EventRuleStore(join(root, 'rules'));
  const work: string[] = [];
  const rules = createEventRules({ root, store, hands: {
    notify: () => {}, keep: () => {}, asks: () => {}, answered: () => {},
    work: async sentence => { work.push(sentence); return 'work-1'; },
  } });
  try {
    const made = store.add({ name: 'Order', trigger: 'phone', action: 'notify', more: { choices: [
      { label: 'Summarize', action: 'work', sentence: 'Summarize order' },
      { label: 'Ignore', action: 'nothing' },
    ] } });
    store.tried(made.rule.id); store.switch(made.rule.id, true);
    expect(createEventDoor(store).take({ key: made.key, once: 'order-3', body: '{}' }).status).toBe(202);
    await rules.pump();
    const event = store.records()[0]!;
    const state = JSON.parse(readFileSync(join(root, 'graph-runs', 'event-rule-run', `${event.run}.json`), 'utf8')) as { pending: { nodeId: string; since: string } };
    const response = await handleGraphApprovals(new Request(`http://localhost/v1/graph-approvals/event-rule-run/${event.run}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ decision: 'approved', choice: 'Ignore', nodeId: state.pending.nodeId, since: state.pending.since }) }), { root, authorize: () => true, authReason: () => 'noauth', ruleChoiceCurrent: rules.choiceCurrent });
    expect(response.status).toBe(200);
    await rules.pump();
    expect(work).toEqual([]);
    expect(store.records()[0]?.state).toBe('done');
  } finally { rules.stop(); store.close(); rmSync(root, { recursive: true, force: true }); }
});

test('a saved action choice runs the selected action once', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rule-choice-action-'));
  const store = new EventRuleStore(join(root, 'rules'));
  const actions: string[] = [];
  const rules = createEventRules({ root, store, hands: {
    notify: () => {}, keep: () => {}, asks: () => {}, answered: () => {}, work: async () => 'unused',
    runAction: async rule => { actions.push(rule.actionId); return 'done'; },
  } });
  try {
    const made = store.add({ name: 'Order', trigger: 'phone', action: 'notify', more: { choices: [
      { label: 'Keep', action: 'run', actionId: 'keep' }, { label: 'Ignore', action: 'nothing' },
    ] } });
    store.tried(made.rule.id); store.switch(made.rule.id, true);
    expect(createEventDoor(store).take({ key: made.key, once: 'order-4', body: '{}' }).status).toBe(202);
    await rules.pump();
    const event = store.records()[0]!;
    const state = JSON.parse(readFileSync(join(root, 'graph-runs', 'event-rule-run', `${event.run}.json`), 'utf8')) as { pending: { nodeId: string; since: string } };
    const send = () => handleGraphApprovals(new Request(`http://localhost/v1/graph-approvals/event-rule-run/${event.run}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ decision: 'approved', choice: 'Keep', nodeId: state.pending.nodeId, since: state.pending.since }) }), { root, authorize: () => true, authReason: () => 'noauth', ruleChoiceCurrent: rules.choiceCurrent });
    expect((await send()).status).toBe(200);
    expect((await send()).status).toBe(409);
    await rules.pump(); await rules.pump();
    expect(actions).toEqual(['keep']);
    expect(store.records()[0]?.state).toBe('done');
  } finally { rules.stop(); store.close(); rmSync(root, { recursive: true, force: true }); }
});

test('a saved action changed while its question waits is not executed', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rule-choice-changed-'));
  setElanousConfigDir(root);
  const dir = join(nexusRootDir(), 'actions'); mkdirSync(dir, { recursive: true });
  const file = join(dir, 'choice.yaml');
  const put = (title: string) => writeFileSync(file, `version: action@1\nid: custom-choice\ntitle: { ko: 선택, en: ${title} }\nkind: keep\nrun: { do: keep }\n`);
  put('Choice');
  const store = new EventRuleStore(join(root, 'rules'));
  const actions: string[] = [];
  const rules = createEventRules({ root, store, hands: {
    notify: () => {}, keep: () => {}, asks: () => {}, answered: () => {}, work: async () => 'unused',
    runAction: async rule => { actions.push(rule.actionId); return 'done'; },
  } });
  try {
    const made = store.add({ name: 'Order', trigger: 'phone', action: 'notify', more: { choices: [
      { label: 'Keep', action: 'run', actionId: 'custom-choice' }, { label: 'Ignore', action: 'nothing' },
    ] } });
    store.tried(made.rule.id); store.switch(made.rule.id, true);
    expect(createEventDoor(store).take({ key: made.key, once: 'changed', body: '{}' }).status).toBe(202);
    await rules.pump();
    const event = store.records()[0]!;
    const state = JSON.parse(readFileSync(join(root, 'graph-runs', 'event-rule-run', `${event.run}.json`), 'utf8')) as { pending: { nodeId: string; since: string } };
    put('Changed');
    const response = await handleGraphApprovals(new Request(`http://localhost/v1/graph-approvals/event-rule-run/${event.run}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ decision: 'approved', choice: 'Keep', nodeId: state.pending.nodeId, since: state.pending.since }) }), { root, authorize: () => true, authReason: () => 'noauth', ruleChoiceCurrent: rules.choiceCurrent });
    expect(response.status).toBe(200);
    await rules.pump();
    expect(actions).toEqual([]);
    expect(store.records()[0]?.state).toBe('failed');
  } finally { rules.stop(); store.close(); resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
});

test('a destructive saved work choice follows the ordinary approval finger rule', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rule-choice-finger-'));
  setElanousConfigDir(root);
  const dir = join(nexusRootDir(), 'actions'); mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'delete.yaml'), 'version: action@1\nid: custom-delete\ntitle: { ko: 삭제, en: Delete }\nkind: delete\nrun: { work: { ko: 삭제, en: Delete it } }\n');
  const store = new EventRuleStore(join(root, 'rules'));
  const actions: string[] = [];
  const rules = createEventRules({ root, store, hands: {
    notify: () => {}, keep: () => {}, asks: () => {}, answered: () => {}, work: async () => 'unused',
    runApprovedAction: async (_rule, _event, action) => { actions.push(action.id); return 'work-1'; },
  } });
  try {
    const made = store.add({ name: 'Order', trigger: 'phone', action: 'notify', more: { choices: [
      { label: 'Delete', action: 'run', actionId: 'custom-delete' }, { label: 'Ignore', action: 'nothing' },
    ] } });
    store.tried(made.rule.id); store.switch(made.rule.id, true);
    expect(createEventDoor(store).take({ key: made.key, once: 'danger', body: '{}' }).status).toBe(202);
    await rules.pump();
    const event = store.records()[0]!;
    const state = JSON.parse(readFileSync(join(root, 'graph-runs', 'event-rule-run', `${event.run}.json`), 'utf8')) as { pending: { nodeId: string; since: string } };
    const send = (agent: string) => handleGraphApprovals(new Request(`http://localhost/v1/graph-approvals/event-rule-run/${event.run}`, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': agent }, body: JSON.stringify({ decision: 'approved', choice: 'Delete', nodeId: state.pending.nodeId, since: state.pending.since }) }), { root, authorize: () => true, authReason: () => 'noauth', ruleChoiceCurrent: rules.choiceCurrent });
    expect((await send('Mozilla/5.0 (iPhone) Mobile')).status).toBe(403);
    expect(actions).toEqual([]);
    expect((await send('desktop')).status).toBe(200);
    await rules.pump();
    expect(actions).toEqual(['custom-delete']);
  } finally { rules.stop(); store.close(); resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
});

test('a phone-confirmed call requires its own finger without blocking another choice', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rule-choice-call-'));
  setElanousConfigDir(root);
  const dir = join(nexusRootDir(), 'actions'); mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'call.yaml'), 'version: action@1\nid: custom-call\ntitle: { ko: 전화, en: Call }\nkind: send-out\nrun: { call: { host: hooks.example.com, secretRef: own-call.1234, method: POST, values: {}, blanks: [] } }\n');
  const store = new EventRuleStore(join(root, 'rules'));
  const rules = createEventRules({ root, store, hands: { notify: () => {}, keep: () => {}, asks: () => {}, answered: () => {}, work: async () => 'unused' } });
  try {
    const made = store.add({ name: 'Order', trigger: 'phone', action: 'notify', more: { choices: [
      { label: 'Call', action: 'run', actionId: 'custom-call' }, { label: 'Ignore', action: 'nothing' },
    ] } });
    store.tried(made.rule.id); store.switch(made.rule.id, true);
    expect(createEventDoor(store).take({ key: made.key, once: 'call', body: '{}' }).status).toBe(202);
    await rules.pump();
    const event = store.records()[0]!;
    const state = JSON.parse(readFileSync(join(root, 'graph-runs', 'event-rule-run', `${event.run}.json`), 'utf8')) as { pending: { nodeId: string; since: string } };
    const send = (choice: string) => handleGraphApprovals(new Request(`http://localhost/v1/graph-approvals/event-rule-run/${event.run}`, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'desktop' }, body: JSON.stringify({ decision: 'approved', choice, nodeId: state.pending.nodeId, since: state.pending.since }) }), { root, authorize: () => true, authReason: () => 'noauth', ruleChoiceCurrent: rules.choiceCurrent });
    expect((await send('Call')).status).toBe(403);
    expect((await send('Ignore')).status).toBe(200);
    await rules.pump();
    expect(store.records()[0]?.state).toBe('done');
  } finally { rules.stop(); store.close(); resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
});
