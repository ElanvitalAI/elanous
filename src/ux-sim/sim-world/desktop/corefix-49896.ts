import { createRequire } from 'node:module';
import type { SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-49896', title: 'Replay switches between cards and does not reopen on run reuse',
  async run() {
    const { createElement } = requirePwa('react');
    const { act, create } = requirePwa('react-test-renderer');
    const { ChatMessageView } = await import('../../../../apps/pwa/src/components/chat/ChatMessage');
    const { ReplayTabHost } = await import('../../../../apps/pwa/src/components/views/ReplayTabHost');
    const globals = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const old = globals.IS_REACT_ACT_ENVIRONMENT; globals.IS_REACT_ACT_ENVIRONMENT = true;
    const card = (run: string) => ({ kind: 'rtcu.output-card@1', status: 'done', title: run, app: 'Notes', result: 'Done', ref: { graph: 'chat', run, node: 'hand' }, irreversible: [], buttons: [], evidence: { mode: 'dry-run', steps: 1, frameHashes: [], stepLines: ['recorded'], stopReason: 'done', startedAt: null, endedAt: null }, replay: { label: '과정 보기', href: '' }, focus: { before: 'a', after: 'a', changed: false } });
    const a = card('A'), b = card('B');
    const message = (value: ReturnType<typeof card>) => createElement(ChatMessageView, { minimal: true, message: { id: 'message-' + value.ref.run, role: 'assistant', text: '', timestamp: 0, blocks: [{ kind: 'output_card', card: value }] } });
    let tree: ReturnType<typeof create> | undefined;
    const failures: string[] = [];
    const check = (part: string, actual: unknown, expected: unknown) => { if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`); };
    try {
      await act(async () => { tree = create(createElement(ReplayTabHost, null, message(a), message(b))); });
      const buttons = () => tree!.root.findAllByProps({ 'data-output-card-replay': true });
      await act(async () => { buttons()[0].props.onClick(); });
      check('C1 first card opens run A', tree!.root.findAllByProps({ role: 'tab' }).map((tab: { props: { children: unknown } }) => tab.props.children), ['View process · A']);
      check('C1 first card shows recorded process', tree!.root.findAllByProps({ 'data-replay-step': true }).length, 1);
      await act(async () => { buttons()[1].props.onClick(); });
      check('E1 second card replaces A with B', tree!.root.findAllByProps({ role: 'tab' }).map((tab: { props: { children: unknown } }) => tab.props.children), ['View process · B']);
      check('E1 no card tool is invoked when replay opens', tree!.root.findAllByProps({ 'data-output-card-destination': 'recipe' }).length, 0);
      check('C1 two cards open one replay', tree!.root.findAllByProps({ 'data-view-kind': 'rtcu-replay' }).length, 1);
      check('U1 replay is in the shared tab strip', tree!.root.findAllByProps({ 'data-view-tab-strip': '' }).length, 1);
      await act(async () => { tree!.unmount(); tree = create(createElement(ReplayTabHost, null, message(a))); });
      await act(async () => { tree!.root.findByProps({ 'data-output-card-replay': true }).props.onClick(); });
      await act(async () => { tree!.update(createElement(ReplayTabHost, null, message(b))); });
      await act(async () => { tree!.update(createElement(ReplayTabHost, null, message(a))); });
      check('E1 A-B-A stays closed', tree!.root.findAllByProps({ 'data-view-kind': 'rtcu-replay' }).length, 0);
      await act(async () => { tree!.root.findByProps({ 'data-output-card-replay': true }).props.onClick(); });
      check('U1 clicking A again opens A in the shared tab', tree!.root.findAllByProps({ role: 'tab' }).map((tab: { props: { children: unknown } }) => tab.props.children), ['View process · A']);
      return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
    } finally { if (tree) await act(async () => tree!.unmount()); globals.IS_REACT_ACT_ENVIRONMENT = old; }
  },
}];
