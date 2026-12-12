// WEAVE-FREEZE-APPEND (PWA wiring) — the run-end strip renders what the daemon's freeze door returns and sends choices
// back through it; [적용] carries the exact proposal text it showed and is never shown to a non-person viewer.
import { afterAll, expect, test } from 'bun:test';
import { act, create, type ReactTestInstance } from 'react-test-renderer';
import type { WeaveFreezeDoorResponse } from '@/nexus/client';
import { WeaveFreezeStrip, type WeaveFreezeClient } from './WeaveFreezeStrip';

const globals = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
const previousAct = globals.IS_REACT_ACT_ENVIRONMENT;
globals.IS_REACT_ACT_ENVIRONMENT = true;
afterAll(() => { if (previousAct === undefined) delete globals.IS_REACT_ACT_ENVIRONMENT; else globals.IS_REACT_ACT_ENVIRONMENT = previousAct; });

const strip: Extract<WeaveFreezeDoorResponse, { choice: 'strip' }> = {
  ok: true, choice: 'strip', canonHash: 'h0', refused: [],
  strip: {
    graphId: 'g', runId: 'r', title: '이 런에서 생긴 변경 2', choices: ['once', 'freeze', 'discard'], defaultChoice: 'once',
    changes: [
      { kind: 'node-added', eventId: 'x-add', node: 'x', type: 'gate', reason: 'x needed', by: 'loop:k', discardedBefore: false },
      { kind: 'edge-rerouted', eventId: 'x-in', from: 'n0', outcome: 'ok', was: 'n1', to: 'x', reason: 'via x', by: 'loop:k', discardedBefore: true },
    ],
  },
};

function fake(applicable: boolean) {
  const posts: unknown[] = [];
  const client: WeaveFreezeClient = {
    getWeaveFreeze: async () => strip,
    postWeaveFreeze: async (_id, _run, body) => {
      posts.push(body);
      if (body.choice === 'freeze') return { ok: true, choice: 'freeze', digest: 'd1', proposal: { choice: 'freeze', graphId: 'g', runId: 'r', baseYaml: 'base', nextYaml: 'folded-by-daemon', issues: applicable ? [] : [{ check: 'freeze-scope', path: 'purpose', message: 'purpose changed' }], applicable } };
      if (body.choice === 'apply') return { ok: true, choice: 'apply', hash: 'h1abcdef012345', seq: 1, why: 'freeze run r · promoted_from: [r]' };
      if (body.choice === 'discard') return { ok: true, choice: 'discard', tombstones: 2 };
      return { ok: true, choice: 'once' };
    },
  };
  return { client, posts };
}

const text = (node: ReactTestInstance): string => node.children.map((c) => typeof c === 'string' ? c : text(c)).join('');
const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
const button = (root: ReactTestInstance, label: string) => root.findAllByType('button').find((b) => text(b) === label);

test('strip rows · [굳히기] shows the proposal · [적용] sends the shown text · onApplied gets the new version', async () => {
  const { client, posts } = fake(true);
  const applied: string[] = [];
  let r!: ReturnType<typeof create>;
  await act(async () => { r = create(<WeaveFreezeStrip graphId="g" runId="r" client={client} onApplied={(h) => applied.push(h)} />); });
  await flush();
  expect(text(r.root.findByType('strong'))).toBe('이 런에서 생긴 변경 2');
  expect(r.root.findAllByType('li').map(text)).toEqual(['+ x (gate)', 'n0:ok n1 → x · 버린 적 있음']);
  expect(button(r.root, '적용')).toBeUndefined();
  await act(async () => { button(r.root, '굳히기')!.props.onClick(); });
  await flush();
  expect(button(r.root, '적용')!.props.disabled).toBe(false);
  // The person reads the exact text [적용] will confirm.
  const shown = text(r.root.findByProps({ 'aria-label': '제안 본문' }));
  expect(shown).toBe('folded-by-daemon');
  await act(async () => { button(r.root, '적용')!.props.onClick(); });
  await flush();
  expect(posts).toEqual([{ choice: 'freeze' }, { choice: 'apply', confirm: shown }]);
  expect(applied).toEqual(['h1abcdef012345']);
  expect(text(r.root.findByProps({ role: 'status' }))).toContain('h1abcdef0123');
  await act(async () => r.unmount());
});

test('a refused proposal keeps [적용] disabled with the reason; a supervisor viewer never sees [적용]; [버리기]/[이번만] go through the door', async () => {
  const refused = fake(false);
  let r!: ReturnType<typeof create>;
  await act(async () => { r = create(<WeaveFreezeStrip graphId="g" runId="r" client={refused.client} />); });
  await flush();
  await act(async () => { button(r.root, '굳히기')!.props.onClick(); });
  await flush();
  expect(button(r.root, '적용')!.props.disabled).toBe(true);
  expect(button(r.root, '적용')!.props.title).toContain('freeze-scope');
  await act(async () => r.unmount());

  const supervisor = fake(true);
  await act(async () => { r = create(<WeaveFreezeStrip graphId="g" runId="r" client={supervisor.client} viewer={{ kind: 'supervisor' }} />); });
  await flush();
  await act(async () => { button(r.root, '굳히기')!.props.onClick(); });
  await flush();
  expect(button(r.root, '적용')).toBeUndefined();
  await act(async () => { button(r.root, '버리기')!.props.onClick(); });
  await flush();
  expect(supervisor.posts.at(-1)).toEqual({ choice: 'discard' });
  expect(text(r.root.findByProps({ role: 'status' }))).toContain('2건');
  await act(async () => r.unmount());

  const once = fake(true);
  await act(async () => { r = create(<WeaveFreezeStrip graphId="g" runId="r" client={once.client} />); });
  await flush();
  await act(async () => { button(r.root, '이번만')!.props.onClick(); });
  await flush();
  expect(once.posts).toEqual([{ choice: 'once' }]);
  await act(async () => r.unmount());
});

test('a run whose events could not be folded shows why, instead of «nothing changed»', async () => {
  const client: WeaveFreezeClient = {
    getWeaveFreeze: async () => ({ ok: true, choice: 'strip', strip: null, canonHash: 'h0', refused: [{ eventId: 'bad-1', reason: 'no target ghost' }] }),
    postWeaveFreeze: async () => { throw new Error('not used'); },
  };
  let r!: ReturnType<typeof create>;
  await act(async () => { r = create(<WeaveFreezeStrip graphId="g" runId="r" client={client} />); });
  await flush();
  expect(text(r.root.findByProps({ 'aria-label': '접지 못한 런 사건' }))).toBe('bad-1: no target ghost');
  await act(async () => r.unmount());
});
