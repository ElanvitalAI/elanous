import assert from 'node:assert/strict';
import { writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { runOutputFirstCard } from '../../../rtcu/output-first-card.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const cases = ['recorded', 'empty', 'changed-run'] as const;
const replayCases: readonly SimWorldScenario[] = cases.map(kind => ({
  id: `GOAL-RTCU-CARD-PROCESS-REPLAY-VIEW-PROOF${kind === 'recorded' ? '' : `-${kind.toUpperCase()}`}`,
  title: `Card click opens view@1 recorded process: ${kind}`,
  async run(ctx) {
    const { createElement } = requirePwa('react');
    const { act, create } = requirePwa('react-test-renderer');
    const component = '../../../../apps/pwa/src/components/chat/blocks/OutputCardView.tsx';
    const { OutputCardView } = await import(new URL(component, import.meta.url).href);
    const adapter = '../../../../apps/pwa/src/lib/output-card.ts';
    const { outputCardFromToolOutput } = await import(new URL(adapter, import.meta.url).href);
    let tree: ReturnType<typeof create> | undefined;
    let calls = 0;
    const deviceFile = join(ctx.universeRoot, `replay-device-${kind}.json`);
    writeFileSync(deviceFile, JSON.stringify({ ok: kind !== 'empty', outcome: kind === 'empty' ? 'needs-human' : 'done', evidence: {
      mode: 'dry-run', lines: kind === 'empty' ? [] : ['click 12 34', 'type Heading', 'cleanup: closed'],
      frameHashes: kind === 'empty' ? [] : ['frame-before', 'frame-after'],
      stopReason: kind === 'empty' ? 'supervisor: repeated-action' : 'done',
    } }));
    const globals = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const prior = globals.IS_REACT_ACT_ENVIRONMENT;
    globals.IS_REACT_ACT_ENVIRONMENT = true;
    try {
      const card = await runOutputFirstCard({ say: 'Format a heading', app: 'Synthetic notes' },
        { graph: 'replay-sim', run: `run-${ctx.seed}`, node: 'hand' }, {
          focus: { current: () => 'unchanged' },
          provider: async () => {
            calls++;
            return JSON.parse(readFileSync(deviceFile, 'utf8'));
          },
        });
      assert.equal(outputCardFromToolOutput({ card }), card);
      assert.ok(!JSON.stringify(card).includes('Heading'));
      assert.ok(!JSON.stringify(card).includes('click 12 34'));
      assert.equal(outputCardFromToolOutput({ ...card, evidence: { ...card.evidence, stepLines: [null] } }), null);
      await act(async () => { tree = create(createElement(OutputCardView, { card })); });
      const click = async (label: string) => act(async () => {
        tree!.root.findAllByType('button').find((b: { props: { children: unknown } }) => b.props.children === label).props.onClick();
      });
      const open = async () => act(async () => { tree!.root.findByProps({ 'data-output-card-replay': true }).props.onClick(); });
      await open(); await open();
      assert.equal(tree!.root.findAllByProps({ 'data-view': 'view@1' }).length, 1);
      assert.equal(tree!.root.findAllByProps({ role: 'tab' }).length, 1);
      assert.equal(tree!.root.findByProps({ 'data-view-kind': 'rtcu-replay' }).props['data-view'], 'view@1');
      if (kind === 'empty') {
        assert.match(JSON.stringify(tree!.toJSON()), /No recorded steps are available/);
        assert.match(JSON.stringify(tree!.toJSON()), /No recorded frames are available/);
        assert.ok(JSON.stringify(tree!.toJSON()).includes(card.blocked!.humanAction));
        assert.equal(tree!.root.findAllByProps({ 'data-replay-step': true }).length, 0);
      } else {
        assert.match(JSON.stringify(tree!.root.findByProps({ 'data-replay-step': true }).props.children), /Pointer action/);
        await click('Next step');
        assert.match(JSON.stringify(tree!.root.findByProps({ 'data-replay-step': true }).props.children), /Text entry/);
        assert.equal(tree!.root.findAllByType('button').find((b: { props: { children: unknown } }) => b.props.children === 'Next step').props.disabled, true);
        assert.ok(!JSON.stringify(tree!.toJSON()).includes('cleanup: closed'));
        if (kind === 'changed-run') {
          const next = { ...card, ref: { ...card.ref, run: 'replacement' }, evidence: { ...card.evidence, stepLines: ['new first step'] } };
          await act(async () => { tree!.update(createElement(OutputCardView, { card: next })); });
          assert.equal(tree!.root.findAllByProps({ 'data-view': 'view@1' }).length, 0);
          await open();
          assert.match(JSON.stringify(tree!.root.findByProps({ 'data-replay-step': true }).props.children), /new first step/);
          assert.ok(!JSON.stringify(tree!.toJSON()).includes('Text entry'));
        } else {
          await click('Previous step');
          assert.match(JSON.stringify(tree!.root.findByProps({ 'data-replay-step': true }).props.children), /Pointer action/);
        }
      }
      await click('Close process');
      assert.equal(tree!.root.findAllByProps({ 'data-view': 'view@1' }).length, 0);
      assert.equal(calls, 1); // Viewing recorded evidence must never execute a second computer action.
      ctx.recorder.event('rtcu.process-replay', { case: kind, status: 'green' });
      return { ok: true };
    } catch (error) { return simWorldFailure('Process replay failed', String(error)); }
    finally {
      if (tree) await act(async () => tree!.unmount());
      globals.IS_REACT_ACT_ENVIRONMENT = prior;
    }
  },
}));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RTCU-CARD-PROCESS-REPLAY-VIEW',
  title: 'Card process replay opens recorded view',
  async run(ctx) {
    for (const scenario of replayCases) {
      const result = await scenario.run(ctx);
      if (!result.ok) return result;
    }
    return { ok: true };
  },
}];
