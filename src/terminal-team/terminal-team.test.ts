// TERMINAL-TEAM — the small rules under the scene: which report counts, and that the person's own settings stay.
import { afterAll, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { shownInWindow } from './desktop.js';
import { Family } from './family.js';
import { readEnding, readReport, TeamFolder } from './letters.js';
import type { DaemonToolSurface } from '../boot/daemon-tools/types.js';
import { lineNow, teamView } from '../kit/team-run/view.js';
import type { TeamLine } from '../kit/team-run/events.js';
import { stopTeamsOf } from '../kit/team-run/run.js';
import { AfterRestart, programsOf, tellCutOff } from './after-restart.js';
import { keepScreen, keptScreen } from './kept-screen.js';
import { questionOn, type Member } from './member.js';
import { TeamOnLine } from './on-line.js';
import { PersonUse, personHolds } from './person-holds.js';
import { signInNotice, signInScreen } from './sign-in.js';
import { endedTiles } from './put-away.js';
import { notePersonKeys } from '../terminal-hand/person-keys.js';
import { planFault, type Team } from './team.js';
import { membersOf, withTerminalTeam } from './tool.js';
import { claudeSettings, personNotify, startLine } from './start-line.js';
import { takeTurnReport } from '../tui/turn-report.js';

const root = mkdtempSync(join(tmpdir(), "team it's-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

test('only the last line with the number of this order ends it', () => {
  expect(readEnding('built it\n\nOrder t1-2 is done.\n', 't1-2')).toEqual({ ending: 'ok', body: 'built it' });
  expect(readEnding('**Order t1-2 could not be done.**', 't1-2')).toEqual({ ending: 'failed', body: '' });
  expect(readEnding('looked\nOrder t1-2 goes to «구현»: 느낌표가 없어요.', 't1-2')).toEqual({ ending: 'ok', body: 'looked', to: '구현', left: '느낌표가 없어요' });
  for (const text of ['Order t1-1 is done.', 'Order t1-2 is done.\nand one more thing', 'I will write Order t1-2 is done.', '']) expect(readEnding(text, 't1-2')).toBeNull();
});

test('reports of both programs are read, anything else is nothing', () => {
  expect(readReport('{"type":"agent-turn-complete","input-messages":["do"],"last-assistant-message":"done"}')).toEqual({ kind: 'ended', text: 'done', given: 'do' });
  expect(readReport('{"hook_event_name":"PermissionRequest","tool_name":"Bash","tool_input":{"command":"ls"}}')).toEqual({ kind: 'asks', what: 'Bash: ls' });
  for (const text of ['', 'null', '{"type":"other"}', '{half']) expect(readReport(text)).toBeNull();
});

test('the person\'s own notify program is still called, with the same words', () => {
  const folder = new TeamFolder(root, 'n1'), heard = join(root, 'heard'), config = join(root, 'config.toml');
  writeFileSync(config, `notify = ["/bin/sh", "-c", "printf %s \\"$1\\" > \\"$0\\"", ${JSON.stringify(heard)}]\n`);
  const line = startLine('codex', 'one', folder, 'go', personNotify(config));
  const words = spawnSync('/bin/sh', ['-c', `set -- ${line.slice('codex '.length)}; printf '%s\\n' "$@"`], { encoding: 'utf8' }).stdout.split('\n');
  const notify = JSON.parse(words.find((word) => word.startsWith('notify='))!.slice(7)) as string[];
  const payload = '{"type":"agent-turn-complete","input-messages":[],"last-assistant-message":"it\'s done"}';
  spawnSync(notify[0]!, [...notify.slice(1), payload]);
  expect(folder.read('one')).toEqual([{ kind: 'ended', text: "it's done", given: '' }]);
  expect(readFileSync(heard, 'utf8')).toBe(payload);
  expect(personNotify(join(root, 'none.toml'))).toEqual([]);
});

test('Claude Code gets one right only: to read the orders of this team', () => {
  const folder = new TeamFolder(root, 'n2');
  expect(claudeSettings(folder, 'one').permissions).toEqual({ allow: [`Read(/${folder.orders}/**)`] });
  expect(() => new TeamFolder(root, 'n2')).toThrow();
});

test('without a parent in the record nothing starts, and a child gets no more than its parent has', () => {
  const folder = new TeamFolder(root, 'n3'), share = { orders: 4, minutes: 10 };
  const family = new Family(folder.root, 'n3', share);
  family.add({ id: 'a', parent: 'n3', kind: 'terminal', agent: 'codex', given: share });
  family.add({ id: 'b', parent: 'a', kind: 'terminal', agent: 'claude', given: { orders: 1, minutes: 2 } });
  expect(() => family.add({ id: 'c', parent: 'nobody', kind: 'terminal', agent: 'codex', given: share })).toThrow('No parent');
  expect(() => family.add({ id: 'c', parent: 'b', kind: 'terminal', agent: 'codex', given: share })).toThrow('larger');
  // the lead's role goes to a member and back; whoever has it, a stop ends everybody
  family.handLead('b', 'the first lead is gone');
  expect(family.lead).toBe('b');
  family.handLead('n3', 'it is back');
  expect(() => family.handLead('nobody', 'x')).toThrow();
  expect(family.stop().map((row) => row.id)).toEqual(['b', 'a']);
  expect(JSON.parse(readFileSync(join(folder.root, 'family.json'), 'utf8'))).toMatchObject({ stopping: true, members: [{ id: 'n3' }, { id: 'a', level: 1 }, { id: 'b', level: 2 }] });
});

test('the chat has the tool as shipped; where terminals are not ready it says so and opens none', async () => {
  const surface = { specs: [], dispatch: async () => 'other' } as unknown as DaemonToolSurface;
  const deps = { ports: () => { throw new Error('a terminal would open'); }, missing: async () => [], close: async () => [], show: async () => false, stands: async () => false, root };
  expect(withTerminalTeam(surface, 's', deps, false)).toBe(surface);
  const on = (platform: NodeJS.Platform) => withTerminalTeam(surface, 's', { ...deps, platform });
  const start = { action: 'start', purpose: 'p', members: [{ name: 'read', agent: 'helper', does: 'reads' }, { name: 'one', agent: 'codex', does: 'x' }] };
  for (const [platform, where] of [['win32', 'Windows'], ['linux', 'this computer']] as const) {
    expect(on(platform).specs[0]!.description).toContain(`not ready on ${where} yet`);
    expect(await on(platform).dispatch('terminal_team', start, { cwd: root } as never)).toEqual({ ok: false, error: expect.stringContaining(`Nothing was opened. Terminals of a team are not ready on ${where} yet`) });
  }
  expect(on('darwin').specs[0]!.description).not.toContain('not ready');
  expect(on('darwin').dispatch('terminal_team', start, { cwd: root } as never)).rejects.toThrow('a terminal would open');
});

test('a team does not start on a computer whose memory is nearly full, and says it; memory that cannot be read refuses nobody', async () => {
  const start = async (free: number | null) => {
    let opened = 0;
    const tool = withTerminalTeam({ specs: [], dispatch: async () => null } as never, `memory-${free}`, { platform: 'darwin', root: mkdtempSync(join(tmpdir(), 'team-memory-')), missing: async () => [], close: async (ids) => ids, show: async () => false, stands: async () => false,
      freeMemoryGb: async () => free, append: () => {}, ports: () => ({ open: async () => { opened += 1; throw new Error('no window here'); } }) }, true);
    const answer = await tool.dispatch('terminal_team', { action: 'start', purpose: 'x', members: [{ name: 'a', agent: 'codex', does: 'x', writes: true }] }, { cwd: tmpdir() } as never) as { error?: string };
    return [opened, answer.error?.includes('only 0.7 GB of memory left') ?? false];
  };
  expect([await start(0.7), await start(50), await start(null)]).toEqual([[0, true], [1, false], [1, false]]);
});

test('a team that was stopped is told to the chat as stopped, one that failed by itself is not', async () => {
  const end = async (stop: boolean) => {
    const chat = `ending-${stop}`;
    const tool = withTerminalTeam({ specs: [], dispatch: async () => null } as never, chat, { platform: 'darwin', root: mkdtempSync(join(tmpdir(), 'team-ending-')), missing: async () => [], close: async (ids) => ids, show: async () => false, stands: async () => false,
      freeMemoryGb: async () => null, append: () => {}, ports: () => ({ open: async () => { await Bun.sleep(stop ? 200 : 0); throw new Error('no window here'); } }) }, true);
    const answer = tool.dispatch('terminal_team', { action: 'start', purpose: 'x', members: [{ name: 'a', agent: 'codex', does: 'x', writes: true }] }, { cwd: tmpdir() } as never);
    if (stop) { await Bun.sleep(50); await stopTeamsOf(chat, 'the person'); }
    const { ok, stopped, say } = await answer as { ok: boolean; stopped?: boolean; say?: string };
    return [ok, stopped ?? false, say?.includes('never that the team finished') ?? false];
  };
  expect([await end(true), await end(false)]).toEqual([[false, true, true], [false, false, false]]);
});

test('a cut-off team of helpers only is put away without a list of programs', async () => {
  const at = mkdtempSync(join(root, 'cut-')), folder = new TeamFolder(join(at, 'terminal-teams'), 'thelp');
  const family = new Family(folder.root, 'thelp', { orders: 2, minutes: 9 }, { session: 'chat', purpose: 'p' });
  family.add({ id: 'thelp/read', parent: 'thelp', kind: 'unseen', agent: 'helper', given: { orders: 1, minutes: 1 }, does: 'reads' });
  const file = join(folder.root, 'family.json');
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), service: 2_000_000_000 }));
  const earlier = new AfterRestart(() => at, async () => null);
  expect(await earlier.view('chat')).toMatchObject({ members: [{ name: 'read', state: 'stopped', why: 'Elanous was started again' }] });
  expect(await earlier.close('chat', 'thelp')).toEqual({ ok: true, team: 'thelp' });
  expect(await new AfterRestart(() => at, async () => null).view('chat')).toBeNull();
});

test('one row with parts becomes one helper for each part; a helper only reads', () => {
  const rows = membersOf([{ name: 'read', agent: 'helper', does: 'reads', parts: ['a', ' ', 'b'] }, { name: 'make', agent: 'codex', does: 'builds', writes: true }]);
  expect(rows.map((one) => [one.name, one.does])).toEqual([['read-1', 'reads: a'], ['read-2', 'reads: b'], ['make', 'builds']]);
  const plan = { purpose: 'p', way: 'handoff' as const, members: rows };
  expect(planFault(plan)).toBeNull();
  expect(planFault({ ...plan, members: rows.map((one) => ({ ...one, writes: true })) })).toContain('only reads');
  expect(planFault({ ...plan, members: Array.from({ length: 13 }, (_, i) => ({ ...rows[0]!, name: `r${i}` })) })).toContain('at most 12');
});

test('a question on the screen is told in its own words', () => {
  expect(questionOn(['│ Teach auto mode about this folder? │', '❯ 1. Yes', '  2. No', ' Enter to confirm · Esc to cancel'])).toBe('Teach auto mode about this folder?');
  expect(questionOn(['Would you like to run the following command?', '', 'Reason: May I update the note in', 'the shared team directory?', '', '$ printf x', '› 1. Yes, proceed (y)'])).toBe('May I update the note in the shared team directory?');
  expect(questionOn(['1. Yes', '2. No'])).toBe('');
  // The screen of Codex 0.173 as it stood in the real app on 2027-01-01: the question does not end its row.
  expect(questionOn(['Folder access', '/x/hello', '', 'Trust this folder? Codex can read, edit, and run files here, subject to your permission settings. Folder settings can', 'run code automatically, even without a model request. Continue only if you trust these files. Your trust decision will', 'be saved.', '', '› 1. Trust and continue', '  2. Back to Agent Command Center', '', 'enter continue · esc back', '', ''])).toBe('May it work in this folder?');
  expect(questionOn(['Is this a project you created or one you trust?', '❯ 1. Yes, I trust this folder', '  2. No, exit'])).toBe('May it work in this folder?');
});

test('a team that was cut off by a restart is told once; a living service keeps its own', async () => {
  const at = join(root, 'again');
  const make = (session: string, more = '') => `const { Family } = await import(${JSON.stringify(join(import.meta.dir, 'family.ts'))}); const { TeamFolder } = await import(${JSON.stringify(join(import.meta.dir, 'letters.ts'))});
    const share = { orders: 1, minutes: 1 }, f = new Family(new TeamFolder(${JSON.stringify(join(at, 'terminal-teams'))}, 't-${session}').root, 't-${session}', share, { session: '${session}', purpose: 'p' });
    for (const [name, state] of [['make', 'done'], ['check', 'working']]) { f.add({ id: 't-${session}/' + name, parent: 't-${session}', kind: 'terminal', agent: 'codex', given: share, does: name }); f.update('t-${session}/' + name, { state }); } ${more}`;
  // Another process writes the record and is gone, as the service is after a restart.
  for (const code of [make('cut'), make('over', 'f.finish();'), make('ended', 'f.stop();')]) expect(spawnSync(process.execPath, ['-e', code], { encoding: 'utf8' }).stderr).toBe('');
  new Family(new TeamFolder(join(at, 'terminal-teams'), 't-mine').root, 't-mine', { orders: 1, minutes: 1 }, { session: 'mine', purpose: 'p' });
  let alive: { pid: number; member: string }[] | null = null;
  const killed: number[] = [], again = () => new AfterRestart(() => at, async () => alive, (pid) => { killed.push(pid); alive = []; });
  for (const session of ['over', 'ended', 'mine', 'nobody']) expect(await again().view(session)).toBeNull();
  const now = again();
  // The list of processes cannot be read: that is no «stopped», and nothing is put away.
  expect((await now.view('cut'))?.members.map((one) => one.state)).toEqual(['done', 'unknown']);
  expect(await now.close('cut', 't-cut')).toMatchObject({ ok: false });
  alive = [{ pid: 7, member: 'check' }];
  expect((await now.view('cut'))?.members.map((one) => [one.name, one.state])).toEqual([['make', 'done'], ['check', 'unknown']]);
  expect(await now.close('cut', 'another')).toBeNull();
  expect(await now.close('cut', 't-cut')).toEqual({ ok: true, team: 't-cut' });
  expect(killed).toEqual([7]);
  expect([await now.view('cut'), await again().view('cut')]).toEqual([null, null]);
});

test('only the programs of this team are found in the list of processes', () => {
  const folder = '/x/terminal-teams/t1';
  const table = [`  11 codex -c notify=["/bin/sh","${folder}/hook.sh","${folder}/reports-구현"] 'Read'`, `  12 /opt/bin/claude --settings ${folder}/claude-check.json go`, `  13 node /opt/bin/codex -c notify=["${folder}/reports-구현"]`,
    `  14 vim ${folder}/claude-check.json`, '  15 codex', '  16 codex -c notify=["/x/terminal-teams/t11/reports-a"]', `  17 grep codex ${folder}/reports-a`, `  18 codex -c notify=["${folder}/reports-\\M-j"]`].join('\n');
  expect(programsOf(folder, table)).toEqual([{ pid: 11, member: '구현' }, { pid: 12, member: 'check' }, { pid: 13, member: '구현' }, { pid: 18, member: '' }]);
});

test('a window that answers late is asked again; only its own «no» is a no', async () => {
  const played = (...answers: object[]) => { const asked: string[] = []; return { asked, ask: async (request: { verb: string }) => { asked.push(request.verb); return answers.shift() ?? { ok: false, code: 'timeout', output: 'no answer' }; } }; };
  const late = played({ ok: false, code: 'timeout' }, { ok: true });
  expect([await shownInWindow(late.ask, 'codex', 'split-a'), late.asked]).toEqual([null, ['open', 'focus']]);
  const full = played({ ok: false, code: 'no-room', message: 'full' });
  expect([await shownInWindow(full.ask, 'codex', 'split-a'), full.asked]).toEqual(['full', ['open']]);
  const silent = played();
  expect([await shownInWindow(silent.ask, 'codex', 'split-a'), silent.asked]).toEqual(['no answer', ['open', 'focus', 'focus', 'close']]);
});

/** A played team on the one line of the chat. */
function onLine(id: string) {
  const kept: TeamLine[] = [], closed: string[] = [];
  const member = (name: string) => ({ plan: { name, agent: 'codex', does: `does ${name}`, writes: false }, state: 'idle', why: '', opening: false, opened: undefined as undefined | { terminalId: string; tile: { isAlive: boolean } }, use: new PersonUse(), async settled() { while (this.opening) await Bun.sleep(1); } });
  const one = member('make'), two = member('check');
  const team = { id, plan: { way: 'handoff', purpose: 'p' }, members: [one, two], helpers: [] as object[], stopped: 0, stop() { this.stopped += 1; for (const m of [one, two]) if (m.state !== 'done') { m.state = 'stopped'; m.why = 'stopped'; } return []; } };
  const line = new TeamOnLine(team as unknown as Team, 'chat', async (ids) => { closed.push(...ids); for (const m of [one, two]) if (m.opened && ids.includes(m.opened.terminalId)) m.opened.tile.isAlive = false; return []; },
    (_, rows) => { kept.push(...rows.map((row) => ({ at: new Date().toISOString(), ...row }))); });
  const seen = () => teamView(kept)!.members.map((m) => [m.name, m.state, m.words ?? m.why ?? '']);
  const now = (m: typeof one, state: string, why = '') => { m.state = state; m.why = why; line.look(); return seen(); };
  return { line, one, two, team, kept, closed, seen, now };
}

test('the one line shows a terminal as its member stands: waiting with the reason, asking, not known, done', () => {
  const { line, one, two, now, kept } = onLine('t-shown');
  expect(now(one, 'working')).toEqual([['make', 'working', ''], ['check', 'idle', '']]);
  expect(now(two, 'waits', 'its line may hold text that is not sent yet')[1]).toEqual(['check', 'waits', 'its line may hold text that is not sent yet']);
  expect(now(two, 'asks', 'May I run npm test?')[1]).toEqual(['check', 'asks', 'May I run npm test?']);
  // A terminal's question is answered in the terminal: no decision card of the chat may come of it.
  expect(kept.some((row) => row.type === 'human.needed')).toBe(false);
  expect(now(two, 'working')[1]).toEqual(['check', 'working', '']);
  const lines = kept.length;
  expect(now(two, 'working')[1]).toEqual(['check', 'working', '']);
  expect(kept).toHaveLength(lines);
  expect(now(one, 'unknown', 'it has not begun; look at the terminal')[0]).toEqual(['make', 'unknown', 'it has not begun; look at the terminal']);
  // Two minutes without news from a terminal are work, not «no news».
  expect(lineNow(teamView(kept), true, Date.now() + 120_000, { showAfterMs: 8_000, quietAfterMs: 60_000 })).toBe('working');
  now(one, 'done'); now(two, 'done'); line.over(true);
  expect(teamView(kept)).toMatchObject({ end: 'finished', members: [{ state: 'done', terminal: true }, { state: 'done', terminal: true }] });
});

test('the stop of the chat ends the terminals of its team, also one that is just opening', async () => {
  const { line, one, two, team, closed, kept, now } = onLine('t-stopped');
  one.opened = { terminalId: 'a', tile: { isAlive: true } }; now(one, 'working');
  two.opening = true; now(two, 'working');
  setTimeout(() => { two.opened = { terminalId: 'b', tile: { isAlive: true } }; two.opening = false; }, 20);
  expect(await stopTeamsOf('another chat', 'x')).toEqual([]);
  expect(await stopTeamsOf('chat', 'x')).toEqual([{ run: 't-stopped', ended: ['make', 'check'], left: [] }]);
  await Bun.sleep(1);
  expect([closed, team.stopped]).toEqual([['a', 'b'], 1]);
  expect(teamView(kept)).toMatchObject({ end: 'stopped', members: [{ state: 'stopped' }, { state: 'stopped' }] });
  line.over(true); // the work itself comes home later; the end is told once
  expect(kept.filter((row) => row.type === 'organ.dissolved')).toHaveLength(1);
});

test('after a restart the line of the chat says it until the person puts the team away, and a program that does not end keeps it there', async () => {
  const at = join(root, 'line'), kept: TeamLine[] = [], folder = new TeamFolder(join(at, 'terminal-teams'), 't-line').root;
  const share = { orders: 1, minutes: 1 }, code = `const { Family } = await import(${JSON.stringify(join(import.meta.dir, 'family.ts'))}); const f = new Family(${JSON.stringify(folder)}, 't-line', ${JSON.stringify(share)}, { session: 'chat-line', purpose: 'p' });
    for (const [name, state] of [['make', 'done'], ['check', 'working']]) { f.add({ id: 't-line/' + name, parent: 't-line', kind: 'terminal', agent: 'codex', given: ${JSON.stringify(share)}, does: name }); f.update('t-line/' + name, { state }); }`;
  const append = (_: string, rows: readonly TeamLine[]) => { kept.push(...rows.map((row) => ({ at: new Date().toISOString(), ...row }))); };
  for (const name of ['make', 'check']) append('', [{ type: 'member.joined', member: { id: `member-${name}`, name, role: 'member', body: 'terminal' } }, { type: 'node.started', elan: `member-${name}`, node: 'its part' }]);
  expect(spawnSync(process.execPath, ['-e', code], { encoding: 'utf8' }).stderr).toBe('');
  let deaf = true;
  const earlier = new AfterRestart(() => at, async () => (deaf ? [{ pid: 7, member: 'check' }] : []), () => {});
  const now = () => { const view = teamView(kept)!; return [lineNow(view, true, Date.now(), { showAfterMs: 8_000, quietAfterMs: 1 }), ...view.members.map((one) => [one.name, one.state, one.why ?? ''])]; };
  await tellCutOff('another chat', earlier, append);
  expect(teamView(kept)!.cutOff).toBeUndefined();
  await tellCutOff('chat-line', earlier, append); await tellCutOff('chat-line', earlier, append);
  expect(kept.filter((row) => row.type === 'team.cut-off')).toHaveLength(1);
  expect(now()).toEqual(['cut', ['make', 'done', ''], ['check', 'unknown', 'its program still runs without a window']]);
  expect((await stopTeamsOf('chat-line', 'x'))[0]!.left).toEqual(['check']);
  await tellCutOff('chat-line', earlier, append);
  expect(now()[0]).toBe('cut');
  deaf = false;
  expect((await stopTeamsOf('chat-line', 'x'))[0]!.left).toEqual([]);
  await Bun.sleep(1);
  await tellCutOff('chat-line', earlier, append);
  expect([teamView(kept)!.end, kept.filter((row) => row.type === 'team.cut-off').length]).toEqual(['stopped', 2]);
}, 20_000);

test('the last text of a terminal is kept for its tile, without a key in it and under no other name', () => {
  keepScreen('split-a1', ['$ codex  ', 'sk-proj-abcdefghijklmnopqrstuvwxyz123456', '', ''], root);
  expect(keptScreen('split-a1', root)).toStartWith('$ codex\n');
  expect(keptScreen('split-a1', root)).not.toContain('abcdefghij');
  expect([keptScreen('split-b', root), keptScreen('../split-a1', root)]).toEqual(['', '']);
});

test('the last text of a terminal that nobody closes ends after thirty days', () => {
  const home = mkdtempSync(join(tmpdir(), 'team-screens-')), day = 86_400_000;
  keepScreen('split-old', ['old'], home); keepScreen('split-new', ['new'], home);
  utimesSync(join(home, 'terminal-team-screens', 'split-old.txt'), new Date(Date.now() - 20 * day), new Date(Date.now() - 20 * day));
  expect(keptScreen('split-old', home, Date.now() + 2 * 3_600_000)).toBe('old');
  expect([keptScreen('split-old', home, Date.now() + 11 * day), keptScreen('split-new', home)]).toEqual(['', 'new']);
});

test('helpers without a terminal stand on the same line and in the same stop; one that does not answer is named', async () => {
  const kept: TeamLine[] = [], helper = (name: string, deaf = false) => ({ plan: { name, agent: 'helper', does: `reads ${name}`, writes: false }, state: 'working', why: '', running: true, stop() { this.state = 'stopped'; if (!deaf) this.running = false; } });
  const helpers = [helper('find-1'), helper('find-2', true)], team = { id: 't-helpers', plan: { way: 'handoff', purpose: 'p' }, members: [], helpers, stop: () => [] };
  const line = new TeamOnLine(team as unknown as Team, 'chat-h', async () => [], (_, rows) => { kept.push(...rows.map((row) => ({ at: new Date().toISOString(), ...row }))); });
  line.look();
  expect(teamView(kept)!.members.map((one) => [one.name, one.state, one.terminal ?? false])).toEqual([['find-1', 'working', false], ['find-2', 'working', false]]);
  expect(await stopTeamsOf('chat-h', 'x')).toEqual([{ run: 't-helpers', ended: ['find-1'], left: ['find-2'] }]);
}, 20_000);

test('eln reports each turn into the folder it was started with, and what it starts itself reports nothing', () => {
  const folder = new TeamFolder(root, 'e1');
  const line = startLine('eln', 'one', folder, 'go');
  expect(line.endsWith(' eln')).toBe(true);
  const env: NodeJS.ProcessEnv = { ELANOUS_TURN_REPORT: spawnSync('/bin/sh', ['-c', `${line.replace(/ eln$/u, '')}; printf %s "$ELANOUS_TURN_REPORT"`], { encoding: 'utf8' }).stdout };
  const report = takeTurnReport(env)!;
  expect(env).toEqual({});
  report.began();
  report.ended([{ role: 'assistant', content: 'old' }, { role: 'user', content: 'go' }, { role: 'assistant', content: 'Order e1-1 is done.' }, { role: 'tool', content: 'x' }]);
  report.ended([{ role: 'assistant', content: 'old words are not said again' }, { role: 'user', content: 'go' }]);
  expect(folder.read('one')).toEqual([{ kind: 'took', text: '' }, { kind: 'ended', text: 'Order e1-1 is done.', given: '' }, { kind: 'ended', text: '', given: '' }]);
  expect(takeTurnReport({})).toBeNull();
  expect(takeTurnReport({ ELANOUS_TURN_REPORT: join(root, 'nowhere') })).toBeNull();
});

test('a stop leaves a terminal alone in which the person has typed, names it, and says «stopped» of the other at once', async () => {
  const kept: Record<string, unknown>[] = [], closed: string[] = [];
  const one = (name: string) => ({ plan: { name, agent: 'codex', does: name, writes: false }, state: 'working', why: '', opening: false, use: new PersonUse(), settled: async () => {}, opened: { terminalId: `t-${name}`, tile: { isAlive: true } } });
  const typed = one('make'), other = one('check'), team = { id: 't-typed', plan: { way: 'handoff', purpose: 'p' }, members: [typed, other], helpers: [], stop: () => [] };
  notePersonKeys(typed.opened.tile, 'wait, first');
  const line = new TeamOnLine(team as unknown as Team, 'chat-typed', async (ids) => { closed.push(...ids); other.opened.tile.isAlive = false; return []; },
    (_, rows) => { kept.push(...rows.map((row) => ({ at: new Date().toISOString(), ...row }))); });
  line.look();
  expect(await stopTeamsOf('chat-typed', 'x')).toEqual([{ run: 't-typed', ended: ['check'], left: [], kept: ['make'] }]);
  await Bun.sleep(1);
  expect([closed, typed.opened.tile.isAlive]).toEqual([['t-check'], true]);
  expect(teamView(kept)).toMatchObject({ end: 'stopped', kept: ['make'], members: [{ state: 'stopped' }, { state: 'stopped' }] });
  expect(String(kept.at(-1)!.text ?? JSON.stringify(kept.at(-1)))).toContain('Left alone because the person uses the terminal: make.');
});

test('a stop leaves alone what the person has in hand: used within a minute, text that is not sent, or not to be read', async () => {
  const box = (words: string) => ['• done', '', `› ${words}`], menu = ['  Would you like to run the following command?', '', '› 1. Yes', '  2. No', '', '  enter to confirm · esc to cancel'];
  const old = Date.now() - 61_000;
  const holds = (rows: string[], press: (tile: object, use: PersonUse) => void, front = 'codex') => {
    const tile = { isAlive: true, shellPid: 1, cellsNow: async () => { if (!rows.length) throw new Error('gone'); const row = rows.findIndex((text) => text.startsWith('›')); return { rows: rows.map((text) => ({ text, firm: text })), cursor: { row, col: rows[row]!.length } }; } };
    const use = new PersonUse(); press(tile, use);
    return personHolds({ plan: { name: 'x', agent: 'codex', does: '', writes: false }, opened: { terminalId: 't', tile }, use } as unknown as Member, (async () => front) as never);
  };
  const answer = (tile: object, use: PersonUse) => { use.look(tile as never, true); notePersonKeys(tile, '1', old); use.look(tile as never, false); };
  expect(await holds(box('half'), () => {})).toBe(false); // our own line, nobody pressed a key
  expect(await holds(box(''), (tile) => notePersonKeys(tile, 'hi\r'))).toBe(true); // just used
  expect(await holds(box(''), (tile) => notePersonKeys(tile, 'hi\r', old))).toBe(false); // sent long ago
  expect(await holds(box('half a'), (tile) => notePersonKeys(tile, 'half a', old))).toBe(true);
  expect(await holds([], (tile) => notePersonKeys(tile, 'hi\r', old))).toBe(true); // cannot be read
  expect(await holds(box(''), (tile) => notePersonKeys(tile, 'x', old), 'other')).toBe(true); // another program of the person
  expect(await holds(box(''), answer)).toBe(false); // only a permission question was answered
  expect(await holds(box(''), (tile, use) => { use.look(tile as never, true); notePersonKeys(tile, '1'); })).toBe(false); // and this second
  expect(await holds(menu, answer)).toBe(false); // the next question is open
  expect(await holds(box(''), (tile, use) => { answer(tile, use); notePersonKeys(tile, 'and'); })).toBe(true); // went on typing
});

test('only the ended terminals of the team may go: none that works, asks, holds the keys of the person or is closed already', async () => {
  const box = ['• done', '', '› '], menu = ['  Would you like to run the following command?', '', '› 1. Yes', '  2. No', '', '  enter to confirm · esc to cancel'];
  const one = (name: string, state: string, more: { alive?: boolean; front?: string; rows?: string[] } = {}) => ({ plan: { name, agent: 'codex' }, state,
    opened: { terminalId: `t-${name}`, tile: { isAlive: more.alive ?? true, shellPid: more.front ?? 'codex', cellsNow: async () => ({ rows: (more.rows ?? box).map((text) => ({ text })) }) } } }) as unknown as Member;
  const typed = one('typed', 'done');
  notePersonKeys(typed.opened!.tile, 'and also\r');
  const members = [one('rests', 'done'), one('ended', 'failed', { alive: false }), one('bare', 'stopped', { front: 'shell' }), typed, one('works', 'working'), one('unsure', 'unknown'),
    one('other', 'done', { front: 'other' }), one('asks', 'done', { rows: menu }), one('gone', 'done', { alive: false }), { plan: { name: 'never', agent: 'codex' }, state: 'stopped' } as unknown as Member];
  const ended = await endedTiles(members, async (id) => id !== 't-gone', (async (pid: unknown) => pid) as never);
  expect(ended.map((row) => row.name)).toEqual(['rests', 'ended', 'bare']);
});

test('the notice of a program that cannot sign in is known by its own words; an answer about signing in is none', () => {
  expect(signInNotice('eln', 'Codex 인증 실패(주인 호스트): 자체 갱신과 다른 계정 전환이 모두 실패했습니다.')).toBe(true);
  expect(signInNotice('claude', 'Not logged in · Please run /login')).toBe(true);
  expect(signInNotice('codex', 'The page now says «Sign in with ChatGPT». '.repeat(20))).toBe(false);
  expect(signInScreen('codex', ['■ Your access token could not be', '  refreshed. Please log out and sign in again.', '', '› '])).toBe(true);
  expect(signInScreen('codex', ['Sign in with ChatGPT', ...Array.from({ length: 20 }, (_, i) => `row ${i}`)])).toBe(false);
});
