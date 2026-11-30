// SIM-WORLD supervisors · REMOTE-HAND-HQ-STATE (0.3.40 P0 · 11-30 06:1x live «원격 손 9개 증설 → 순증 0») — a remote hand works
// from HQ's mail and board, never from its own host's.
//   H1 HQ holds the hand's cell ⊕ N mails (N seeded) → the remote ChecklistList · MsgList · goal-drive cells read exactly HQ's
//      («내 칸 있음 · 우편 N») · the remote host's own ledger is never opened
//   H2 a remote MsgPost / ✋ lands in HQ's mailbox under the wrapper's seat (the 11-30 #13480 shape: it sat on the remote host)
//   H3 HQ cut → every call is refused with the reason (a read is not «0» · a write lands nowhere) ⊕ one unreachable line per
//      call · goal-drive keeps the last HQ read · HQ back → the next call works
//   H4 an MCP call for another seat is refused · the door refuses a caller without the wrapper mark
//   H5 the installed eln hands msg|work|release|checklist to the wrapper (the zshenv PATH shadow) · HQ itself never forwards
//   H6 a write whose answer is lost after HQ ran it → «indeterminate» (not «failed») · the same write again returns HQ's first
//      result through its request id — one row on HQ, not two · boot noise shaped like an answer is never a success
// Only the outside is faked (the ssh hop = the door called in process · HQ's ledger = an in-memory runtime set); the routing,
// the door, the request-id keep, the refusal and the cell read are the product's kit (src/kit/remote-hand). LLM 0 · no ssh ·
// one temp dir for the door's kept answers.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { formatHqDoorAnswer, hqBackedRuntime, type HqDoorRun } from '../../../kit/remote-hand/hq-ledger.js';
import { runHqToolDoor } from '../../../kit/remote-hand/hq-tool-door.js';
import { remoteHandCliForward } from '../../../kit/remote-hand/cli-forward.js';
import { handCellState } from '../../../session-autopilot/goal-drive.js';
import { hqChecklistCells, type WorkCell } from '../../../tui/seat-work-pull.js';
import type { ToolRuntime } from '../../../tool-runtime/types.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });

interface Mail { id: number; from: string; to: string; body: string }

/** One ledger (HQ's or the remote host's): mail rows ⊕ board cells, behind msg_list · msg_post · checklist_list runtimes. */
class Ledger {
  mail: Mail[] = [];
  cells: WorkCell[] = [];
  opened = 0;
  runtimes(): ToolRuntime<any, any>[] {
    const self = this;
    const spec = {} as never;
    return [
      { id: 'msg_list', spec, async run(req: { to: string }) { self.opened++; const messages = self.mail.filter((m) => m.to === req.to); return { ok: true, count: messages.length, messages }; } },
      { id: 'msg_post', spec, async run(req: { from: string; to: string; body: string }) { self.opened++; const message = { id: self.mail.length + 1, from: req.from, to: req.to, body: req.body }; self.mail.push(message); return { ok: true, message }; } },
      { id: 'checklist_list', spec, async run() { self.opened++; return { ok: true, items: self.cells }; } },
    ];
  }
}

async function runRemoteHandHqState(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const requestsDir = mkdtempSync(join(tmpdir(), 'sim-hq-requests-'));
  try { return await scene(ctx, requestsDir); } finally { rmSync(requestsDir, { recursive: true, force: true }); }
}

async function scene(ctx: SimWorldScenarioContext, requestsDir: string): Promise<SimWorldScenarioOutcome> {
  const seat = 'HAND-19';
  const hqEln = `/s/${seat}/.hq-bin/eln#${ctx.engine}-${ctx.seed}`; // one cell-read cache key per run
  const hq = new Ledger();
  const here = new Ledger(); // the remote host's own stores — the bug read these
  const n = 1 + Math.floor(ctx.random() * 5); // seeded: the mail count varies, the outcome must not
  for (let i = 0; i < n; i++) hq.mail.push({ id: i + 1, from: 'OP', to: seat, body: `assign ${i + 1}` });
  hq.cells = [{ id: 'RES-LOOP-STABLE', title: 'loop agent stable', status: 'yellow', owner: seat, priority: 'P0' }, { id: 'OTHER', title: 'x', status: 'yellow', owner: 'HAND-20', priority: 'P1' }];
  // The outside: the ssh hop = the HQ door in process under the wrapper's env (seat fixed · remote host named).
  let up = true;
  let dropAnswer = false; // H6: HQ runs the call, the answer never comes back
  const lines: string[] = [];
  const doorEnv = { ELANOUS_REMOTE_HOST: 'hostb', ELANOUS_TRACK: seat };
  const hop: HqDoorRun = async (argv) => {
    if (!up) return { status: 255, stdout: '', stderr: 'ssh: connect to host hq-host port 22: Operation timed out' };
    const [, word, door, runtime, , b64, , surface, , requestId] = argv;
    if (word !== 'work' || door !== 'hq-tool') return { status: 2, stdout: '', stderr: `not the door: ${argv.join(' ')}` };
    const { answer, exit } = await runHqToolDoor(runtime!, { argsB64: b64!, surface: surface!, ...(requestId ? { requestId } : {}) }, { env: doorEnv, runtimes: () => hq.runtimes(), workCells: () => hq.cells, requestsDir });
    if (dropAnswer) return { status: 255, stdout: '', stderr: 'Connection to hq-host closed by remote host.' };
    return { status: exit, stdout: `boot noise {"ok":true,"result":{}}\n${formatHqDoorAnswer(answer)}`, stderr: '' };
  };
  const syncHop = (argv: readonly string[]) => {
    if (!up) return { status: 255, stdout: '', stderr: 'ssh: timed out' };
    return { status: 0, stdout: formatHqDoorAnswer({ ok: true, result: argv[3] === 'work-cells' ? hq.cells : null }), stderr: '' };
  };
  const tool = (id: string) => hqBackedRuntime(here.runtimes().find((r) => r.id === id)!, { hqEln: () => hqEln, seat: () => seat, run: hop, log: (event, data) => { lines.push(`${event} ${data.tool}`); } });

  // H1 — reads are HQ's.
  const inbox = await tool('msg_list').run({ to: seat }, { surface: 'tui' }) as { count: number };
  const board = await tool('checklist_list').run({}, { surface: 'tui' }) as { items: WorkCell[] };
  const cells = hqChecklistCells(hqEln, 1_000, syncHop);
  const state = handCellState(seat, cells);
  if (inbox.count !== n || board.items.map((c) => c.id).join(',') !== 'RES-LOOP-STABLE,OTHER' || state !== 'open' || here.opened !== 0) return fail('H1-reads-hq', { inbox: inbox.count, n, board: board.items.length, state, localOpened: here.opened });
  // H2 — writes are HQ's (the #13480 alert ⊕ its ✋ shape).
  const posted = await tool('msg_post').run({ from: seat, to: 'OP', body: 'RES-LOOP-STABLE: blocked on a scenario path' }, { surface: 'tui' }) as { message: Mail };
  const opMail = hq.mail.filter((m) => m.to === 'OP').map((m) => `${m.from}:${m.id}`).join(',');
  if (opMail !== `${seat}:${n + 1}` || posted.message.id !== n + 1 || here.mail.length !== 0) return fail('H2-writes-hq', { opMail, posted, local: here.mail.length });
  // H3 — HQ cut: refused with the reason, nothing written anywhere · goal-drive keeps the last HQ read · HQ back works.
  up = false;
  const cutWrite = await tool('msg_post').run({ from: seat, to: 'OP', body: 'during the cut' }, { surface: 'tui' }).catch((e: Error) => e.message);
  const cutRead = await tool('msg_list').run({ to: seat }, { surface: 'tui' }).catch((e: Error) => e.name);
  const cutCells = hqChecklistCells(hqEln, 1_000 + 61_000, syncHop);
  if (cutWrite !== 'HQ 원장 연결 실패 (msg_post) — 이 호스트의 우편·판에는 읽지도 쓰지도 않았다 (원격 손의 원장 = HQ 하나): exit 255: ssh: connect to host hq-host port 22: Operation timed out'
    || cutRead !== 'HqLedgerUnreachable' || hq.mail.length !== n + 1 || here.opened !== 0 || handCellState(seat, cutCells) !== 'open') return fail('H3-cut', { cutWrite, cutRead, hqMail: hq.mail.length, localOpened: here.opened });
  up = true;
  const back = await tool('msg_list').run({ to: seat }, { surface: 'tui' }) as { count: number };
  if (back.count !== n) return fail('H3-back', back);
  if (lines.join('|') !== 'forwarded msg_list|forwarded checklist_list|forwarded msg_post|unreachable msg_post|unreachable msg_list|forwarded msg_list') return fail('H3-lines', lines);
  // H4 — an MCP call for another seat · a door caller without the wrapper mark.
  const mcp = await tool('msg_list').run({ to: 'HAND-20' }, { surface: 'mcp', authenticatedSeat: 'HAND-20' }).catch((e: Error) => e.message);
  const bare = await runHqToolDoor('msg_post', { argsB64: Buffer.from('{}').toString('base64') }, { env: { ELANOUS_TRACK: seat }, runtimes: () => hq.runtimes() });
  if (mcp !== `msg_list: a remote hand forwards MCP ledger calls only for its own seat (${seat}) — this host keeps no ledger` || bare.exit !== 2 || hq.mail.length !== n + 1) return fail('H4-refusals', { mcp, bare });
  // H5 — the installed entry forwards the four words · HQ (wrapper mark) never forwards again.
  const fwd = remoteHandCliForward(['work', 'next', '--json'], { ELANOUS_HQ_ELN: hqEln });
  const onHq = remoteHandCliForward(['work', 'next', '--json'], { ELANOUS_HQ_ELN: hqEln, ELANOUS_REMOTE_HOST: 'hostb' });
  if (JSON.stringify(fwd) !== JSON.stringify([hqEln, 'work', 'next', '--json']) || onHq !== null) return fail('H5-cli-forward', { fwd, onHq });
  // H6 — lost answer of a write: indeterminate · the same write again = HQ's first result (one row) · noise is never success.
  lines.length = 0;
  dropAnswer = true;
  const lostArgs = { from: seat, to: 'OP', body: 'cell RES-LOOP-STABLE green' };
  const lost = await tool('msg_post').run(lostArgs, { surface: 'tui' }).catch((e: Error) => e.name);
  dropAnswer = false;
  const again = await tool('msg_post').run(lostArgs, { surface: 'tui' }) as { message: Mail };
  const greens = hq.mail.filter((m) => m.body === 'cell RES-LOOP-STABLE green').length;
  const noiseOnly: HqDoorRun = async () => ({ status: 0, stdout: '{"ok":true,"result":{"ok":true}}\n', stderr: '' });
  const noise = await hqBackedRuntime(here.runtimes()[0]!, { hqEln: () => hqEln, run: noiseOnly, log: () => {} }).run({ to: seat }, { surface: 'tui' }).catch((e: Error) => e.name);
  if (lost !== 'HqLedgerIndeterminate' || greens !== 1 || again.message.id !== n + 2 || noise !== 'HqLedgerUnreachable' || lines.join('|') !== 'indeterminate msg_post|forwarded msg_post')
    return fail('H6-lost-answer', { lost, greens, again: again.message.id, noise, lines });
  ctx.recorder.event('sup:remote-hand-hq-state', { mail: n, cell: state, cut: 'refused' });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'REMOTE-HAND-HQ-STATE', title: 'a remote hand reads HQ\'s mail and board and writes HQ\'s ledger through its wrapper · HQ cut → refused (never «0», never local) · MCP for another seat refused · the installed eln forwards the four words · a lost write answer is indeterminate and its retry writes once', run: runRemoteHandHqState },
];
