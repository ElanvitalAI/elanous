import { expect, test } from 'bun:test';
import type { ChatBlock } from './chat-runtime';
import { terminalSnapshot, terminalStateLabel, terminalWidget } from './terminal-activity';

test('a PTY turn progresses from Running through approval to Done', () => {
  const blocks: ChatBlock[] = [];
  const update = (wire: Record<string, unknown>) => {
    const terminal = terminalSnapshot('agent-mission', { structured: { ptyId: 'pty-1', runId: 'run-1', ...wire } });
    if (!terminal) throw new Error('Missing terminal snapshot');
    blocks.push({ kind: 'terminal_run', toolId: String(blocks.length), terminal });
    return terminalWidget(blocks)!;
  };

  const running = update({ state: 'running', step: { i: 1, n: 3, label: 'Build' },
    output: 'discard\nfirst\nsecond\nthird\nfourth\nfifth\n' });
  expect(terminalStateLabel(running.state)).toBe('Running');
  expect(running.tail).toEqual(['first', 'second', 'third', 'fourth', 'fifth']);

  const pending = update({ state: 'needs-approval', step: { i: 2, n: 3, label: 'Review' },
    approval: { id: 'decision-1', prompt: 'Proceed with the reviewed step?' } });
  expect(terminalStateLabel(pending.state)).toBe('Waiting for approval');
  expect(pending.approval?.id).toBe('decision-1');
  expect(pending.tail).toEqual(running.tail);

  const done = update({ state: 'done', step: { i: 3, n: 3, label: 'Complete' }, tail: ['Finished'],
    commands: [{ cmd: 'bun test', exit: 0, ms: 2300 }], recording: 'run.cast', artifacts: ['report.txt'] });
  expect(terminalStateLabel(done.state)).toBe('Done');
  expect(done).toMatchObject({ sessionId: 'pty-1', runId: 'run-1', tail: ['Finished'],
    commands: [{ cmd: 'bun test', exit: 0, ms: 2300 }], recording: 'run.cast', artifacts: ['report.txt'] });
  expect(done.approval).toBeUndefined();
});

test('prose, unrecognised tool output, and terminal tools without a PTY produce no widget', () => {
  const prose = '{"kind":"terminal_run","ptyId":"pty-1","state":"running"}';
  expect(terminalWidget([{ kind: 'text', text: prose }, { kind: 'tool_use', id: 'call', name: 'SideShell', status: 'running', summary: prose }])).toBeNull();
  expect(terminalSnapshot('search', { ptyId: 'pty-1' })).toBeNull();
  expect(terminalSnapshot('eln mission', { missionId: 'm-1', state: 'running' })).toBeNull();
});

test('SideShell uses its pane identity and its JSON tool result, including exit code zero', () => {
  const terminal = terminalSnapshot('SideShell', { output: JSON.stringify({
    tool: 'SideShell', pane: 'pane-1', command: 'pwd', running: false, exit: 0, output: '/work',
  }) });
  expect(terminal && terminalWidget([{ kind: 'terminal_run', toolId: 'side-1', terminal }])).toMatchObject(
    { sessionId: 'pane-1', state: 'done', tail: ['/work'], commands: [{ cmd: 'pwd', exit: 0 }] });
});
