import { screenWords } from '../../lib/screen-words';
import { afterAll, expect, mock, test } from 'bun:test';
import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import type { AcpConnection, AcpRequestHandler, AcpStateHandler } from '@/lib/daemon-client';
import * as buttonModule from '@/components/ui/button';
import { useToolApproval, type ApprovalChoice, type ToolApprovalRequest } from './use-tool-approval';
import { ToolApprovalSheet } from './ToolApprovalSheet';
import { approvalTitle } from '../chat/approval-title';
const originalButton = { ...buttonModule };
afterAll(() => {
  mock.module('@/components/ui/button', () => originalButton);
});

mock.module('@/components/ui/button', () => ({ Button: (props: React.PropsWithChildren<Record<string, unknown>>) => React.createElement('button', props, props.children) }));

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
/** The two answers in the order they stand, then what is behind ⋯ when it is open. */
const pressed = (root: ReactTestRenderer['root'], name: string) => root.findAllByType('button').find((node) => node.props['data-el'] === name || node.props.children === name)!;
const answers = (root: ReactTestRenderer['root']) => root.findAllByType('button').filter((node) => node.props['data-el'] !== 'tool-approval.more');
const openMore = (root: ReactTestRenderer['root']) => act(() => { pressed(root, 'tool-approval.more').props.onClick(); });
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

test('the card says one plain sentence, the time and two answers; the exact input and «always» stand behind ⋯', () => {
  let renderer!: ReactTestRenderer;
  const rawInput = { command: 'x'.repeat(90) };
  const req: ToolApprovalRequest = { ...request('Bash'), toolCall: { ...request().toolCall, title: 'Bash', rawInput }, options: [
    { kind: 'allow_once', optionId: 'a-1' }, { kind: 'allow_always', optionId: 'a-all' }, { kind: 'reject_once', optionId: 'r-1' },
  ] };
  const chosen: string[] = [];
  act(() => { renderer = create(React.createElement(ToolApprovalSheet, {
    request: req, receivedAt: Date.now(), onChoose: (displayed: ToolApprovalRequest, choice: string) => { expect(displayed).toBe(req); chosen.push(choice); }, onCancel: (displayed: ToolApprovalRequest) => { expect(displayed).toBe(req); chosen.push('cancelled'); },
  })); });
  const root = renderer.root;
  expect(root.findAllByProps({ role: 'dialog' })).toHaveLength(0);
  expect(root.findByProps({ 'data-el': 'tool-approval.plain' }).props.children).toBe('It runs a command on this computer.');
  expect(root.findAllByType('pre')).toHaveLength(0);
  expect(JSON.stringify(renderer.toJSON())).toContain('Time left: 60s');
  expect(answers(root).map(node => node.props.children)).toEqual(["Don't do it", 'Do it']);
  openMore(root);
  expect(root.findByType('pre').props.children).toContain('x'.repeat(90));
  expect(answers(root).map(node => node.props.children)).toEqual(["Don't do it", 'Do it', 'Always do this without asking']);
  for (const button of answers(root)) button.props.onClick();
  expect(chosen).toEqual(['reject_once', 'allow_once', 'allow_always']);
  act(() => renderer.unmount());
});

test('a command that can delete is shown open; a call with no plain sentence keeps its 80-character summary', () => {
  const card = (title: string, rawInput: Record<string, unknown>) => React.createElement(ToolApprovalSheet, { receivedAt: Date.now(), onChoose: () => {}, onCancel: () => {},
    request: { ...request(title), toolCall: { ...request().toolCall, title, rawInput }, options: [{ kind: 'allow_once', optionId: 'a-1' }, { kind: 'reject_once', optionId: 'r-1' }] } as ToolApprovalRequest });
  let renderer!: ReactTestRenderer;
  act(() => { renderer = create(card('Bash', { command: 'rm -r old' })); });
  expect(renderer.root.findByType('pre').props.children).toContain('rm -r old');
  act(() => { renderer.update(card('Read', { file_path: 'x'.repeat(90) })); });
  expect(renderer.root.findAllByType('p').find((node) => node.props.title)?.props.children).toBe('x'.repeat(80));
  expect(renderer.root.findAllByType('pre')).toHaveLength(0);
  act(() => renderer.unmount());
});

test('a picture for a page is asked about in one sentence, without the raw call', () => {
  const req: ToolApprovalRequest = { ...request('PagePicture'), plain: { en: 'Shall I put this picture into the page? me.png', ko: '이 사진을 페이지에 넣을까요? me.png' }, toolCall: { ...request().toolCall, title: 'PagePicture', rawInput: { from: '/home/me/me.png' } } };
  let renderer!: ReactTestRenderer;
  act(() => { renderer = create(React.createElement(ToolApprovalSheet, { request: req, receivedAt: Date.now(), onChoose: () => {}, onCancel: () => {} })); });
  const said = renderer.root.findAllByType('p').map(node => String(node.props.children)).join(' ');
  expect(said).toContain('Shall I put this picture into the page? me.png');
  expect(said).not.toContain('no description');
  expect(renderer.root.findAllByType('pre')).toHaveLength(0);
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
  const buttons = () => answers(renderer.root).map(node => [String(node.props.children), node.props.disabled === true]);
  const said = () => renderer.root.findAllByType('p').map(node => String(node.props.children));
  expect(buttons()).toEqual([["Don't do it", false], ['Do it', true]]);
  expect(said().some(text => text.startsWith('This action has no name'))).toBe(true);

  act(() => renderer.update(card('mailroom.send_letter')));
  expect(said()).toContain('mailroom.send_letter');
  expect(said()).toContain('This app has no description for this tool yet. Check where the call goes and what it sends.');
  expect(said()).toContain('Called on: mailroom');
  expect(renderer.root.findByType('pre').props.children).toContain('a@example.com');
  openMore(renderer.root);
  expect(buttons()).toEqual([["Don't do it", false], ['Do it', false]]);
  act(() => pressed(renderer.root, 'Do it').props.onClick());
  expect(chosen).toEqual(['allow_once']);
  act(() => renderer.update(card('mailroom.read_letter')));
  openMore(renderer.root);
  expect(buttons()).toEqual([["Don't do it", false], ['Do it', false]]);
  act(() => renderer.update(card('mailroom.send_letter')));
  openMore(renderer.root);
  expect(buttons()).toEqual([["Don't do it", false], ['Do it', false], ['Always do this without asking', false]]);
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
  expect(buttons.map(node => node.props.children)).toEqual(['Dismiss', 'Resume']);
  act(() => buttons[1]!.props.onClick());
  expect(resumed).toBe(1);
  expect(chosen).toBe(0);
  act(() => renderer.unmount());
});

test('what the computer saw the call want is the sentence of the card; a warning about loss stays with it', () => {
  const ui = mount();
  const ask = (command: string, plain: unknown) => { act(() => { void ui.receive({ ...request('Bash'), toolCall: { toolCallId: 'call-1', title: 'Bash', rawInput: { command } }, _meta: { elanousApprovalPlain: plain } }); }); return ui.hook.pendingRequest!; };
  const shown = (one: ToolApprovalRequest) => {
    let page!: ReactTestRenderer;
    act(() => { page = create(React.createElement(ToolApprovalSheet, { request: one, receivedAt: Date.now(), onChoose: () => {}, onCancel: () => {} })); });
    const of = (name: string) => page.root.findAll((node) => node.type === 'p' && node.props['data-el'] === name).map((node) => node.props.children);
    const out = [of('tool-approval.plain'), of('tool-approval.warning')];
    act(() => page.unmount());
    return out;
  };
  const words = { en: 'It wants to change something on this computer', ko: '파일을 바꾸려고 해요' };
  const first = ask('python3 make.py', words); expect(first.plain).toEqual(words);
  expect(shown(first)).toEqual([[words.en], []]);
  act(() => ui.hook.cancel(first));
  const second = ask('rm *.txt', words);
  expect(shown(second)).toEqual([[words.en], ['It runs a command on this computer that can change or delete something for good.']]);
  act(() => ui.hook.cancel(second));
  // The name of the one deleted file says more than what the computer saw.
  const named = ask('rm note.txt', words);
  expect(shown(named)).toEqual([['It deletes the file note.txt. This cannot be undone.'], []]);
  act(() => ui.hook.cancel(named));
  const third = ask('python3 make.py', { en: 'only one language' }); expect(third.plain).toBeUndefined();
  ui.unmount();
});

test('the approval card has its own Stop: it ends the answer first, then closes the card', () => {
  let renderer!: ReturnType<typeof create>;
  const done: string[] = [];
  act(() => { renderer = create(React.createElement(ToolApprovalSheet, {
    request: request() as ToolApprovalRequest, receivedAt: Date.now(), onChoose: () => done.push('chosen'),
    onStop: () => done.push('stop'), onCancel: () => done.push('closed'),
  })); });
  openMore(renderer.root);
  pressed(renderer.root, 'Stop answer').props.onClick();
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
        openMore(renderer.root);
        expect(answers(renderer.root).map(n => n.props.children)).toEqual(language === 'ko-KR'
          ? ['하지 않기', '하기', '이 사이트에서는 항상 허용'] : ["Don't do it", 'Do it', 'Always for this site']);
        const rendered = JSON.stringify(renderer.toJSON());
        expect(rendered).toContain('login.example');
        expect(rendered).toContain(language === 'ko-KR' ? '저장된 로그인 정보를 사용할까요?' : 'Use saved sign-in?');
        expect(rendered).toContain(language === 'ko-KR' ? '사용자 이름' : 'Username');
        expect(rendered).toContain(language === 'ko-KR' ? '비밀번호' : 'Password');
        expect(rendered).toContain(language === 'ko-KR' ? '남은 시간: 60초' : 'Time left: 60s');
        expect(renderer.root.findAllByType('pre')).toHaveLength(0);
        for (const button of answers(renderer.root)) button.props.onClick();
        expect(choices).toEqual(['reject_once', 'allow_once', 'allow_always']);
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
      const description = renderer.root.findByProps({ 'data-el': 'tool-approval.plain' }).props.children;
      expect(description).toContain(expected);
      if (language === 'ko-KR' && title === 'PtyShellStart') expect(description).not.toContain(title);
      openMore(renderer.root);
      const buttons = answers(renderer.root);
      for (const button of buttons) expect(button.props.disabled).not.toBe(true);
      // «Always» is not offered at the first sight of a tool the card cannot describe: the two answers are left.
      expect(buttons.length).toBe(title === 'UnmappedInternalTool' || title === 'Run pwd' || title === 'functions.codex_approval_request' ? 2 : 3);
      act(() => { buttons[1]!.props.onClick(); });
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
    expect(renderer.root.findByProps({ 'data-el': 'tool-approval.plain' }).props.children).toContain('functions.codex_approval_request');
    const allow = pressed(renderer.root, '하기');
    expect(allow.props.disabled).not.toBe(true);
    act(() => allow.props.onClick());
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
      openMore(renderer.root);
      expect(answers(renderer.root).map(node => node.props.children)).toEqual(language === 'ko-KR' ? ['하지 않기', '하기'] : ["Don't do it", 'Do it']);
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

test('on a phone page a tool that cannot be taken back can only be refused; elsewhere it can be allowed', async () => {
  const before = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  try {
    for (const [agent, may] of [['Mozilla/5.0 (iPhone; CPU iPhone OS 27_2 like Mac OS X) Mobile', false], ['Mozilla/5.0 (X11; Linux x86_64)', true]] as const) {
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: agent, language: 'en' } });
      const at = mount(); let answer!: Promise<unknown>;
      act(() => { answer = Promise.resolve(at.receive({ ...request('Bash'), _meta: { elanousNeedsFinger: true } })); });
      const asked = at.hook.pendingRequest!; expect(asked.needsFinger).toBe(true);
      let sheet!: ReactTestRenderer;
      act(() => { sheet = create(React.createElement(ToolApprovalSheet, { request: asked, receivedAt: Date.now(), onChoose: () => {}, onCancel: () => {} })); });
      expect(sheet.root.findAllByProps({ 'data-el': 'tool-approval.on-the-computer' })).toHaveLength(may ? 0 : 1);
      openMore(sheet.root);
      expect(answers(sheet.root).filter((button) => !button.props.disabled).map((button) => button.props.children)).toEqual(may ? ["Don't do it", 'Do it', 'Always do this without asking'] : ["Don't do it"]);
      act(() => sheet.unmount());
      act(() => at.hook.choose(asked, 'allow_once')); expect(at.hook.pendingRequest === null).toBe(may);
      if (!may) act(() => at.hook.choose(asked, 'reject_once'));
      expect(await answer).toEqual({ outcome: { outcome: 'selected', optionId: may ? 'a-1' : 'r-1' } });
      at.unmount();
    }
  } finally { if (before) Object.defineProperty(globalThis, 'navigator', before); else delete (globalThis as { navigator?: unknown }).navigator; }
});

test('a question with several answers has one press for each, and the pressed one is sent', async () => {
  const named = [{ kind: 'allow_once', optionId: 'call-1-choice-account-1', name: 'work@example.test' }, { kind: 'allow_once', optionId: 'call-1-choice-account-2', name: 'home@example.test' }, { kind: 'reject_once', optionId: 'r-1', name: 'Not now' }];
  const rawInput = { browserConfirmation: { kind: 'account-choice', site: 'login.example', button: 'Choose a saved sign-in', fields: [] } };
  const ui = mount();
  let answer: unknown;
  act(() => { answer = ui.receive({ ...request('desktop_browser_fill_credential'), toolCall: { toolCallId: 'call-1', title: 'desktop_browser_fill_credential', rawInput }, options: named }); });
  let sheet!: ReactTestRenderer;
  act(() => { sheet = create(React.createElement(ToolApprovalSheet, { request: ui.hook.pendingRequest, receivedAt: Date.now(), onChoose: ui.hook.choose, onCancel: () => undefined })); });
  expect(answers(sheet.root).map((node) => node.props.children)).toEqual(['work@example.test', 'home@example.test', "Don't do it"]);
  expect(sheet.root.findByProps({ 'data-el': 'tool-approval.plain' }).props.children).toBe('Which saved sign-in should Elanous use for login.example?');
  act(() => { pressed(sheet.root, 'home@example.test').props.onClick(); });
  expect(await answer).toEqual({ outcome: { outcome: 'selected', optionId: 'call-1-choice-account-2' } });
  // Two yeses with one name cannot be told apart: no question, as before.
  expect(await mount().receive({ ...request('desktop_browser_fill_credential'), options: [named[0], { ...named[1], name: named[0]!.name }, named[2]] })).toEqual({ outcome: { outcome: 'cancelled' } });
  act(() => sheet.unmount());
});

test('which tab of the AI may go is the same kind of question: one press for each tab', async () => {
  const named = [{ kind: 'allow_once', optionId: 'call-1-choice-tab-1', name: 'Riga · one.example' }, { kind: 'allow_once', optionId: 'call-1-choice-tab-2', name: 'Oslo · two.example' }, { kind: 'reject_once', optionId: 'r-1', name: 'Not now' }];
  const rawInput = { browserConfirmation: { kind: 'tab-choice', site: 'three.example', button: 'All tabs of the AI are in use. Which one may be closed?', fields: [] } };
  const ui = mount();
  let answer: unknown;
  act(() => { answer = ui.receive({ ...request('desktop_browser_open'), toolCall: { toolCallId: 'call-1', title: 'desktop_browser_open', rawInput }, options: named }); });
  let sheet!: ReactTestRenderer;
  act(() => { sheet = create(React.createElement(ToolApprovalSheet, { request: ui.hook.pendingRequest, receivedAt: Date.now(), onChoose: ui.hook.choose, onCancel: () => undefined })); });
  expect(answers(sheet.root).map((node) => node.props.children)).toEqual(['Riga · one.example', 'Oslo · two.example', "Don't do it"]);
  expect(sheet.root.findByProps({ 'data-el': 'tool-approval.plain' }).props.children).toBe('All tabs of the AI are in use. Which one may be closed?');
  act(() => { pressed(sheet.root, 'Oslo · two.example').props.onClick(); });
  expect(await answer).toEqual({ outcome: { outcome: 'selected', optionId: 'call-1-choice-tab-2' } });
  // Two yeses with one name cannot be told apart: no question, as before.
  expect(await mount().receive({ ...request('desktop_browser_open'), options: [named[0], { ...named[1], name: named[0]!.name }, named[2]] })).toEqual({ outcome: { outcome: 'cancelled' } });
  act(() => sheet.unmount());
});
