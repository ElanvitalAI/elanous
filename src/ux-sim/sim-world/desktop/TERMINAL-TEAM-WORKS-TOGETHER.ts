// TERMINAL-TEAM — terminals get work from the chat, hand it to each other, and the result comes back once.
//
// S: the chat could open terminals and type into them, but nothing came back, and no terminal could give work to another.
// C: a program ends its turn for many reasons, asks questions, is closed, or two of them answer each other for ever.
// Q: does the chat get the members' own result, and does every other end have its name?
// A: real shells and stand-in programs that start with the same words as Codex and Claude Code and report through the same hooks.
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PreviewTerminal } from '../../../preview/terminal.js';
import { Team, planFault, type TeamPlan } from '../../../terminal-team/team.js';
import { AfterRestart } from '../../../terminal-team/after-restart.js';
import type { MemberPorts, OpenTile } from '../../../terminal-team/member.js';
import type { HelperStart } from '../../../terminal-team/helper.js';
import type { TeamAgent } from '../../../terminal-team/start-line.js';
import { withTerminalTeam } from '../../../terminal-team/tool.js';
import type { DaemonToolSurface } from '../../../boot/daemon-tools/types.js';
import type { TeamLine } from '../../../kit/team-run/events.js';
import { teamView } from '../../../kit/team-run/view.js';
import type { SimWorldScenario } from '../types.js';

const TURN_REPORT = join(import.meta.dir, '../../../tui/turn-report.ts');

// What it does with an order stands in the order itself: «PLAY <word>».
const STAND_IN = String.raw`#!/usr/bin/env bun
import { readFileSync, appendFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
const args = process.argv.slice(2), name = process.argv[1].split('/').at(-1), claude = name === 'claude', eln = !claude && name !== 'codex';
// eln reports with its own code; what it finds in its environment is what the team typed.
const report = eln ? (await import('${TURN_REPORT}')).takeTurnReport() : null;
const at = (flag) => args[args.indexOf(flag) + 1];
const settings = claude ? JSON.parse(readFileSync(at('--settings'), 'utf8')) : null;
const notify = claude || eln ? null : JSON.parse(args.find((one) => one.startsWith('notify=')).slice(7));
let hook = (moment, more) => {
  if (eln) { if (moment === 'UserPromptSubmit') report.began(); else if (moment === 'Stop') report.ended([{ role: 'user', content: more.given }, { role: 'assistant', content: more.last_assistant_message }]); }
  else if (claude) spawnSync('/bin/sh', ['-c', settings.hooks[moment][0].hooks[0].command], { input: JSON.stringify({ hook_event_name: moment, ...more }) });
  else if (moment === 'Stop') spawnSync(notify[0], [...notify.slice(1), JSON.stringify({ type: 'agent-turn-complete', 'input-messages': [more.given], 'last-assistant-message': more.last_assistant_message })]);
};
let box = '', state = 'box', asked = 0;
const draw = () => process.stdout.write('\x1b[2J\x1b[H' + (state === 'working' ? '• Working (1s • esc to interrupt)' : state === 'question' ? 'Would you like to run the following command?\r\n\r\n› 1. Yes\r\n  2. No\r\n\r\n  enter to confirm · esc to cancel' : 'ready')
  + (state === 'question' ? '' : '\r\n\r\n' + (claude || eln ? '❯' : '›') + ' ' + (box || '\x1b[2mAsk anything\x1b[0m') + '\r\n\x1b[3;' + (3 + box.length) + 'H'));
const turn = (line) => {
  state = 'working'; draw();
  const file = /Read (\S+\.md)/.exec(line)?.[1];
  const order = file ? readFileSync(file, 'utf8') : '', id = /Order (\S+) is done/.exec(order)?.[1] ?? /order (\S+) is/.exec(line)?.[1];
  const play = /PLAY ([a-z]+(?:-[a-z]+)*)/.exec(order)?.[1] ?? 'plain';
  if (play === 'silent') hook = () => {}; // an eln from before turn reports
  hook('UserPromptSubmit', { prompt: line });
  appendFileSync(process.env.TEAM_LOG, JSON.stringify({ name, id, play, reminded: !file, pid: process.pid }) + '\n');
  const said = (text, end = 'ok') => hook('Stop', { given: line, last_assistant_message: text + (end ? '\n\nOrder ' + id + ' ' + (end === 'ok' ? 'is done.' : end === 'failed' ? 'could not be done.' : end) : '') });
  if (!claude && !eln && file) hook('Stop', { given: line, last_assistant_message: '{"title":"a name for the talk"}' }); // as the real one does
  setTimeout(() => {
    const data = /^Your part: (.*)$/m.exec(order)?.[1] ?? '', open = /^Still open: (.*)$/m.exec(order)?.[1] ?? '', to = (name, left) => 'goes to «' + name + '»: ' + left;
    if (play === 'leaves') process.exit(0);
    if (play === 'killed') process.kill(process.pid, 'SIGKILL'); // what a full computer does to it
    if (play === 'cannot') said('No network here.', 'failed');
    else if (play.startsWith('signed-out') && eln) said('Codex 인증 실패(주인 호스트): 자체 갱신과 다른 계정 전환이 모두 실패했습니다. eln provider codex account list 로 계정을 확인하세요.', '');
    else if (play === 'forgets' && file) said('It is all there.', '');
    else if (play === 'other-number') hook('Stop', { given: 'a hidden turn', last_assistant_message: 'title\nOrder t0-9 is done.' });
    else if (play === 'asks' && !asked) { asked = 1; state = 'question'; hook('PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'npm test' } }); draw(); return; }
    else if (play === 'pair') {
      if (data.includes('builds')) { writeFileSync('built.txt', open.includes('empty') ? 'full' : ''); said(open.includes('empty') ? 'filled it' : 'made built.txt', to('review', 'review built.txt again ' + (open.includes('empty') ? 2 : 1))); }
      else if (readFileSync('built.txt', 'utf8')) said('built.txt is there and reviewed'); else said('read it', to('build', 'built.txt is empty'));
    }
    else if (play === 'closes') said(data.includes('builds') ? 'built and looked at by myself' : 'read by another one');
    else if (play === 'forever') said('x' + Math.random(), to(data.includes('one') ? 'b' : 'a', 'more ' + Math.random()));
    else said('done by ' + name + ' in ' + process.cwd().split('/').at(-1));
    // The hook of a real program runs before its screen is quiet again.
    setTimeout(() => { state = 'box'; box = ''; draw(); }, play === 'forgets' ? 1500 : 0);
  }, play === 'silent' ? 3000 : 300);
};
process.stdin.setRawMode(true); process.stdin.resume(); draw();
process.stdin.on('data', (piece) => { const text = piece.toString('utf8');
  if (state === 'question') { if (text === '\r') { state = 'box'; hook('Stop', { given: '', last_assistant_message: 'ran it\n\nOrder ' + last + ' is done.' }); draw(); } return; }
  if (text !== '\r') { box += text; draw(); return; } const line = box; box = ''; turn(line); });
let last = ''; const first = args.at(-1); last = /([^/]+)\.md/.exec(first ?? '')?.[1] ?? '';
if (first) setTimeout(() => turn(first), 200);
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TERMINAL-TEAM-WORKS-TOGETHER',
  title: 'Terminals take work from the chat, hand it to each other and give one result back; every other end is named',
  async run(ctx) {
    const root = ctx.universeRoot, bin = join(root, 'stand-ins'); mkdirSync(bin, { recursive: true });
    for (const name of ['codex', 'claude', 'eln']) { writeFileSync(join(bin, name), STAND_IN); chmodSync(join(bin, name), 0o755); }
    const wrong: string[] = [];
    const expect = (what: string, got: unknown, want: unknown) => {
      ctx.recorder.event('terminal.team.case', { what, got });
      if (JSON.stringify(got) !== JSON.stringify(want)) wrong.push(`${what}: ${JSON.stringify(got)} ≠ ${JSON.stringify(want)}`);
    };
    const play = async (name: string, plan: Omit<TeamPlan, 'purpose'>, during?: (tiles: OpenTile[], team: Team) => Promise<void>, helper?: HelperStart) => {
      const cwd = join(root, helper ? `${name}-helped` : name); mkdirSync(cwd); const log = join(cwd, '.log'), tiles: OpenTile[] = [];
      const ports: MemberPorts = { ...(helper ? { helper } : {}), async open(line) {
        if (name === 'full') throw new Error('The window already holds 8 views. Close one first.');
        const tile = new PreviewTerminal({ cwd, cols: 500, rows: 30, useRegistry: true, shell: '/bin/sh', env: { TEAM_LOG: log, CODEX_HOME: root } });
        tile.start();
        // A login shell puts its own folders first again: the stand-ins are named by their place, so no real program can start here.
        if (!/^(codex|claude) |^ELANOUS_TURN_REPORT='[^']+' eln$/.test(line)) throw new Error(`unexpected start: ${line}`);
        tile.write(`${line.endsWith(' eln') ? line.replace(/eln$/u, `${bin}/eln`) : `${bin}/${line}`}\r`);
        const one = { terminalId: `t${tiles.length}`, tile }; tiles.push(one); return one;
      } };
      const states = new Set<string>();
      const team = new Team({ purpose: `PLAY ${name}`, ...plan }, ports, (now) => { for (const one of now.members) states.add(`${one.plan.name} ${one.state}${one.why ? `: ${one.why}` : ''}`); }, '', root);
      // A case that hangs says where, long before the runner gives up on the whole scene.
      const guard = setTimeout(async () => {
        const at = wrong.push(`${name} hangs: ${JSON.stringify([...states])}`) - 1;
        for (const { tile } of tiles) {
          const rows = (await tile.cellsNow()).rows.map((row) => row.text.trim()).filter(Boolean).slice(-6);
          wrong[at] += ` | alive ${tile.isAlive}: ${rows.join(' / ').slice(0, 400)}`;
        }
        team.stop();
      }, 60_000); // not-policy: a case takes under twenty seconds
      try {
        const [result] = await Promise.all([team.run(), during?.(tiles, team)]);
        return { result, states: [...states], turns: existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((row) => JSON.parse(row) as { name: string; reminded: boolean }) : [], cwd, terminals: tiles.length, team };
      } finally { clearTimeout(guard); for (const { tile } of tiles) (tile as PreviewTerminal).stop(); }
    };
    const one = (agent: TeamAgent = 'codex'): Omit<TeamPlan, 'purpose'> => ({ way: 'handoff', members: [{ name: 'one', agent, does: 'all of it', writes: true }] });
    try {
      const cases: Array<() => Promise<void>> = [
        ...(['codex', 'claude', 'eln'] as const).map((agent) => async () => {
          const run = await play(`plain-${agent}`, one(agent));
          expect(`${agent}: its answer comes back`, [run.result.ok, run.result.answer, run.turns.length, run.result.open], [true, `done by ${agent} in plain-${agent}`, 1, []]);
        }),
        async () => {
          const run = await play('pair', { way: 'handoff', members: [{ name: 'build', agent: 'codex', does: 'builds', writes: true }, { name: 'review', agent: 'claude', does: 'reviews and sends faults back', writes: false, privately: 'the file may not be empty' }] });
          expect('built, reviewed, sent back, repaired, passed', [run.result.ok, run.result.steps.map((step) => step.who), run.terminals, readFileSync(join(run.cwd, 'built.txt'), 'utf8')], [true, ['build', 'review', 'build', 'review'], 2, 'full']);
          const letters = Array.from({ length: 4 }, (_, i) => readFileSync(join(root, 'terminal-teams', run.team.id, 'orders', `${run.team.id}-${i + 1}.md`), 'utf8')).join('');
          expect('nobody reads or writes a machine form in a terminal', [/[{}]|"done"/.test(letters + run.result.answer), run.result.steps.map((step) => step.to)], [false, ['review', 'build', 'review', undefined]]);
          const orders = (n: number) => readFileSync(join(root, 'terminal-teams', run.team.id, 'orders', `${run.team.id}-${n}.md`), 'utf8').includes('may not be empty');
          expect('a private word is read by its member only', [orders(1), orders(2)], [false, true]);
          expect('nobody was reminded while it worked', run.turns.some((turn) => turn.reminded), false);
          expect('one record of the family', run.team.family.list().map((row) => [row.parent, row.level, row.used.orders]), [[null, 0, 0], [run.team.id, 1, 2], [run.team.id, 1, 2]]);
          expect('the folder of orders is the person\'s alone', (statSync(join(root, 'terminal-teams', run.team.id)).mode & 0o777).toString(8), '700');
        },
        async () => {
          const run = await play('closes', { way: 'handoff', members: [{ name: 'build', agent: 'codex', does: 'builds', writes: true }, { name: 'review', agent: 'claude', does: 'reviews', writes: false }] });
          expect('a builder cannot close the job before the reviewer', [run.result.ok, run.result.steps.map((step) => step.who), run.result.answer.includes('read by another one')], [true, ['build', 'review'], true]);
        },
        async () => {
          const run = await play('forever', { way: 'handoff', members: [{ name: 'a', agent: 'codex', does: 'one', writes: true }, { name: 'b', agent: 'claude', does: 'two', writes: false }] });
          expect('two that never end are stopped', [run.result.ok, run.result.steps.length <= 7], [false, true]);
        },
        async () => { const run = await play('full', one()); expect('a window without room is named', run.result.open, ['one: its terminal did not open: The window already holds 8 views. Close one first.']); },
        async () => { const run = await play('leaves', one()); expect('the program ended', [run.result.ok, run.result.open], [false, ['one: the program ended before it was done']]); },
        async () => {
          const resting = await play('silent', one('eln'), async (_, team) => { const until = Date.now() + 40_000; while (Date.now() < until && !team.members.some((member) => member.state === 'unknown')) await new Promise((next) => { setTimeout(next, 200); }); team.stop(); });
          expect('a program that rests without a report is «not known», not «working»', resting.states.includes('one unknown: it rests, but it has reported nothing; look at the terminal'), true);
        },
        async () => { const run = await play('cannot', one('claude')); expect('it says that it could not', [run.result.ok, run.result.answer], [false, 'No network here.']); },
        async () => {
          const alone = await play('signed-out', one('eln'));
          expect('who cannot sign in is said to be that, at once, and is asked nothing more', [alone.result.ok, alone.result.open, alone.turns.length, alone.states.some((state) => state.startsWith('one asks'))], [false, ['one: it cannot sign in'], 1, false]);
        },
        async () => {
          const mixed = await play('signed-out-pair', { way: 'orchestrator-workers', parts: ['first', 'second', 'third'], members: [{ name: 'out', agent: 'eln', does: 'looks', writes: false }, { name: 'in', agent: 'codex', does: 'looks', writes: false }] });
          expect('the others go on, and who cannot sign in gets no second part', [mixed.turns.filter((turn) => turn.name === 'eln').length, mixed.turns.filter((turn) => turn.name === 'codex').length >= 2, mixed.result.open.includes('out: it cannot sign in')], [1, true, true]);
        },
        async () => { const run = await play('forgets', one()); expect('reminded once, then done', [run.result.ok, run.turns.map((turn) => turn.reminded)], [true, [false, true]]); },
        async () => {
          const run = await play('asks', one('claude'), async (tiles) => {
            await new Promise((r) => setTimeout(r, 3_500)); await (tiles[0]!.tile as PreviewTerminal).write('\r'); // the person's own Enter
          });
          expect('a permission is shown and waits for the person', [run.result.ok, run.states.includes('one asks: Bash: npm test')], [true, true]);
        },
        async () => {
          const run = await play('other-number', one(), async (tiles, team) => { await new Promise((r) => setTimeout(r, 3_000)); expect('a number that is not ours is no result', team.finished, false); (tiles[0]!.tile as PreviewTerminal).stop(); });
          expect('closed in the middle', [run.result.ok, run.result.open], [false, ['one: the terminal was closed']]);
        },
        async () => {
          const run = await play('other-number-2', one(), async (_tiles, team) => { await new Promise((r) => setTimeout(r, 2_000)); team.stop();
            let refused = ''; try { team.family.add({ id: 'x', parent: team.id, kind: 'terminal', agent: 'codex', given: { orders: 1, minutes: 1 } }); } catch (error) { refused = (error as Error).message; }
            expect('after a stop nothing new starts', refused, 'The team was stopped: nothing new starts.'); });
          expect('ended by the person', [run.result.ok, run.result.open], [false, ['one: stopped']]);
        },
      ];
      // The person begins a line of their own in a member between two orders: the next order waits beside it until the box is free.
      cases.push(async () => {
        const run = await play('pair-2', { way: 'handoff', members: [{ name: 'build', agent: 'codex', does: 'builds', writes: true }, { name: 'review', agent: 'claude', does: 'reviews', writes: false }] }, async (tiles, team) => {
          const until = (what: () => boolean) => (async () => { for (const end = Date.now() + 30_000; !what() && Date.now() < end;) await new Promise((next) => { setTimeout(next, 50); }); })();
          const build = () => team.members[0]!;
          await until(() => build().state === 'done');
          (tiles[0]!.tile as PreviewTerminal).write('mine');
          await until(() => build().state === 'waits');
          await new Promise((next) => { setTimeout(next, 4_500); });
          expect('the order waits beside the half line', [build().state, build().why, (await tiles[0]!.tile.cellsNow()).rows.some((row) => row.text.trim() === '› mine')], ['waits', 'its line may hold text that is not sent yet', true]);
          (tiles[0]!.tile as PreviewTerminal).write('\r');
        });
        expect('it goes on by itself when the box is free', [run.result.ok, run.result.steps.length, run.turns.filter((turn) => turn.reminded).length], [true, 4, 1]);
      });
      cases.push(async () => { const run = await play('killed', one()); expect('a program that the computer ended is named', [run.result.ok, run.result.open], [false, ['one: the program ended before it was done']]); });
      // The service dies without a word while three programs work: they end with it, nothing starts again, and the next service says so.
      cases.push(async () => {
        const cwd = join(root, 'dies'), log = join(cwd, '.log'), file = join(cwd, 'service.ts'); mkdirSync(cwd);
        const from = (path: string) => JSON.stringify(join(import.meta.dir, '../../..', path));
        writeFileSync(file, `import { Team } from ${from('terminal-team/team.ts')};
import { PreviewTerminal } from ${from('preview/terminal.ts')};
const members = ['codex', 'claude', 'eln'].map((agent) => ({ name: agent + '-1', agent, does: 'works', writes: false }));
const team = new Team({ purpose: 'PLAY other-number', way: 'orchestrator-workers', parts: ['a', 'b', 'c'], members }, { async open(line) {
  const tile = new PreviewTerminal({ cwd: ${JSON.stringify(cwd)}, cols: 500, rows: 30, useRegistry: true, shell: '/bin/sh', env: { TEAM_LOG: ${JSON.stringify(log)}, CODEX_HOME: ${JSON.stringify(cwd)} } });
  tile.start();
  tile.write((line.endsWith(' eln') ? line.replace(/eln$/u, ${JSON.stringify(`${bin}/eln`)}) : ${JSON.stringify(`${bin}/`)} + line) + '\\r');
  return { terminalId: line.slice(0, 5), tile };
} }, () => {}, 'chat-of-dies', ${JSON.stringify(root)});
await team.run();
`);
        const service = Bun.spawn([process.execPath, file], { cwd, stdout: 'ignore', stderr: Bun.file(join(cwd, 'err')) });
        const pids = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((row) => (JSON.parse(row) as { pid: number }).pid) : []);
        const lives = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
        for (const end = Date.now() + 40_000; pids().length < 3 && service.exitCode === null && Date.now() < end;) await new Promise((next) => { setTimeout(next, 200); });
        const began = pids();
        expect('three programs work', [began.length, began.every(lives)], [3, true]);
        service.kill('SIGKILL'); await service.exited;
        for (const end = Date.now() + 10_000; began.some(lives) && Date.now() < end;) await new Promise((next) => { setTimeout(next, 200); });
        expect('no program is left without its service', began.filter(lives).length, 0);
        const seen = await new AfterRestart(() => root).view('chat-of-dies');
        expect('the next service says what was cut off', [seen?.cutOff, seen?.members.map((member) => [member.name, member.state, member.why])], [true, ['codex-1', 'claude-1', 'eln-1'].map((name) => [name, 'stopped', 'Elanous was started again'])]);
        expect('nothing started again by itself', pids().length, 3);
      });
      // One terminal makes, three helpers without a terminal read, one terminal checks. A helper dies, one is stopped.
      cases.push(async () => {
        const began: string[] = [], tried = new Map<string, number>();
        const helper: HelperStart = async (task, signal, seen) => {
          seen.started(); began.push(task.name); tried.set(task.name, (tried.get(task.name) ?? 0) + 1);
          const part = /\[read-(\d)\]/.exec(task.prompt)![1]!;
          if (task.name === 'read-2') throw new Error('its connection broke');
          seen.said(`reading ${part}`);
          if (part === '3') return new Promise((resolve) => { signal.addEventListener('abort', () => resolve({ ok: false, output: '' }), { once: true }); });
          await new Promise((r) => { setTimeout(r, 300); });
          return { ok: true, output: `part ${part} stands in a.ts:${part}` };
        };
        const row = (n: number) => ({ name: `read-${n}`, agent: 'helper' as const, does: `reads part ${n}`, writes: false });
        const run = await play('pair', { way: 'handoff', members: [{ name: 'build', agent: 'codex', does: 'builds', writes: true }, row(1), row(2), row(3), { name: 'review', agent: 'claude', does: 'reviews', writes: false }] }, async (_tiles, team) => {
          await new Promise((r) => { setTimeout(r, 1_000); });
          team.helpers[2]!.stop('stopped by the person');
          team.family.handLead(`${team.id}/read-1`, 'the chat was closed'); expect('the lead is a role', team.family.lead, `${team.id}/read-1`); team.family.handLead(team.id, 'it is back');
        }, helper);
        const found = readFileSync(join(root, 'terminal-teams', run.team.id, 'orders', `${run.team.id}-found.md`), 'utf8');
        expect('each piece has its finder, the terminals go on with it', [run.result.steps.map((step) => step.who), run.terminals, found], [['read-1', 'read-1 (for read-2)', 'build', 'review', 'build', 'review'], 2, '## read-1\n\npart 1 stands in a.ts:1\n\n## read-1 (for read-2)\n\npart 2 stands in a.ts:2']);
        expect('what is missing is named, and it is not «done»', [run.result.ok, run.result.open[0]], [false, 'read-3: stopped by the person; its part is missing: reads part 3']);
        expect('the stopped one is not started again', began.filter((name) => name === 'read-3').length, 1);
        expect('helpers stand in the same record', run.team.family.list().filter((one) => one.kind === 'unseen').map((one) => [one.level, one.state, one.takenOverBy ?? '']), [[1, 'done', ''], [1, 'failed', `${run.team.id}/read-1`], [1, 'stopped', '']]);
        expect('nobody is left behind', run.team.unanswered, []);
      });
      // Its member's terminal closes: the helper keeps what it had and ends. A stop ends the rest and names who does not answer.
      cases.push(async () => {
        const deaf: HelperStart = async (_task, _signal, seen) => { seen.started(); seen.said('half of it'); await new Promise((r) => { setTimeout(r, 6_000); }); return { ok: true, output: 'too late' }; };
        const team = new Team({ purpose: 'PLAY none', way: 'handoff', members: [{ name: 'one', agent: 'codex', does: 'x', writes: true }, { name: 'h', agent: 'helper', does: 'reads', writes: false, under: 'one' }, { name: 'g', agent: 'helper', does: 'reads', writes: false }] },
          { open: async () => { throw new Error('no room'); }, helper: deaf }, () => {}, '', root);
        const going = team.run();
        await new Promise((r) => { setTimeout(r, 300); });
        expect('two levels in one record', team.family.list().map((row) => row.level), [0, 1, 2, 1]);
        await team.members[0]!.order(`${team.id}-9`, 'x', undefined);
        expect('a lost parent ends its helper only', team.helpers.map((one) => [one.state, one.why]), [['stopped', 'the member it worked for is gone'], ['working', '']]);
        team.stop();
        expect('who does not answer a stop is named', team.unanswered, ['h', 'g']);
        const end = await going;
        expect('a late answer is not taken', [end.ok, end.steps], [false, []]);
        expect('what it had is kept', readFileSync(join(root, 'terminal-teams', team.id, 'orders', `${team.id}-1-kept.md`), 'utf8'), 'half of it');
        await new Promise((r) => { setTimeout(r, 6_500); });
        expect('then all have ended', team.unanswered, []);
      });
      // Windows: helpers work as a team, with the one line; a terminal is refused in one sentence and nothing opens.
      cases.push(async () => {
        const lines: TeamLine[] = [], surface = { specs: [], dispatch: async () => null } as unknown as DaemonToolSurface;
        const helper: HelperStart = async (task, _signal, seen) => { seen.started(); return { ok: true, output: `${task.name} read it` }; };
        const tool = withTerminalTeam(surface, 'windows-chat', { root, helper, platform: 'win32', missing: async () => { throw new Error('a program was looked for'); }, close: async (ids) => ids, show: async () => false, stands: async () => false,
          ports: () => ({ open: async () => { throw new Error('a terminal opened'); } }), append: (_organ, more) => { lines.push(...more); } });
        const start = (members: object[]) => tool.dispatch('terminal_team', { action: 'start', purpose: 'compare', members }, { cwd: root } as never) as Promise<{ ok: boolean; error?: string; steps?: { who: string; said: string }[] }>;
        const refused = await start([{ name: 'make', agent: 'codex', does: 'builds', writes: true }]);
        expect('a terminal on Windows is refused, and nothing is written', [refused.ok, refused.error?.includes('not ready on Windows yet'), lines.length], [false, true, 0]);
        const done = await start([{ name: 'read', agent: 'helper', does: 'reads', parts: ['a', 'b'] }]);
        expect('helpers alone work there', [done.ok, done.steps], [true, [{ who: 'read-1', said: 'read-1 read it' }, { who: 'read-2', said: 'read-2 read it' }]]);
        expect('the same one line', teamView(lines)?.members.map((one) => [one.name, one.state]), [['read-1', 'done'], ['read-2', 'done']]);
      });
      ctx.recorder.step('cases');
      await Promise.all(Array.from({ length: 4 }, async () => { for (let next = cases.shift(); next; next = cases.shift()) await next(); }));
      const two = [{ name: 'a', agent: 'codex', does: 'x', writes: true }, { name: 'b', agent: 'claude', does: 'y', writes: true }] as const;
      expect('the second level is the last one', planFault({ purpose: 'p', way: 'handoff', members: [{ name: 'a', agent: 'codex', does: 'x', writes: false }, { name: 'h', agent: 'helper', does: 'x', writes: false, under: 'a' }, { name: 'deep', agent: 'helper', does: 'x', writes: false, under: 'h' }] }), 'A helper works for a member that is not in the team.');
      expect('two writers in one folder are refused', planFault({ purpose: 'p', way: 'handoff', members: two })?.includes('Only one member'), true);
      expect('more than the limit is refused', planFault({ purpose: 'p', way: 'handoff', members: ['a', 'b', 'c', 'd'].map((name) => ({ name, agent: 'codex' as const, does: 'x', writes: false })) })?.includes('at most 3'), true);
      return wrong.length ? { ok: false, reason: 'terminal-team', diff: wrong.join('\n') } : { ok: true };
    } catch (error) { return { ok: false, reason: 'terminal-team', diff: [...wrong, String((error as Error).stack ?? error)].join('\n') }; }
  },
}];
