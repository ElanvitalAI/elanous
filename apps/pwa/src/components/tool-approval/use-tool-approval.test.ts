import { screenWords } from '../../lib/screen-words';
import { afterAll, expect, mock, test } from 'bun:test';
import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import type { AcpConnection, AcpRequestHandler, AcpStateHandler } from '@/lib/daemon-client';
import * as dialogModule from '@/components/ui/dialog';
import * as buttonModule from '@/components/ui/button';
import { useToolApproval, type ToolApprovalRequest } from './use-tool-approval';
import { ToolApprovalSheet } from './ToolApprovalSheet';
const originalDialog = { ...dialogModule };
const originalButton = { ...buttonModule };
afterAll(() => {
  mock.module('@/components/ui/dialog', () => originalDialog);
  mock.module('@/components/ui/button', () => originalButton);
});

mock.module('@/components/ui/dialog', () => Object.fromEntries(
  ['Dialog', 'DialogContent', 'DialogDescription', 'DialogFooter', 'DialogHeader', 'DialogTitle'].map(
    (key) => [key, (props: React.PropsWithChildren<Record<string, unknown>>) => React.createElement(key, props, props.children)],
  ),
));
mock.module('@/components/ui/button', () => ({ Button: (props: React.PropsWithChildren<Record<string, unknown>>) => React.createElement('button', props, props.children) }));

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
type Hook = ReturnType<typeof useToolApproval>;
const options = [
  { kind: 'allow_once', optionId: 'a-1' },
  { kind: 'allow_always', optionId: 'a-all' },
  { kind: 'reject_once', optionId: 'r-1' },
];
const request = (tool = 'Write', sessionId = 's1') => ({
  sessionId, toolCall: { toolCallId: 'call-1', title: tool, rawInput: { file_path: '/private/secret' } }, options,
});

function mount(sessionId: string | null = 's1') {
  let handler: AcpRequestHandler | undefined;
  let stateHandler: AcpStateHandler | undefined;
  const acp = {
    onRequest: (method: string, callback: AcpRequestHandler) => {
      expect(method).toBe('session/request_permission');
      handler = callback;
      return () => { handler = undefined; };
    },
    onState: (callback: AcpStateHandler) => { stateHandler = callback; return () => { stateHandler = undefined; }; },
  } as AcpConnection;
  let latest!: Hook;
  const Host = ({ sid }: { sid: string | null }) => {
    latest = useToolApproval({ acp, sessionId: sid });
    return null;
  };
  let renderer!: ReactTestRenderer;
  act(() => { renderer = create(React.createElement(Host, { sid: sessionId })); });
  return {
    get hook() { return latest; },
    receive: (raw: unknown) => { if (!handler) throw new Error('handler missing'); return handler(raw); },
    changeSession: (sid: string | null) => act(() => renderer.update(React.createElement(Host, { sid }))),
    close: () => act(() => stateHandler?.('CLOSED')),
    unmount: () => act(() => renderer.unmount()),
  };
}

test('sheet presents tool, 80-character argument summary, collapsed details, time and three choices', () => {
  let renderer!: ReactTestRenderer;
  const rawInput = { command: 'x'.repeat(90) };
  const req: ToolApprovalRequest = { ...request('Bash'), toolCall: { ...request().toolCall, title: 'Bash', rawInput }, options: [
    { kind: 'allow_once', optionId: 'a-1' }, { kind: 'allow_always', optionId: 'a-all' }, { kind: 'reject_once', optionId: 'r-1' },
  ] };
  const chosen: string[] = [];
  act(() => { renderer = create(React.createElement(ToolApprovalSheet, {
    request: req, receivedAt: Date.now(), onChoose: (displayed: ToolApprovalRequest, choice: string) => { expect(displayed).toBe(req); chosen.push(choice); }, onCancel: (displayed: ToolApprovalRequest) => { expect(displayed).toBe(req); chosen.push('cancelled'); },
  })); });
  const dialog = renderer.root.findByType('Dialog' as never);
  expect(dialog.props.open).toBe(true);
  const summary = renderer.root.findAllByType('p').find((node) => node.props.title);
  expect(summary?.props.children).toBe('x'.repeat(80));
  expect(renderer.root.findByType('details').props.children[0].props.children).toBe('Details');
  expect(renderer.root.findByType('pre').props.children).toContain('x'.repeat(90));
  expect(renderer.root.findAllByType('p').some(node => String(node.props.children).includes('Time left:'))).toBe(true);
  expect(renderer.root.findAllByType('button').map(node => node.props.children)).toEqual(['Allow once', 'Always allow this tool', 'Reject']);
  for (const button of renderer.root.findAllByType('button')) button.props.onClick();
  expect(chosen).toEqual(['allow_once', 'allow_always', 'reject_once']);
  dialog.props.onOpenChange(false);
  expect(chosen.at(-1)).toBe('cancelled');
  act(() => renderer.unmount());
});

test('the approval card has its own Stop: it ends the answer first, then closes the card', () => {
  let renderer!: ReturnType<typeof create>;
  const done: string[] = [];
  act(() => { renderer = create(React.createElement(ToolApprovalSheet, {
    request: request() as ToolApprovalRequest, receivedAt: Date.now(), onChoose: () => done.push('chosen'),
    onStop: () => done.push('stop'), onCancel: () => done.push('closed'),
  })); });
  renderer.root.findAllByType('button').find((node) => node.props.children === 'Stop answer')!.props.onClick();
  expect(done).toEqual(['stop', 'closed']);
  act(() => renderer.unmount());
});

test('request opens sheet; each button returns its actual optionId', async () => {
  const ui = mount();
  for (const [choice, id] of [['allow_once', 'a-1'], ['allow_always', 'a-all'], ['reject_once', 'r-1']] as const) {
    let answer!: Promise<unknown>;
    act(() => { answer = Promise.resolve(ui.receive(request())); });
    expect(ui.hook.pendingRequest?.toolCall.title).toBe('Write');
    act(() => ui.hook.choose(ui.hook.pendingRequest!, choice));
    expect(await answer).toEqual({ outcome: { outcome: 'selected', optionId: id } });
    expect(ui.hook.pendingRequest).toBeNull();
  }
  ui.unmount();
});

test('close, session change, transport close and unmount cancel pending work', async () => {
  for (const end of ['cancel', 'change', 'close', 'unmount'] as const) {
    const ui = mount();
    let answer!: Promise<unknown>;
    act(() => { answer = Promise.resolve(ui.receive(request())); });
    if (end === 'cancel') act(() => ui.hook.cancel(ui.hook.pendingRequest!));
    if (end === 'change') ui.changeSession('s2');
    if (end === 'close') ui.close();
    if (end === 'unmount') ui.unmount();
    expect(await answer).toEqual({ outcome: { outcome: 'cancelled' } });
    if (end !== 'unmount') ui.unmount();
  }
});

test('approval expires after 60 seconds and a late click cannot change the cancellation', async () => {
  const ui = mount();
  const originalSetTimeout = globalThis.setTimeout;
  let expire: (() => void) | undefined;
  let delay: number | undefined;
  globalThis.setTimeout = ((callback: () => void, ms: number) => {
    expire = callback;
    delay = ms;
    return 1 as unknown as ReturnType<typeof setTimeout>;
  }) as typeof setTimeout;
  try {
    let answer!: Promise<unknown>;
    act(() => { answer = Promise.resolve(ui.receive(request())); });
    expect(delay).toBe(60_000);
    expect(ui.hook.pendingRequest?.toolCall.title).toBe('Write');
    const displayed = ui.hook.pendingRequest!;
    act(() => expire?.());
    act(() => ui.hook.choose(displayed, 'allow_once'));
    expect(await answer).toEqual({ outcome: { outcome: 'cancelled' }, _meta: { reason: 'timeout' } });
    expect(ui.hook.pendingRequest).toBeNull();
  } finally {
    globalThis.setTimeout = originalSetTimeout;
    ui.unmount();
  }
});

test('approval telemetry never includes tool arguments', async () => {
  const entries: string[] = [];
  const original = console.debug;
  console.debug = (...args: unknown[]) => { entries.push(JSON.stringify(args)); };
  try {
    const ui = mount();
    let answer!: Promise<unknown>;
    const secret = 'SECRET_TITLE_ARGUMENT_7F92';
    act(() => { answer = Promise.resolve(ui.receive(request(`Write ${secret}`))); });
    act(() => ui.hook.choose(ui.hook.pendingRequest!, 'allow_always'));
    await answer;
    act(() => { answer = Promise.resolve(ui.receive(request(`Write ${secret}`))); });
    act(() => ui.hook.cancel(ui.hook.pendingRequest!));
    await answer;
    await ui.receive(null);
    ui.unmount();
    expect(entries.join(' ')).not.toContain('/private/secret');
    expect(entries.join(' ')).not.toContain(secret);
    expect(entries.join(' ')).toContain('"tool":"unverified"');
    expect(entries.join(' ')).toContain('pwa.tool-approval.requested');
    expect(entries.join(' ')).toContain('pwa.tool-approval.decided');
    expect(entries.join(' ')).not.toContain('pwa.tool-approval.remembered');
    expect(entries.join(' ')).toContain('pwa.tool-approval.cancelled');
  } finally {
    console.debug = original;
  }
});

test('replacement request cancels the previous request', async () => {
  const ui = mount();
  let previous!: Promise<unknown>;
  act(() => { previous = Promise.resolve(ui.receive(request())); });
  let next!: Promise<unknown>;
  act(() => { next = Promise.resolve(ui.receive(request('Bash'))); });
  expect(await previous).toEqual({ outcome: { outcome: 'cancelled' } });
  expect(ui.hook.pendingRequest?.toolCall.title).toBe('Bash');
  act(() => ui.hook.cancel(ui.hook.pendingRequest!));
  expect(await next).toEqual({ outcome: { outcome: 'cancelled' } });
  ui.unmount();
});

test('a stale sheet cannot decide or cancel a replacement even when the call id is reused', async () => {
  const ui = mount();
  let first!: Promise<unknown>;
  act(() => { first = Promise.resolve(ui.receive(request('Write'))); });
  const displayed = ui.hook.pendingRequest!;
  let second!: Promise<unknown>;
  act(() => { second = Promise.resolve(ui.receive({
    ...request('Bash'), options: options.map(o => ({ ...o, optionId: `new-${o.kind}` })),
  })); });
  expect(await first).toEqual({ outcome: { outcome: 'cancelled' } });
  const current = ui.hook.pendingRequest!;
  act(() => {
    ui.hook.choose(displayed, 'allow_always');
    ui.hook.cancel(displayed);
  });
  expect(ui.hook.pendingRequest).toBe(current);
  act(() => ui.hook.choose(current, 'reject_once'));
  expect(await second).toEqual({ outcome: { outcome: 'selected', optionId: 'new-reject_once' } });
  ui.unmount();
});

test('an expired replacement timer cannot cancel the current request', async () => {
  const ui = mount();
  const originalSetTimeout = globalThis.setTimeout;
  const callbacks: Array<() => void> = [];
  globalThis.setTimeout = ((callback: () => void) => {
    callbacks.push(callback);
    return callbacks.length as unknown as ReturnType<typeof setTimeout>;
  }) as typeof setTimeout;
  try {
    let first!: Promise<unknown>;
    act(() => { first = Promise.resolve(ui.receive(request('Write'))); });
    let second!: Promise<unknown>;
    act(() => { second = Promise.resolve(ui.receive(request('Bash'))); });
    expect(await first).toEqual({ outcome: { outcome: 'cancelled' } });
    act(() => callbacks[0]?.());
    expect(ui.hook.pendingRequest?.toolCall.title).toBe('Bash');
    act(() => callbacks[1]?.());
    expect(await second).toEqual({ outcome: { outcome: 'cancelled' }, _meta: { reason: 'timeout' } });
    expect(ui.hook.pendingRequest).toBeNull();
  } finally {
    globalThis.setTimeout = originalSetTimeout;
    ui.unmount();
  }
});

test('malformed or wrong-session request cancels without opening sheet', async () => {
  const ui = mount();
  const throwingShape = Object.defineProperty({}, 'toolCall', { get() { throw new Error('invalid shape'); } });
  for (const raw of [
    null, {}, throwingShape, { ...request(), options: [] },
    { ...request(), options: [...options, { optionId: 'bad', kind: 'unknown' }] },
    { ...request(), options: [options[0], { kind: 'allow_always', optionId: 'a-1' }, options[2]] },
    { ...request(), options: [options[0], options[1], { kind: 'reject_once', optionId: 'a-all' }] },
    { ...request(), toolCall: { title: 'Write' } }, request('Write', 'other'),
  ]) {
    expect(await ui.receive(raw)).toEqual({ outcome: { outcome: 'cancelled' } });
    expect(ui.hook.pendingRequest).toBeNull();
  }
  ui.unmount();
});

test('a card without «always» (money) still opens; without a refusal it does not', async () => {
  const ui = mount();
  void ui.receive({ ...request('Bash'), options: options.filter(o => o.kind !== 'allow_always') });
  await act(async () => {});
  expect(ui.hook.pendingRequest?.options.map(o => o.kind)).toEqual(['allow_once', 'reject_once']);
  act(() => ui.hook.choose(ui.hook.pendingRequest!, 'reject_once'));
  expect(await ui.receive({ ...request('Bash'), options: options.filter(o => o.kind !== 'reject_once') })).toEqual({ outcome: { outcome: 'cancelled' } });
  ui.unmount();
});

test('allow_always selects its option but a matching display title cannot authorize a later call', async () => {
  const ui = mount();
  let first!: Promise<unknown>;
  act(() => { first = Promise.resolve(ui.receive(request('Write'))); });
  act(() => ui.hook.choose(ui.hook.pendingRequest!, 'allow_always'));
  expect(await first).toEqual({ outcome: { outcome: 'selected', optionId: 'a-all' } });
  let second!: Promise<unknown>;
  act(() => { second = Promise.resolve(ui.receive({
    ...request('Write'),
    toolCall: { ...request('Write').toolCall, toolCallId: 'call-2', rawInput: { file_path: '/tmp/other' } },
    options: options.map(o => ({ ...o, optionId: `fresh-${o.kind}` })),
  })); });
  expect(ui.hook.pendingRequest?.toolCall.title).toBe('Write');
  expect(ui.hook.pendingRequest?.toolCall.rawInput).toEqual({ file_path: '/tmp/other' });
  act(() => ui.hook.cancel(ui.hook.pendingRequest!));
  expect(await second).toEqual({ outcome: { outcome: 'cancelled' } });
  let other!: Promise<unknown>;
  act(() => { other = Promise.resolve(ui.receive(request('Bash'))); });
  expect(ui.hook.pendingRequest?.toolCall.title).toBe('Bash');
  act(() => ui.hook.cancel(ui.hook.pendingRequest!));
  expect(await other).toEqual({ outcome: { outcome: 'cancelled' } });
  ui.unmount();
});

test('saved sign-in card shows localized site and field names, three choices and the existing card time (simulated)', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  try {
    for (const language of ['en-US', 'ko-KR']) {
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language } });
      let renderer!: ReactTestRenderer;
      const choices: string[] = [];
      const req: ToolApprovalRequest = { ...request('desktop_browser_fill_credential'), toolCall: {
        toolCallId: 'saved-signin', title: 'desktop_browser_fill_credential', rawInput: { browserConfirmation: {
          kind: 'saved-sign-in', site: 'login.example', button: 'Saved sign-in',
          fields: [{ name: 'Username', value: 'Filled', password: true }, { name: 'Password', value: 'Filled', password: true }],
        } },
      } };
      act(() => { renderer = create(React.createElement(ToolApprovalSheet, {
        request: req, receivedAt: Date.now(), onChoose: (_r, choice) => choices.push(choice), onCancel: () => {},
      })); });
      try {
        expect(renderer.root.findAllByType('button').map(n => n.props.children)).toEqual(language === 'ko-KR'
          ? ['이번만 허용', '이 사이트에서는 항상 허용', '거절'] : ['Allow once', 'Always for this site', 'Reject']);
        const rendered = JSON.stringify(renderer.toJSON());
        expect(rendered).toContain('login.example');
        expect(rendered).toContain(language === 'ko-KR' ? '저장된 로그인 정보를 사용할까요?' : 'Use saved sign-in?');
        expect(rendered).toContain(language === 'ko-KR' ? '사용자 이름' : 'Username');
        expect(rendered).toContain(language === 'ko-KR' ? '비밀번호' : 'Password');
        expect(rendered).toContain(language === 'ko-KR' ? '남은 시간: 60초' : 'Time left: 60s');
        expect(renderer.root.findAllByType('pre')).toHaveLength(0);
        for (const button of renderer.root.findAllByType('button')) button.props.onClick();
        expect(choices).toEqual(['allow_once', 'allow_always', 'reject_once']);
      } finally { act(() => renderer.unmount()); }
    }
  } finally {
    if (original) Object.defineProperty(globalThis, 'navigator', original);
    else Reflect.deleteProperty(globalThis, 'navigator');
  }
});


test('paid card titles follow the screen language and distinguish recovery and unknown prices', async () => {
  expect(screenWords('Generate a 3D model · Costs up to $0.60', true)).toBe('3D 모델 생성 · 최대 $0.60');
  expect(screenWords('Generate a 3D model · Costs up to $0.60', false)).toBe('Generate a 3D model · Costs up to $0.60');
  expect(screenWords('Generate a PNG image · Price not known before running', true)).toBe('PNG 이미지 생성 · 실행 전 가격을 알 수 없음');
  expect(screenWords('Generate a 3D model · No new charge', true)).toBe('3D 모델 생성 · 추가 비용 없음');
  expect(screenWords('Create a tour video from one render · No new charge', true)).toBe('렌더 한 장으로 투어 영상 만들기 · 추가 비용 없음');
});


test('the card expires at the server shared limit and a retry opens a new card', async () => {
  const ui = mount();
  const original = globalThis.setTimeout;
  let expire!: () => void;
  globalThis.setTimeout = ((callback: () => void, ms: number) => {
    expect(ms).toBe(1500); expire = callback; return 1;
  }) as typeof setTimeout;
  try {
    let response!: Promise<unknown>;
    act(() => { response = Promise.resolve(ui.receive({ ...request('Generate a 3D model · Costs up to $0.60'), _meta: { elanousApprovalTimeoutMs: 1500 } })); });
    const first = ui.hook.pendingRequest!;
    expect(first.timeoutMs).toBe(1500);
    act(() => expire());
    expect(await response).toEqual({ outcome: { outcome: 'cancelled' }, _meta: { reason: 'timeout' } });
    expect(ui.hook.pendingRequest).toBeNull();
    act(() => { response = Promise.resolve(ui.receive({ ...request('Generate a 3D model · Costs up to $0.60'), _meta: { elanousApprovalTimeoutMs: 1500 } })); });
    expect(ui.hook.pendingRequest).not.toBe(first);
    act(() => ui.hook.choose(first, 'allow_once'));
    expect(ui.hook.pendingRequest).not.toBeNull();
    act(() => ui.hook.cancel(ui.hook.pendingRequest!)); await response;
  } finally { globalThis.setTimeout = original; ui.unmount(); }
});

test('the rendered paid card shows the translated command and price and only the offered choices', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  try {
    for (const language of ['en-US', 'ko-KR']) {
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language } });
      let renderer!: ReactTestRenderer;
      const paid: ToolApprovalRequest = {
        ...request('Generate a 3D model · Costs up to $0.60'),
        options: [{ kind: 'allow_once', optionId: 'once' }, { kind: 'reject_once', optionId: 'no' }],
      };
      act(() => { renderer = create(React.createElement(ToolApprovalSheet, { request: paid, receivedAt: Date.now(), onChoose() {}, onCancel() {} })); });
      const text = JSON.stringify(renderer.toJSON());
      expect(text).toContain(language === 'ko-KR' ? '3D 모델 생성 · 최대 $0.60' : 'Generate a 3D model · Costs up to $0.60');
      expect(renderer.root.findAllByType('button').map(node => node.props.children)).toEqual(language === 'ko-KR' ? ['이번만 허용', '거절'] : ['Allow once', 'Reject']);
      act(() => renderer.unmount());
    }
  } finally {
    if (original) Object.defineProperty(globalThis, 'navigator', original);
    else Reflect.deleteProperty(globalThis, 'navigator');
  }
});
