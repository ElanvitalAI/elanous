import { expect, test } from 'bun:test';
import policyPack from '../../graphs/policies/desktop-overview.yaml';
import {
  classifyPane,
  needsYouStrip,
  overviewGroups,
  paneInputBytes,
  paneStateFromEvent,
  paneStateFromScreen,
  parseDesktopOverviewPolicy,
  projectForFolder,
  type OverviewPane,
} from './desktop-overview';

// Expectations are written out here, not read back from the policy (rule 11).
const policy = parseDesktopOverviewPolicy(policyPack);

const pane = (over: Partial<OverviewPane> & Pick<OverviewPane, 'terminalId'>): OverviewPane => ({
  cwd: null, alive: true, lastOutputAt: 0, tail: [], state: 'idle', source: 'screen', reason: '', runtime: null, children: [], ...over,
});

test('the policy parses; Elanous must lead the chooser and strip words must be known', () => {
  expect(policy.picker.launchers.map((l) => l.label)).toEqual(['Elanous', 'Claude Code', 'Codex', 'Antigravity', 'Shell']);
  expect(policy.strip.order).toEqual(['needs-approval', 'error-loop', 'needs-reply', 'asks-update']);
  const doc = structuredClone(policyPack) as Record<string, any>;
  doc.picker.launchers = [...doc.picker.launchers].reverse();
  expect(() => parseDesktopOverviewPolicy(doc)).toThrow(/must be Elanous/);
  const bad = structuredClone(policyPack) as Record<string, any>;
  bad.strip.order = ['waiting'];
  expect(() => parseDesktopOverviewPolicy(bad)).toThrow(/strip.order\[0\]/);
});

test('an Elanous pane is classified from its own seat-state event', () => {
  expect(paneStateFromEvent({ state: 'waiting-input', code: 'WAITING_APPROVAL', reason: 'APPROVAL_PENDING', message: 'Run bun test?', at: 1 })).toEqual({ state: 'needs-approval', reason: 'Run bun test?' });
  expect(paneStateFromEvent({ state: 'blocked', code: 'BLOCKED', reason: 'PROVIDER_ERROR', at: 1 })?.state).toBe('error-loop');
  expect(paneStateFromEvent({ state: 'blocked', code: 'BLOCKED', reason: 'HUMAN_DECISION', at: 1 })?.state).toBe('needs-reply');
  expect(paneStateFromEvent({ state: 'working', code: 'STALLED', at: 1 })?.state).toBe('error-loop');
  expect(paneStateFromEvent({ state: 'working', at: 1 })?.state).toBe('running');
  expect(paneStateFromEvent({ state: 'done', at: 1 })?.state).toBe('done');
  expect(paneStateFromEvent({ state: 'mystery', at: 1 })).toBeNull();
});

test('a pane without events is read from the screen; a repeated block that is not working is an error loop', () => {
  expect(paneStateFromScreen({ state: 'working', reason: 'screen: Turn running' }, true).state).toBe('running');
  expect(paneStateFromScreen({ state: 'idle', reason: 'prompt' }, true).state).toBe('error-loop');
  expect(paneStateFromScreen({ state: 'blocked', reason: 'Do you want to proceed?', waitsFor: 'approval' }, false).state).toBe('needs-approval');
  expect(paneStateFromScreen({ state: 'blocked', reason: 'which one?', waitsFor: 'question' }, false).state).toBe('needs-reply');
  expect(paneStateFromScreen({ state: 'unknown', reason: '?' }, false).state).toBe('idle');
});

test('events win while fresh; a stale event hands the pane back to its screen; an ended pane is done', () => {
  const screen = { state: 'idle' as const, reason: 'prompt shown' };
  const event = { state: 'working', code: 'WORKING', at: 1_000 };
  expect(classifyPane({ alive: true, event, screen, repeatedBlock: false, now: 2_000 }, policy)).toMatchObject({ state: 'running', source: 'events' });
  expect(classifyPane({ alive: true, event, screen, repeatedBlock: false, now: 1_000 + 600_001 }, policy)).toMatchObject({ state: 'idle', source: 'screen' });
  expect(classifyPane({ alive: false, event, screen, repeatedBlock: false, now: 2_000 }, policy)).toMatchObject({ state: 'done' });
});

test('a pane belongs to the deepest project folder holding it — plain folders, no git', () => {
  const projects = [{ id: 'a', name: 'notes', primaryFolder: '/home/u/notes' }, { id: 'b', name: 'shop', primaryFolder: '/home/u/notes/shop/' }];
  expect(projectForFolder('/home/u/notes/shop/src', projects)?.id).toBe('b');
  expect(projectForFolder('/home/u/notes', projects)?.id).toBe('a');
  expect(projectForFolder('/home/u/notes-old', projects)).toBeNull();
  expect(projectForFolder(null, projects)).toBeNull();
});

test('groups: the most urgent project first, its panes needs-you first, «No project» last, empty projects left out', () => {
  const projects = [{ id: 'a', name: 'alpha', primaryFolder: '/w/a' }, { id: 'b', name: 'beta', primaryFolder: '/w/b' }, { id: 'c', name: 'empty', primaryFolder: '/w/c' }];
  const panes = [
    pane({ terminalId: 'split-1', cwd: '/w/a', state: 'running', lastOutputAt: 50 }),
    pane({ terminalId: 'split-2', cwd: '/w/b', state: 'idle', lastOutputAt: 40 }),
    pane({ terminalId: 'split-3', cwd: '/w/b', state: 'needs-approval', lastOutputAt: 10 }),
    pane({ terminalId: 'split-4', cwd: '/tmp', state: 'running', lastOutputAt: 90 }),
  ];
  const chats = [{ id: 's1', title: 'Fix login', projectId: 'a', updatedAt: '2026-12-04T01:00:00Z' }, { id: 's2', title: 'Loose', updatedAt: '2026-12-04T00:00:00Z' }];
  const groups = overviewGroups(panes, chats, projects, policy);
  expect(groups.map((g) => g.label)).toEqual(['beta', 'alpha', 'No project']);
  expect(groups[0]!.panes.map((p) => p.terminalId)).toEqual(['split-3', 'split-2']);
  expect(groups[1]!.chats.map((c) => c.id)).toEqual(['s1']);
  expect(groups[2]!.panes.map((p) => p.terminalId)).toEqual(['split-4']);
  expect(groups[2]!.chats.map((c) => c.id)).toEqual(['s2']);
});

test('the strip lists approval, then error loop, then reply — live panes only', () => {
  const panes = [
    pane({ terminalId: 'split-r', state: 'needs-reply', lastOutputAt: 9 }),
    pane({ terminalId: 'split-l', state: 'error-loop', lastOutputAt: 1 }),
    pane({ terminalId: 'split-a', state: 'needs-approval', lastOutputAt: 2 }),
    pane({ terminalId: 'split-x', state: 'needs-approval', alive: false }),
    pane({ terminalId: 'split-i', state: 'idle' }),
  ];
  expect(needsYouStrip(panes, policy).map((p) => p.terminalId)).toEqual(['split-a', 'split-l', 'split-r']);
});

test('strip input: a reply is one line + Enter; approval keys only go to an Elanous pane', () => {
  expect(paneInputBytes({ kind: 'reply', text: ' yes,\nuse sqlite ' }, null)).toBe('yes, use sqlite\r');
  expect(paneInputBytes({ kind: 'reply', text: '   ' }, 'eln')).toBeNull();
  expect(paneInputBytes({ kind: 'approve' }, 'eln')).toBe('y');
  expect(paneInputBytes({ kind: 'deny' }, 'eln')).toBe('\u001b');
  expect(paneInputBytes({ kind: 'approve' }, null)).toBeNull();
});
