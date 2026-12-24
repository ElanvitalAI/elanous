// CANVAS-EDIT-DIFF ⊕ CANVAS-IMPORT-DROP (page side) — the session picks the daemon's active version as base when the
// editor has none for that graph, and a dropped file that cannot be read reaches the editor as an error.
import { expect, test } from 'bun:test';
import { afterFreezeApplied, applyV2Draft, canSaveDraft, createLayoutSaver, saveRefusal, v2GraphIdOf, type GraphV2Client } from './graph-v2-session';
import { takeFileDrop } from './WorkflowGraph';

const v2 = (purpose: string) => `apiVersion: elanous.dev/graph/v2\ngraph: { id: g, version: 1.0.0, layer: flow, purpose: ${purpose} }\nentry: a\nnodes: [{ id: a, type: gate }]\nedges: [{ from: a, on: outcome, map: { ok: done } }]\nterminal: [done]\n`;

function fakeClient(active: string | null) {
  const sent: Array<{ baseYaml: string; nextYaml: string }> = [];
  const client = {
    listGraphsV2: async () => ({ graphs: active ? [{ id: 'g', hash: 'h0' }] : [] }),
    getGraphV2: async () => { if (!active) throw Object.assign(new Error('nexus 404'), { status: 404 }); return { id: 'g', hash: 'h0', yaml: active }; },
    getGraphV2History: async () => ({ id: 'g', rows: [] }),
    applyGraphV2: async (_id: string, body: { baseYaml: string; nextYaml: string }) => { sent.push(body); return { ok: true as const, changed: true as const, hash: 'h1', row: {} as never }; },
    rollbackGraphV2: async () => ({ ok: true as const, changed: true, hash: 'h0', yaml: '' }),
    importGraphDrop: async () => ({ format: 'unknown', graphYaml: null, nodes: [], report: { format: 'unknown', mapped: [], manual: [], dropped: [], rejected: null }, badges: [] }),
    checkGraphV2: async () => ({ ok: true, issues: [] }),
    putGraphV2Layout: async (id: string, layout: string | null) => ({ ok: true, id, hash: 'h0', layout }),
  } satisfies GraphV2Client;
  return { client, sent };
}

test('no session for a stored graph → the base is the daemon’s active version, not the edited draft', async () => {
  const { client, sent } = fakeClient(v2('stored'));
  const applied = await applyV2Draft(client, null, v2('edited'));
  expect(sent).toEqual([{ baseYaml: v2('stored'), nextYaml: v2('edited'), why: 'canvas edit' } as never]);
  expect(applied.session).toEqual({ id: 'g', baseYaml: v2('edited'), hash: 'h1' });
});

test('a graph never stored → the draft is its own base (the daemon seeds it)', async () => {
  const { client, sent } = fakeClient(null);
  await applyV2Draft(client, null, v2('fresh'));
  expect(sent[0]!.baseYaml).toBe(v2('fresh'));
  expect(v2GraphIdOf('name: wf\nnodes: []\n')).toBeNull();
});

test('a dropped file that cannot be read reaches the editor as an error; a non-file drag is left alone', async () => {
  const errors: string[] = [];
  const imported: unknown[] = [];
  let prevented = 0;
  const event = (types: string[], file?: { name: string; text: () => Promise<string> }) => ({
    dataTransfer: { types, files: file ? [file] : [] }, preventDefault: () => { prevented += 1; },
  });
  expect(takeFileDrop(event(['application/x-elanous-node']), (f) => imported.push(f), (m) => errors.push(m))).toBe(false);
  expect(takeFileDrop(event(['Files'], { name: 'flow.json', text: () => Promise.reject(new Error('permission denied')) }), (f) => imported.push(f), (m) => errors.push(m))).toBe(true);
  expect(takeFileDrop(event(['Files'], { name: 'ok.json', text: async () => '{}' }), (f) => imported.push(f), (m) => errors.push(m))).toBe(true);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(prevented).toBe(2);
  expect(errors).toEqual(['flow.json: 파일을 읽지 못했습니다 — permission denied']);
  expect(imported).toEqual([{ name: 'ok.json', text: '{}' }]);
});

test('[Save] is open for a v2 draft reopened from the stored list (no selected wf name) and still closed when read-only', async () => {
  const base = { selectedName: null, creatingNew: false, isReadonly: false, pending: false };
  expect(canSaveDraft({ ...base, draftYaml: v2('reopened') })).toBe(true);
  expect(canSaveDraft({ ...base, draftYaml: 'name: wf\nnodes: []\n' })).toBe(false);
  expect(canSaveDraft({ ...base, isReadonly: true, draftYaml: v2('reopened') })).toBe(false);
  expect(canSaveDraft({ ...base, pending: true, draftYaml: v2('reopened') })).toBe(false);
  expect(canSaveDraft({ ...base, selectedName: 'wf', draftYaml: 'name: wf\nnodes: []\n' })).toBe(true);
});

test('layout saves are one at a time and latest-wins: a slow first save never lands over a newer drag', async () => {
  const session = { id: 'g', baseYaml: v2('stored'), hash: 'h0' };
  const sent: string[] = [];
  const landed: string[] = [];
  let releaseFirst!: () => void;
  const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
  const saver = createLayoutSaver(async (s, layoutYaml) => {
    sent.push(layoutYaml);
    if (layoutYaml === 'A') await firstGate;
    return { ...s, layoutYaml };
  }, (_drawnOn, saved) => { landed.push(saved.layoutYaml!); }, () => { throw new Error('unexpected'); });
  const first = saver.push(session, 'A');
  void saver.push(session, 'B'); // superseded before it is sent
  void saver.push(session, 'C');
  releaseFirst();
  await first;
  expect(sent).toEqual(['A', 'C']);
  expect(landed).toEqual(['C']); // A's answer arrived while C was queued — never shown
});

test('an apply keeps the canvas coordinates of the session it came from', async () => {
  const { client } = fakeClient(v2('stored'));
  const applied = await applyV2Draft(client, { id: 'g', baseYaml: v2('stored'), hash: 'h0', layoutYaml: 'L' }, v2('edited'));
  expect(applied.session).toEqual({ id: 'g', baseYaml: v2('edited'), hash: 'h1', layoutYaml: 'L' });
});

test('after a freeze is applied the editor reopens only a clean draft; unapplied edits are kept', async () => {
  const session = { id: 'g', baseYaml: v2('stored'), hash: 'h0' };
  expect(afterFreezeApplied({ draftYaml: v2('stored'), session })).toBe('reopen');
  expect(afterFreezeApplied({ draftYaml: v2('edited'), session })).toBe('keep-draft');
  expect(afterFreezeApplied({ draftYaml: v2('x'), session: null })).toBe('reopen');
});

test('a refused save names the step in the person’s language, never the request or its JSON', () => {
  const draft = 'nodes: [{ id: write, type: prompt }, { id: push, type: git }]';
  const refused = Object.assign(new Error('nexus 422 on /v1/graphs/g/v2/apply: {"ok":false}'), { status: 422, body: { error: 'checks_failed', issues: [
    { check: 'owner-words', path: 'nodes[1].type', message: 'The step type «git» cannot be saved from this window.' },
    { check: 'owner-words', path: 'weave.nodes[1].command', message: 'A command or code cannot be saved in a weave.' },
  ] } });
  expect(saveRefusal(refused, draft, 'ko')).toBe('이 단계는 이 앱에서 저장할 수 없습니다: push');
  expect(saveRefusal(refused, draft, 'en')).toBe('This step cannot be saved from this app: push');
  // 12-24 on the test Mac: one wrong step gave the checker's own Korean line above the plain one, on an English screen too
  const internal = { check: 'lower', path: 'g.yaml/nodes/1/hitl', message: 'hitl 옵션은 type: hitl 에서만 허용된다' };
  for (const [locale, words] of [['ko', '이 단계는 이 앱에서 저장할 수 없습니다: push'], ['en', 'This step cannot be saved from this app: push']] as const)
    expect(saveRefusal({ status: 422, body: { issues: [internal, { check: 'owner-words', path: 'nodes[1]', message: 'x' }] } }, draft, locale)).toBe(words);
  expect(saveRefusal({ status: 422, body: { issues: [internal] } }, draft, 'en')).toBe('Something in this step does not fit: push');
  const top = { status: 422, body: { issues: [{ check: 'owner-words', path: 'plugins', message: 'x' }] } };
  expect(saveRefusal(top, draft, 'ko')).toBe('이 부분은 이 앱에서 저장할 수 없습니다: plugins');
  const stale = Object.assign(new Error('nexus 409 on /v1/graphs/g/v2/apply: {}'), { status: 409, body: { error: 'stale_base' } });
  expect(saveRefusal(stale, draft, 'ko')).toBe('저장하지 못했습니다. 여는 동안 다른 곳에서 바뀌었습니다. 목록에서 다시 열어 주세요.');
  for (const locale of ['ko', 'en']) {
    const words = saveRefusal(Object.assign(new Error('nexus 500 on /v1/x: {}'), { status: 500, body: {} }), draft, locale);
    expect(words).not.toMatch(/nexus|\/v1|[{}]/);
    expect(saveRefusal(new Error('fetch failed: https://127.0.0.1/v1 {"a":1}'), draft, locale)).not.toMatch(/https|[{}]/);
  }
});
