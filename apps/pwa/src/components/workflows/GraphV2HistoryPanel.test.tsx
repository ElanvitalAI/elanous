// CANVAS-EDIT-DIFF (화면) — the Weave history panel lists the daemon's apply/rollback rows newest first and its two
// buttons go through the session's rollback: «되돌리기» = undo that row · «이 판으로» = make that row's version active.
import { afterAll, expect, test } from 'bun:test';
import { act, create, type ReactTestInstance } from 'react-test-renderer';
import type { GraphV2HistoryRow } from '@/nexus/client';
import type { GraphV2Client, V2Session } from './graph-v2-session';
import { GraphV2HistoryPanel } from './GraphV2HistoryPanel';

const globals = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
const previousAct = globals.IS_REACT_ACT_ENVIRONMENT;
globals.IS_REACT_ACT_ENVIRONMENT = true;
afterAll(() => { if (previousAct === undefined) delete globals.IS_REACT_ACT_ENVIRONMENT; else globals.IS_REACT_ACT_ENVIRONMENT = previousAct; });

const row = (seq: number, action: 'apply' | 'rollback', fromHash: string, toHash: string, what: string): GraphV2HistoryRow => ({
  seq, action, graphId: 'g', fromHash, toHash, by: 'canvas', what, why: `why ${seq}`,
  rollback: { toHash: fromHash, command: `eln graph rollback g --to ${fromHash}` }, at: new Date(Date.UTC(2026, 11, 12, 1, seq)).toISOString(),
});

function fakeDaemon() {
  const rows: GraphV2HistoryRow[] = [row(1, 'apply', 'h0', 'h1', '+ nodes[b]'), row(2, 'apply', 'h1', 'h2', '~ purpose')];
  let active = 'h2';
  const calls: unknown[] = [];
  const client = {
    listGraphsV2: async () => ({ graphs: [{ id: 'g', hash: active }] }),
    getGraphV2: async () => ({ id: 'g', hash: active, yaml: `text@${active}` }),
    getGraphV2History: async () => ({ id: 'g', rows: [...rows] }),
    applyGraphV2: async () => { throw new Error('not used'); },
    rollbackGraphV2: async (_id: string, body: { toHash?: string; row?: number; why?: string }) => {
      calls.push(body);
      const target = body.toHash ?? rows.find((r) => r.seq === body.row)!.rollback.toHash;
      rows.push(row(rows.length + 1, 'rollback', active, target, 'restore'));
      active = target;
      return { ok: true as const, changed: true, hash: target, yaml: `text@${target}` };
    },
    importGraphDrop: async () => { throw new Error('not used'); },
  } satisfies GraphV2Client;
  return { client, calls, active: () => active };
}

const text = (node: ReactTestInstance): string => node.children.map((child) => typeof child === 'string' ? child : text(child)).join('');
const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

test('rows newest first · «되돌리기» undoes a row · «이 판으로» activates a version · the editor continues from the restored text', async () => {
  const daemon = fakeDaemon();
  const restored: V2Session[] = [];
  let renderer!: ReturnType<typeof create>;
  await act(async () => {
    renderer = create(<GraphV2HistoryPanel id="g" client={daemon.client} activeHash="h2" onRestored={(s) => restored.push(s)} onClose={() => {}} />);
  });
  await flush();
  const items = () => renderer.root.findAll((node) => node.type === 'li' && typeof node.props['aria-label'] === 'string' && node.props['aria-label'].startsWith('이력 '));
  expect(items().map((item) => item.props['aria-label'])).toEqual(['이력 2', '이력 1']);
  const button = (seq: number, label: string) => items().find((item) => item.props['aria-label'] === `이력 ${seq}`)!
    .findAllByType('button').find((b) => text(b) === label)!;
  // Row 2 produced the active version: it can be undone, but «이 판으로» is not offered for it.
  expect(items()[0]!.findAllByType('button').map(text)).toEqual(['되돌리기']);
  // Row 1 started from h0 and produced h1: both actions are offered.
  expect(items()[1]!.findAllByType('button').map(text)).toEqual(['되돌리기', '이 판으로']);

  await act(async () => { button(2, '되돌리기').props.onClick(); });
  await flush();
  expect(daemon.calls).toEqual([{ row: 2, why: 'undo #2' }]);
  expect(restored).toEqual([{ id: 'g', baseYaml: 'text@h1', hash: 'h1' }]);
  expect(daemon.active()).toBe('h1');
  expect(text(renderer.root.findByProps({ role: 'status' }))).toContain('h1');
  expect(items().map((item) => item.props['aria-label'])).toEqual(['이력 3', '이력 2', '이력 1']);

  // The editor passes the restored version back in as the active one.
  await act(async () => {
    renderer.update(<GraphV2HistoryPanel id="g" client={daemon.client} activeHash="h1" onRestored={(s) => restored.push(s)} onClose={() => {}} />);
  });
  await act(async () => { button(2, '이 판으로').props.onClick(); });
  await flush();
  expect(daemon.calls.at(-1)).toEqual({ toHash: 'h2', why: 'back to #2' });
  expect(restored.at(-1)).toEqual({ id: 'g', baseYaml: 'text@h2', hash: 'h2' });
  await act(async () => renderer.unmount());
});

test('a refused rollback shows the reason and leaves the editor where it was', async () => {
  const daemon = fakeDaemon();
  daemon.client.rollbackGraphV2 = async () => { throw Object.assign(new Error('nexus 404: version_unknown'), { status: 404, body: { error: 'version_unknown' } }); };
  const restored: V2Session[] = [];
  let renderer!: ReturnType<typeof create>;
  await act(async () => {
    renderer = create(<GraphV2HistoryPanel id="g" client={daemon.client} activeHash="h2" onRestored={(s) => restored.push(s)} onClose={() => {}} />);
  });
  await flush();
  const undo = renderer.root.findAllByType('button').find((b) => text(b) === '되돌리기')!;
  await act(async () => { undo.props.onClick(); });
  await flush();
  expect(text(renderer.root.findByProps({ role: 'alert' }))).toContain('no longer kept');
  expect(restored).toEqual([]);
  await act(async () => renderer.unmount());
});

test('a rollback row can itself be undone (back to the version it left)', async () => {
  const daemon = fakeDaemon();
  const restored: V2Session[] = [];
  let renderer!: ReturnType<typeof create>;
  const render = async (activeHash: string) => act(async () => {
    const element = <GraphV2HistoryPanel id="g" client={daemon.client} activeHash={activeHash} onRestored={(s) => restored.push(s)} onClose={() => {}} />;
    if (renderer) renderer.update(element); else renderer = create(element);
  });
  await render('h2');
  await flush();
  const undo = (seq: number) => renderer.root.findAll((node) => node.type === 'li' && node.props['aria-label'] === `이력 ${seq}`)[0]!
    .findAllByType('button').find((b) => text(b) === '되돌리기')!;
  await act(async () => { undo(2).props.onClick(); }); // rollback row #3: h2 → h1
  await flush();
  await render('h1');
  await act(async () => { undo(3).props.onClick(); }); // undo the rollback: back to h2
  await flush();
  await render('h2');
  // Every row keeps its «되돌리기» — row 4 (the rollback just made) started from h1 while h2 is active, row 2's start (h1)
  // is not active either; undoing a row whose start is already active is the daemon's no-op, still offered.
  for (const seq of [1, 2, 3, 4]) expect(undo(seq)).toBeDefined();
  await act(async () => { undo(4).props.onClick(); });
  await flush();
  expect(daemon.calls).toEqual([{ row: 2, why: 'undo #2' }, { row: 3, why: 'undo #3' }, { row: 4, why: 'undo #4' }]);
  expect(restored.map((s) => s.hash)).toEqual(['h1', 'h2', 'h1']);
  await act(async () => renderer.unmount());
});

test('unapplied edits: a restore asks first — «취소» keeps the draft, «버리고 되돌리기» restores', async () => {
  const daemon = fakeDaemon();
  const restored: V2Session[] = [];
  let renderer!: ReturnType<typeof create>;
  await act(async () => {
    renderer = create(<GraphV2HistoryPanel id="g" client={daemon.client} activeHash="h2" hasUnappliedEdits onRestored={(s) => restored.push(s)} onClose={() => {}} />);
  });
  await flush();
  const buttonText = (label: string) => renderer.root.findAllByType('button').find((b) => text(b) === label)!;
  await act(async () => { buttonText('되돌리기').props.onClick(); });
  expect(daemon.calls).toEqual([]);
  expect(renderer.root.findAllByProps({ role: 'alertdialog' })).toHaveLength(1);
  await act(async () => { buttonText('취소').props.onClick(); });
  expect(renderer.root.findAllByProps({ role: 'alertdialog' })).toHaveLength(0);
  expect(restored).toEqual([]);
  await act(async () => { buttonText('되돌리기').props.onClick(); });
  await act(async () => { buttonText('버리고 되돌리기').props.onClick(); });
  await flush();
  expect(daemon.calls).toEqual([{ row: 2, why: 'undo #2' }]);
  expect(restored.map((s) => s.hash)).toEqual(['h1']);
  await act(async () => renderer.unmount());
});

test('a reply that arrives after the panel closed does not rewrite the editor', async () => {
  const daemon = fakeDaemon();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const slow = daemon.client.rollbackGraphV2;
  daemon.client.rollbackGraphV2 = async (id, body) => { await gate; return slow(id, body); };
  const restored: V2Session[] = [];
  let renderer!: ReturnType<typeof create>;
  await act(async () => {
    renderer = create(<GraphV2HistoryPanel id="g" client={daemon.client} activeHash="h2" onRestored={(s) => restored.push(s)} onClose={() => {}} />);
  });
  await flush();
  await act(async () => { renderer.root.findAllByType('button').find((b) => text(b) === '되돌리기')!.props.onClick(); });
  await act(async () => renderer.unmount()); // the user closed the panel / opened another graph
  release();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(restored).toEqual([]);
});

// WEAVE-UNDO-SAYS — 12-24 Mac app: «되돌리기» answered «nexus 403 on /v1/graphs/…/rollback: {"error":"forbidden"}».
test('where the undo door is closed the history has no undo buttons; a refusal is one plain sentence', async () => {
  const daemon = fakeDaemon();
  const draw = async (client: GraphV2Client) => {
    let renderer!: ReturnType<typeof create>;
    await act(async () => { renderer = create(<GraphV2HistoryPanel id="g" client={client} activeHash="h2" onRestored={() => {}} onClose={() => {}} />); });
    await flush();
    return renderer;
  };
  const closed = await draw({ ...daemon.client, getGraphV2History: async () => ({ ...(await daemon.client.getGraphV2History()), undo: false }) });
  expect(closed.root.findAllByType('li')).toHaveLength(2);
  expect(closed.root.findAllByType('button').map(text).filter(Boolean)).toEqual([]);

  const refuse = (body: object) => async () => { throw Object.assign(new Error('nexus 403 on /v1/graphs/g/v2/rollback: {"error":"forbidden"}'), { status: 403, body }); };
  for (const [body, said] of [[{ error: 'forbidden' }, 'Elanous did not accept it'], [{ error: 'version_unknown' }, 'no longer kept']] as const) {
    const panel = await draw({ ...daemon.client, rollbackGraphV2: refuse(body) });
    await act(async () => { panel.root.findAllByType('button').find((b) => text(b) === '되돌리기')!.props.onClick(); });
    await flush();
    const alert = text(panel.root.findByProps({ role: 'alert' }));
    expect(alert).toContain(said);
    expect(alert).not.toMatch(/nexus|v1|[{}]/);
  }
});
