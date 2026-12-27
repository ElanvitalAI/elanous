import { screenWords } from '../../lib/screen-words';
import { afterAll, expect, mock, test } from 'bun:test';
import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import type { AcpConnection, AcpRequestHandler, AcpStateHandler } from '@/lib/daemon-client';
import * as dialogModule from '@/components/ui/dialog';
import * as buttonModule from '@/components/ui/button';
import { useToolApproval, type ApprovalChoice, type ToolApprovalRequest } from './use-tool-approval';
import { ToolApprovalSheet } from './ToolApprovalSheet';
import { approvalTitle } from '../chat/approval-title';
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

test('a tool with no name to read cannot be allowed; a tool the app does not know can, by its real name, and «always» only from the second time', () => {
  const chosen: string[] = [];
  const card = (title: string) => {
    const req: ToolApprovalRequest = { ...request(title), toolCall: { ...request().toolCall, title, rawInput: { to: 'a@example.com' } }, options: [
      { kind: 'allow_once', optionId: 'a-1' }, { kind: 'allow_always', optionId: 'a-all' }, { kind: 'reject_once', optionId: 'r-1' },
    ] };
    return React.createElement(ToolApprovalSheet, { request: req, receivedAt: Date.now(), onChoose: (_: ToolApprovalRequest, choice: string) => { chosen.push(choice); }, onCancel: () => {} });
  };
  let renderer!: ReactTestRenderer;
  act(() => { renderer = create(card(' \u200b')); });
  const buttons = () => renderer.root.findAllByType('button').map(node => [String(node.props.children), node.props.disabled === true]);
  const said = () => renderer.root.findAllByType('p').map(node => String(node.props.children));
  expect(buttons()).toEqual([['Allow once', true], ['Always allow this tool', true], ['Reject', false]]);
  expect(said().some(text => text.startsWith('This action has no name'))).toBe(true);

  act(() => renderer.update(card('mailroom.send_letter')));
  expect(renderer.root.findByType('DialogDescription' as never).props.children).toBe('Tool: mailroom.send_letter');
  expect(said()).toContain('This app has no description for this tool yet. Check where the call goes and what it sends.');
  expect(said()).toContain('Called on: mailroom');
  expect(renderer.root.findByType('details').props.open).toBe(true);
  expect(renderer.root.findByType('pre').props.children).toContain('a@example.com');
  expect(buttons()).toEqual([['Allow once', false], ['Reject', false]]);
  act(() => renderer.root.findAllByType('button')[0]!.props.onClick());
  expect(chosen).toEqual(['allow_once']);
  act(() => renderer.update(card('mailroom.read_letter')));
  expect(buttons()).toEqual([['Allow once', false], ['Reject', false]]);
  act(() => renderer.update(card('mailroom.send_letter')));
  expect(buttons()).toEqual([['Allow once', false], ['Always allow this tool', false], ['Reject', false]]);
  act(() => renderer.unmount());
});

test('the tools that ask today are all known to the card, in both languages', () => {
  for (const korean of [false, true]) {
    const words = (text: string, values = {}) => screenWords(text, korean, values);
    for (const name of ['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'apply_patch', 'Bash', 'RunShell', 'exec_command', 'functions.exec_command', 'PtyShellStart', 'PtyShellSend',
      'WebTerminalInput', 'delegate_code_agent', 'cells_send', 'codex command', 'desktop_browser_click', 'Generate a 3D model · Costs up to $0.60']) {
      expect([name, approvalTitle(name, korean, words).described]).toEqual([name, true]);
    }
    expect(approvalTitle('mcp__mailroom__send_letter', korean, words)).toEqual({ label: 'mcp__mailroom__send_letter', unknown: false, described: false, server: 'mailroom' });
    expect(approvalTitle('MailRoomOpen', korean, words)).toEqual({ label: 'MailRoomOpen', unknown: false, described: false });
  }
});

test('an interrupted card offers Resume but cannot approve the old request', () => {
  let renderer!: ReactTestRenderer;
  let resumed = 0;
  let chosen = 0;
  act(() => { renderer = create(React.createElement(ToolApprovalSheet, {
    request: null, interruptedRequest: request() as ToolApprovalRequest, receivedAt: 0,
    onChoose: () => { chosen++; }, onCancel: () => {}, onResume: () => { resumed++; }, onDismissInterrupted: () => {},
  })); });
  const buttons = renderer.root.findAllByType('button');
  expect(buttons.map(node => node.props.children)).toEqual(['Resume', 'Dismiss']);
  act(() => buttons[0]!.props.onClick());
  expect(resumed).toBe(1);
  expect(chosen).toBe(0);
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

test('interrupted approval is cancelled and can only be resumed as a new turn', async () => {
  const ui = mount();
  let answer!: Promise<unknown>;
  act(() => { answer = Promise.resolve(ui.receive({ ...request(), _meta: { elanousApprovalTimeoutMs: null } })); });
  const displayed = ui.hook.pendingRequest!;
  act(() => ui.hook.interrupt(displayed));
  expect(await answer).toEqual({ outcome: { outcome: 'cancelled' } });
  expect(ui.hook.pendingRequest).toBeNull();
  expect(ui.hook.interruptedRequest).toBe(displayed);
  act(() => ui.hook.choose(displayed, 'allow_once'));
  expect(ui.hook.interruptedRequest).toBe(displayed);
  let first = false;
  let second = true;
  act(() => { first = ui.hook.dismissInterrupted(); second = ui.hook.dismissInterrupted(); });
  expect(first).toBe(true);
  expect(second).toBe(false);
  expect(ui.hook.interruptedRequest).toBeNull();
  ui.unmount();
});

test('connection loss retains an interrupted approval only in the same session', async () => {
  const ui = mount();
  let answer!: Promise<unknown>;
  act(() => { answer = Promise.resolve(ui.receive({ ...request(), _meta: { elanousApprovalTimeoutMs: null } })); });
  ui.close();
  expect(await answer).toEqual({ outcome: { outcome: 'cancelled' } });
  expect(ui.hook.interruptedRequest?.sessionId).toBe('s1');
  ui.changeSession('s2');
  expect(ui.hook.interruptedRequest).toBeNull();
  ui.unmount();
});

test('attended approval has no expiry and stays available until answered', async () => {
  const ui = mount();
  const original = globalThis.setTimeout;
  let timers = 0;
  globalThis.setTimeout = ((...args: Parameters<typeof setTimeout>) => {
    timers++;
    return original(...args);
  }) as typeof setTimeout;
  try {
    let answer!: Promise<unknown>;
    act(() => { answer = Promise.resolve(ui.receive({ ...request(), _meta: { elanousApprovalTimeoutMs: null } })); });
    expect(ui.hook.pendingRequest?.timeoutMs).toBeNull();
    expect(timers).toBe(0);
    act(() => ui.hook.choose(ui.hook.pendingRequest!, 'allow_once'));
    expect(await answer).toEqual({ outcome: { outcome: 'selected', optionId: 'a-1' } });
  } finally {
    globalThis.setTimeout = original;
    ui.unmount();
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

test('approval names follow screen language without exposing internal names', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  try {
    for (const [language, title, expected] of [
      ['ko-KR', 'PtyShellStart', '터미널 시작'],
      ['ko-KR', 'UnmappedInternalTool', 'UnmappedInternalTool'],
      ['ko-KR', 'Run pwd', 'Run pwd'],
      ['ko-KR', 'Claude Code', 'Claude Code'],
      ['ko-KR', 'functions.codex_approval_request', 'functions.codex_approval_request'],
      ['en-US', 'PtyShellStart', 'PtyShellStart'],
    ]) {
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language } });
      let renderer!: ReactTestRenderer;
      let chosen: ApprovalChoice | null = null;
      const req = { ...request(title), toolCall: { ...request(title).toolCall, rawInput: undefined } };
      act(() => { renderer = create(React.createElement(ToolApprovalSheet, { request: req, receivedAt: Date.now(), onChoose(_r, choice) { chosen = choice; }, onCancel() {} })); });
      const description = renderer.root.findByType('DialogDescription' as never).props.children;
      expect(description).toContain(expected);
      if (language === 'ko-KR' && title === 'PtyShellStart') expect(description).not.toContain(title);
      const buttons = renderer.root.findAllByType('button');
      expect(buttons[0]!.props.disabled).not.toBe(true);
      expect(buttons[1]!.props.disabled).not.toBe(true);
      // «Always» is not offered at the first sight of a tool the card cannot describe: allow once and reject are left.
      expect(buttons.length).toBe(title === 'UnmappedInternalTool' || title === 'Run pwd' || title === 'functions.codex_approval_request' ? 2 : 3);
      expect(buttons.at(-1)!.props.disabled).not.toBe(true);
      act(() => { buttons[0]!.props.onClick(); });
      expect(chosen).toBe('allow_once');
      act(() => renderer.unmount());
    }
  } finally {
    if (original) Object.defineProperty(globalThis, 'navigator', original);
    else Reflect.deleteProperty(globalThis, 'navigator');
  }
});

test('an unmapped Codex approval request keeps its original name and can be allowed once in Korean', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  try {
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language: 'ko-KR' } });
    const req: ToolApprovalRequest = { ...request('functions.codex_approval_request'), toolCall: {
      ...request().toolCall, title: 'functions.codex_approval_request', rawInput: { approval: 'shell' },
    } };
    let chosen: ApprovalChoice | null = null;
    let renderer!: ReactTestRenderer;
    act(() => { renderer = create(React.createElement(ToolApprovalSheet, {
      request: req, receivedAt: Date.now(), onChoose: (_request, choice) => { chosen = choice; }, onCancel: () => {},
    })); });
    expect(renderer.root.findByType('DialogDescription' as never).props.children).toContain('functions.codex_approval_request');
    const buttons = renderer.root.findAllByType('button');
    expect(buttons[0]!.props.children).toBe('이번만 허용');
    expect(buttons[0]!.props.disabled).not.toBe(true);
    act(() => buttons[0]!.props.onClick());
    expect(chosen).toBe('allow_once');
    act(() => renderer.unmount());
  } finally {
    if (original) Object.defineProperty(globalThis, 'navigator', original);
    else Reflect.deleteProperty(globalThis, 'navigator');
  }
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

test('the card of a cut answer speaks the screen language, and so does the message that resumes it', () => {
  for (const line of ['Work interrupted', 'The approval was cancelled. Resume to continue; changes will need approval again.', 'Resume', 'Please continue the interrupted work. Ask for approval again before making changes.']) {
    expect(screenWords(line, true)).toMatch(/[가-힣]/u);
    expect(screenWords(line, false)).toBe(line);
  }
});
