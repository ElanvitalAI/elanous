// COEVO-CHAT-CARD-THREE-DOORS — a correction the daemon did not keep stays in the box with its error, ready to send again.
import { expect, test } from 'bun:test';
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act, create } from 'react-test-renderer';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import { outputCardFromToolOutput, type OutputCard } from '@/lib/output-card';
import { OutputCardView } from './OutputCardView';

const card = {
  kind: 'rtcu.output-card@1', status: 'done', title: 'Format the heading', app: 'Notes', result: 'Done',
  ref: { graph: 'chat', run: 'r1', node: 'hand' }, irreversible: [],
  buttons: [{ door: 'recipe', label: 'Save as recipe', runId: 'r1', disabled: false }],
  evidence: { mode: 'dry-run', steps: 1, frameHashes: [], stopReason: 'done', startedAt: null, endedAt: null },
  replay: { label: '과정 보기', href: 'elanous://rtcu-replay?run=r1' }, focus: { before: 'a', after: 'a', changed: false }, // non-empty href (PR: /runs/r1)
} as unknown as OutputCard;

test('a failed correction keeps the typed text and shows the error; the retry clears it once kept', async () => {
  let calls = 0;
  const client = { fetchJson: async () => { calls++; if (calls === 1) throw new Error('network down'); return {}; } };
  let view!: ReturnType<typeof create>;
  await act(async () => { view = create(<DaemonContext.Provider value={{ client } as never}><OutputCardView card={card} /></DaemonContext.Provider>); });
  const input = () => view.root.findByProps({ 'aria-label': 'Correction' });
  const submit = () => view.root.findByProps({ 'data-output-card-correction': true }).props.onSubmit({ preventDefault() {} });
  await act(async () => { input().props.onChange({ target: { value: 'Use the second heading' } }); });
  await act(async () => { await submit(); });
  expect(input().props.value).toBe('Use the second heading');
  expect(JSON.stringify(view.toJSON())).toContain('network down');
  await act(async () => { await submit(); });
  expect(calls).toBe(2);
  expect(input().props.value).toBe('');
  await act(async () => view.unmount());
});

test('text typed while a correction is in flight stays; a blocked card keeps its correction box closed', async () => {
  let answer!: () => void;
  const client = { fetchJson: () => new Promise(resolve => { answer = () => resolve({}); }) };
  let view!: ReturnType<typeof create>;
  await act(async () => { view = create(<DaemonContext.Provider value={{ client } as never}><OutputCardView card={card} /></DaemonContext.Provider>); });
  const input = () => view.root.findByProps({ 'aria-label': 'Correction' });
  await act(async () => { input().props.onChange({ target: { value: 'first' } }); });
  let sent!: Promise<unknown>;
  await act(async () => { sent = view.root.findByProps({ 'data-output-card-correction': true }).props.onSubmit({ preventDefault() {} }); });
  await act(async () => { input().props.onChange({ target: { value: 'first ' } }); });
  await act(async () => { answer(); await sent; });
  expect(input().props.value).toBe('first ');
  await act(async () => view.unmount());
  const failed = { ...card, status: 'failed', blocked: { what: 'Sign in', humanAction: 'Sign in to Notes' } } as unknown as OutputCard;
  await act(async () => { view = create(<DaemonContext.Provider value={{ client } as never}><OutputCardView card={failed} /></DaemonContext.Provider>); });
  expect(input().props.disabled).toBe(true);
  await act(async () => view.unmount());
});

test('cross-computer cards show observed leg statuses before closed details', async () => {
  const multi = { ...card, result: 'E-ARTIFACT-REF', legs: [
    { os: 'windows', app: 'Excel', status: 'done' },
    { os: 'macos', app: 'Keynote', status: 'skipped' },
  ] } as unknown as OutputCard;
  let view!: ReturnType<typeof create>;
  await act(async () => { view = create(<OutputCardView card={multi} />); });
  expect(view.root.findByProps({ 'data-cross-os-result': true }).children.join('')).toBe('The work finished.');
  const section = view.root.findByProps({ 'data-elanous-output-card': true });
  expect(section.children.map(child => typeof child === 'string' ? child : child.type)).toEqual(['div', 'div', 'div', 'details']);
  const details = view.root.findByType('details');
  expect(details.props.open).toBeUndefined();
  expect(JSON.stringify(section.children.slice(0, 3).map(child => typeof child === 'string' ? child : child.children))).toContain('Mac · Keynote — Not started');
  expect(details.findByProps({ 'data-output-card-result': true }).children.join('')).toBe('E-ARTIFACT-REF');
  await act(async () => view.unmount());
});

test('cross-computer summary and a real result link remain visible together', async () => {
  const multi = { ...card, artifactRef: { where: '/tmp/table.csv', what: 'table.csv' }, legs: [
    { os: 'windows', host: 'vm-1', app: 'Excel', status: 'done', step: 'win-hand', reason: 'Saved table.csv' },
    { os: 'macos', host: 'mac-1', app: 'Pages', status: 'done', step: 'mac-hand', reason: 'Imported table.csv' },
  ] } as unknown as OutputCard;
  let view!: ReturnType<typeof create>;
  await act(async () => { view = create(<OutputCardView card={multi} />); });
  const section = view.root.findByProps({ 'data-elanous-output-card': true });
  expect(section.findByProps({ 'data-cross-os-result': true }).children.join('')).toBe('The work finished.');
  const link = section.findByProps({ 'data-output-card-result-link': true });
  expect(link.props.href).toBe('file:///tmp/table.csv');
  expect(link.children.join('')).toBe('Open result: table.csv');
  expect(section.children).toContain(link);
  expect(section.findByType('details').props.open).toBeUndefined();
  await act(async () => view.unmount());
});

test('a card-shaped tool answer missing a field the card view reads is ignored, not drawn', () => {
  expect(outputCardFromToolOutput(JSON.stringify(card))).toEqual(card);
  const { replay: _replay, ...noReplay } = card as unknown as Record<string, unknown>;
  expect(outputCardFromToolOutput(JSON.stringify(noReplay))).toBeNull();
  // «See the steps» without an address leads nowhere (#54543).
  expect(outputCardFromToolOutput(JSON.stringify({ ...card, replay: { label: '과정 보기', href: ' ' } }))).toBeNull();
  expect(outputCardFromToolOutput({ ...card, buttons: [{ door: 'recipe' }] })).toBeNull();
  expect(outputCardFromToolOutput({ ...card, blocked: { what: 'x' } })).toBeNull();
});

test('each live door opens its destination on success and stays closed on failure', async () => {
  const threeDoors = {
    ...card,
    buttons: [
      { door: 'recipe', label: 'Save as recipe', runId: 'r1', disabled: false },
      { door: 'weave', label: 'Open in Weave', runId: 'r1', disabled: false },
      { door: 'video', label: 'Make video', runId: 'r1', disabled: false },
    ],
  } as unknown as OutputCard;
  let failNext = false;
  const client = {
    fetchJson: async (_path: string, init: RequestInit) => {
      if (failNext) throw new Error('door refused');
      const { event } = JSON.parse(String(init.body)) as { event: { door: string } };
      if (event.door === 'recipe') return { runId: 'r1', kind: 'recipe', payload: { goal: 'Format the heading', target_app: 'Notes', irreversible: [], source: card.ref, replay: 'elanous://rtcu-replay?run=r1' } };
      if (event.door === 'weave') return { runId: 'r1', kind: 'weave', payload: { graph: { id: 'screen-recipe', purpose: 'Format the heading' }, entry: 'preview', nodes: [{ id: 'preview', type: 'computer-use', with: { target_app: 'Notes', goal: 'Format the heading' } }] } };
      return { runId: 'r1', kind: 'video', payload: { brief: { goal: 'Format the heading', seconds: 6, aspect: '16:9' }, scenes: [{ id: 'preview', shots: [{ id: 'screen', dur_s: 6, action: 'Notes — Format the heading', camera: { move: 'locked', lens: '35mm', framing: 'wide' } }] }] } };
    },
  };
  let view!: ReturnType<typeof create>;
  await act(async () => { view = create(<DaemonContext.Provider value={{ client } as never}><OutputCardView card={threeDoors} /></DaemonContext.Provider>); });
  for (const door of ['recipe', 'weave', 'video'] as const) {
    await act(async () => { await view.root.findByProps({ 'data-output-card-door': door }).props.onClick(); });
    expect(view.root.findByProps({ 'data-output-card-destination': door }).props['data-run-id']).toBe('r1');
  }
  await act(async () => { view.root.findByProps({ 'data-output-card-destination': 'video' }).props.onKeyDown({ key: 'Escape' }); });
  expect(view.root.findAllByProps({ 'data-output-card-destination': 'video' })).toHaveLength(0);
  failNext = true;
  await act(async () => { await view.root.findByProps({ 'data-output-card-door': 'recipe' }).props.onClick(); });
  expect(view.root.findAllByProps({ 'data-output-card-destination': 'recipe' })).toHaveLength(0);
  await act(async () => view.unmount());
});

test('two-computer card renders one plain sentence and result link or no-result message in EN and KO', async () => {
  const prevNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const setLang = (language: string) => Object.defineProperty(globalThis, 'navigator', { configurable: true, writable: true, value: { language, platform: 'MacIntel', userAgent: 'Mozilla/5.0' } });
  const twoComputerDone = {
    ...card,
    legs: [
      { os: 'windows', host: 'vm-1', app: 'Excel', status: 'done', step: 'win-hand', reason: 'Saved table.csv' },
      { os: 'macos', host: 'mac-1', app: 'Pages', status: 'done', step: 'mac-hand', reason: 'Imported table.csv' },
    ],
    artifactRef: { id: 'a1', what: 'table.csv', app: 'Excel', where: '/tmp/table.csv', os: 'macos' },
  } as unknown as OutputCard;
  const twoComputerStopped = {
    ...card,
    status: 'needs-human',
    blocked: { what: 'Stopped', humanAction: 'Retry' },
    legs: [
      { os: 'windows', host: 'vm-1', app: 'Excel', status: 'stopped', step: 'stop', reason: 'Stopped before the Windows VM hand started' },
      { os: 'macos', host: 'mac-1', app: 'Pages', status: 'skipped', step: 'artifact-ref', reason: 'Mac step skipped because the Windows VM step did not finish' },
    ],
  } as unknown as OutputCard;
  try {
    for (const [lang, linkText, noResultText, macDone] of [
      ['en-US', 'Open result: table.csv', 'No result file was left.', 'Imported table.csv (completed)'],
      ['ko-KR', '결과 열기: table.csv', '결과 파일이 없습니다.', 'table.csv 파일을 가져왔습니다 (완료)'],
    ] as const) {
      setLang(lang);
      let view!: ReturnType<typeof create>;
      await act(async () => { view = create(<OutputCardView card={twoComputerDone} />); });
      expect(view.root.findByProps({ 'data-output-card-result': true }).children.join('')).toContain(macDone);
      const links = view.root.findAllByType('a');
      expect(links).toHaveLength(1);
      expect(links[0]!.props.href).toBe('file:///tmp/table.csv');
      expect(links[0]!.children.join('')).toBe(linkText);
      expect(view.root.findAllByProps({ 'data-output-card-no-result': true })).toHaveLength(0);
      await act(async () => view.unmount());

      await act(async () => { view = create(<OutputCardView card={twoComputerStopped} />); });
      expect(view.root.findAllByType('a')).toHaveLength(0);
      expect(view.root.findByProps({ 'data-output-card-no-result': true }).children.join('')).toBe(noResultText);
      await act(async () => view.unmount());
    }
  } finally {
    if (prevNav) Object.defineProperty(globalThis, 'navigator', prevNav);
    else Reflect.deleteProperty(globalThis, 'navigator');
  }
});
