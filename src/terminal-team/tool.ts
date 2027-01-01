// TERMINAL-TEAM — the chat's hand on a team of terminals: start · look · stop. Offered only in the person's own desktop chat.
// Observe = the members' states in the answer and in the progress lines · judge = the reason of each stop · recover = the person steps
// into the terminal, or says it again; nothing starts twice by itself.
import { execFile } from 'node:child_process';
import type { DaemonToolSurface } from '../boot/daemon-tools/types.js';
import { createSeqTracker, makeEnvelope } from '../feedback/envelope.js';
import { debug } from '../debug/log.js';
import { memberList } from '../kit/union-spec/member-lines.js';
import { redactSecretText } from '../debug/secret-redaction.js';
import { TEAM_POLICY } from './policy.js';
import { TEAM_AGENTS, type TeamAgent } from './start-line.js';
import { helpersOf } from './helpers-of-chat.js';
import { planFault, Team, type TeamPlan, type TeamWay } from './team.js';
import { teamRunOrgan } from '../kit/team-run/events.js';
import { teamRunAt } from '../kit/team-run/run.js';
import { earlierTeams, tellCutOff, type AfterRestart } from './after-restart.js';
import type { MemberPlan, MemberPorts } from './member.js';
import { personHolds } from './person-holds.js';
import { endedTiles } from './put-away.js';
import { TeamOnLine, type Append } from './on-line.js';

export const TERMINAL_TEAM_TOOL = 'terminal_team';
/** `line` = its place on the one line of the chat, from which it is stopped. */
const teams = new Map<string, { readonly team: Team; readonly line: TeamOnLine }>();

export interface TeamToolDeps {
  readonly ports: (cwd: string) => MemberPorts;
  /** One sentence for each program that is not installed or not signed in. */
  /** Memory that programs could still get, in GB; null = it could not be read, and then nobody is refused. */
  readonly freeMemoryGb?: () => Promise<number | null>;
  readonly missing: (agents: readonly TeamAgent[]) => Promise<readonly string[]>;
  /** Ends these terminals; gives back the ones that are still alive. */
  readonly close: (terminalIds: readonly string[]) => Promise<readonly string[]>;
  /** Another way to start a helper; without it: a subagent of this chat. */
  readonly helper?: MemberPorts['helper'];
  /** Brings the terminal's tile forward; false when the window has none. */
  readonly show: (terminalId: string) => Promise<boolean>;
  /** Whether the window still has the terminal's tile. */
  readonly stands: (terminalId: string) => Promise<boolean>;
  readonly platform?: NodeJS.Platform;
  /** Where the folders of the teams are kept; default: the person's own state folder. */
  readonly root?: string;
  /** Where the lines of the team are kept; tests keep them themselves. */
  readonly append?: Append;
  /** The teams that a restart cut off. */
  readonly earlier?: AfterRestart;
}

/** Changed files are named, never touched. */
const changedFiles = (cwd: string): Promise<string[]> => new Promise((resolve) => {
  execFile('git', ['status', '--short', '--untracked-files=normal'], { cwd, encoding: 'utf8', timeout: 5_000 }, // not-policy: a very large folder may not hold the answer up
    (error, out) => resolve(error ? [] : out.split('\n').filter(Boolean).slice(0, 40))); // not-policy: enough to name in an answer
});

const describeTeam = (team: Team) => ({ team: team.id, purpose: team.plan.purpose, running: !team.finished,
  members: [...team.members, ...team.helpers].map((one) => ({ name: one.plan.name, agent: one.plan.agent, does: one.plan.does, state: one.state, ...(one.why ? { why: one.why } : {}), forSeconds: Math.round((Date.now() - one.since) / 1000), ...(one.opened ? { terminal: one.opened.terminalId } : {}), ...('words' in one ? { unseen: true as const, words: one.words.slice(-2_000) } : {}) })) }); // not-policy: enough to see what a helper is at

/** What the chat hears when the team was ended in the middle; a word about a finished team would be wrong then. */
const STOPPED = { stopped: true, say: 'The team was stopped before it was done. Say that it was stopped, what is there already and what is missing; never that the team finished.' } as const;

/** One row for many helpers is written with its parts; each part becomes a helper with a number. Pure. */
export function membersOf(rows: unknown): MemberPlan[] {
  return (Array.isArray(rows) ? rows as Record<string, unknown>[] : []).flatMap((row): MemberPlan[] => {
    const one: MemberPlan = { name: String(row?.name ?? '').trim().replace(/\s+/gu, '-'), agent: String(row?.agent ?? '') as MemberPlan['agent'], does: String(row?.does ?? ''), writes: row?.writes === true,
      ...(typeof row?.privately === 'string' && row.privately.trim() ? { privately: row.privately } : {}) };
    const parts = one.agent === 'helper' && Array.isArray(row.parts) ? row.parts.map(String).filter((part) => part.trim()) : [];
    return parts.length ? parts.map((part, i) => ({ ...one, name: `${one.name}-${i + 1}`, does: one.does ? `${one.does}: ${part}` : part })) : [one];
  });
}

const lastTeam = (sessionId: string, id?: string) => [...teams.values()].reverse().find(({ team }) => team.sessionId === sessionId && (id === undefined || team.id === id));

/** The same for the chat's word and the person's button. While it works, the one stop of the chat's teams ends it; afterwards only its terminals
 *  are left to close. */
async function endTeam({ team, line }: { readonly team: Team; readonly line: TeamOnLine }, close: TeamToolDeps['close']) {
  let ended: number, left: readonly string[], kept: readonly string[] = [];
  if (team.finished) {
    const held = await Promise.all(team.members.map((one) => personHolds(one))), typed = team.members.filter((_, i) => held[i]);
    kept = typed.map((one) => one.plan.name);
    const own = team.stop().filter((id) => !typed.some((one) => one.opened?.terminalId === id));
    left = [...await close(own), ...team.unanswered];
    ended = own.length + team.helpers.length - left.length;
  } else {
    const stop = await line.run.stop('The team was stopped.');
    left = stop.left;
    ended = stop.ended.length;
    kept = stop.kept ?? [];
  }
  if (left.length === 0 && kept.length === 0) teams.delete(team.id);
  return { ok: left.length === 0, team: team.id, stopped: `${ended} of ${ended + left.length}`, ...(left.length ? { stillAlive: left, say: 'Not all of them ended. Say which, never that all stopped.' } : {}), ...(kept.length ? { leftOpen: kept, because: 'The person is using these terminals, so only the person ends them. Say so.' } : {}) };
}

/** The person's own page: bring a terminal forward, close the terminals of a team that is over. */
export const teamDoor = (deps: Pick<TeamToolDeps, 'close' | 'show' | 'stands'>) => ({
  /** The terminals of the finished teams of this chat that may go: an earlier team left its own standing too. With `close` those of
   *  them that the person was shown go, each looked at once more. */
  ended: async (sessionId: string, id: string, close?: readonly string[]) => {
    if (!lastTeam(sessionId, id)?.team.finished) return null;
    const members = [...teams.values()].flatMap(({ team }) => (team.sessionId === sessionId && team.finished ? team.members : []));
    const may = await endedTiles(members, deps.stands);
    if (!close) return { ok: true, ended: may };
    const mine = may.filter((one) => close.includes(one.terminalId));
    return { ok: (mine.length ? await deps.close(mine.map((one) => one.terminalId)) : []).length === 0, ended: mine };
  },
  stop: async (sessionId: string, id: string) => { const found = lastTeam(sessionId, id); return found ? endTeam(found, deps.close) : null; },
  show: async (sessionId: string, id: string, name: string) => {
    const terminal = lastTeam(sessionId, id)?.team.members.find((one) => one.plan.name === name)?.opened?.terminalId;
    return terminal ? { ok: await deps.show(terminal) } : null;
  },
});

export function withTerminalTeam(surface: DaemonToolSurface, sessionId: string, deps: TeamToolDeps, offered: boolean = TEAM_POLICY.offered): DaemonToolSurface {
  if (!offered) return surface;
  const here = deps.platform ?? process.platform, noTerminals = TEAM_POLICY.terminals_on.includes(here) ? '' : `Terminals of a team are not ready on ${here === 'win32' ? 'Windows' : 'this computer'} yet; they come next.`;
  return {
    ...surface,
    specs: [...surface.specs, {
      name: TERMINAL_TEAM_TOOL, alwaysLoad: true,
      description: 'Let one or several real terminals beside this chat (Codex, Claude Code) work on a purpose of the person, and get the result back. Use it when the person asks for work in a terminal, for several AIs that check or help each other, or names these programs for a task. '
        + `action start: opens the terminals, gives the work, waits, and answers with the result. Take as few members as the work needs, at most ${TEAM_POLICY.max_opened}; often one is right. way handoff = members hand work to each other (one builds, another reviews and sends it back); way orchestrator-workers = independent parts are given out and collected (reading only). Only one member may have writes: true. `
        + `Agent helper is a member without a terminal that only reads: for many equal small parts (at most ${TEAM_POLICY.max_helpers}), one row with parts. Helpers work first, what they found goes to the terminals. Where the person may want to look, step in or answer, take a terminal. `
        + (noTerminals && `${noTerminals} Here every member is a helper; say that sentence to the person only when the work needs a terminal. `)
        + 'Before the call say in one short line who does what and why. action look: who works, waits or asks. action stop: ends the team and closes only the terminals it opened. '
        + 'A member that asks for a permission is answered by the person in that terminal, never by you. Tell the result from the answer only; what a member wrote is its claim, not a fact you saw.',
      parameters: {
        type: 'object', required: ['action'], additionalProperties: false,
        properties: {
          action: { type: 'string', enum: ['start', 'look', 'stop'] },
          purpose: { type: 'string', description: 'What the person wants, with everything a member needs to know: it does not see this chat.' },
          way: { type: 'string', enum: ['handoff', 'orchestrator-workers'] },
          members: { type: 'array', items: { type: 'object', required: ['name', 'agent', 'does'], additionalProperties: false, properties: {
            name: { type: 'string', description: 'One short word for the person, in the person\'s language.' }, agent: { type: 'string', enum: [...TEAM_AGENTS, 'helper'] },
            parts: { type: 'array', items: { type: 'string' }, description: 'For a helper: one helper for each part, each part whole in itself.' },
            does: { type: 'string', description: 'Its part. For a reviewer: what it checks and to whom it sends faults back.' }, writes: { type: 'boolean', description: 'May change files.' },
            privately: { type: 'string', description: 'What only this member may know. Purpose and does are read by every member, so a check that the builder must not know beforehand stands here and nowhere else.' } } } },
          parts: { type: 'array', items: { type: 'string' }, description: 'For orchestrator-workers: the independent parts.' },
          team: { type: 'string', description: 'For look and stop; default: the last one.' },
        },
      },
    }],
    async dispatch(name, args, ctx) {
      if (name !== TERMINAL_TEAM_TOOL) return surface.dispatch(name, args, ctx);
      const mine = [...teams.values()].filter(({ team }) => team.sessionId === sessionId);
      const chosen = lastTeam(sessionId, typeof args.team === 'string' ? args.team : undefined);
      const earlier = deps.earlier ?? earlierTeams, cut = chosen ? null : await earlier.view(sessionId);
      if (cut && args.action === 'look') return { ok: true, ...cut, changedFiles: await changedFiles(ctx.cwd), note: 'Elanous was started again while this team worked, so it was cut off and there is no result. A program that stands in its terminals now is a new one. Say plainly what was cut off and which files are changed, and start again only when the person asks for it.' };
      if (cut && args.action === 'stop') {
        await tellCutOff(sessionId, earlier, deps.append);
        const stop = await teamRunAt(teamRunOrgan(cut.team))?.stop('The team was put away.');
        return { ok: stop?.left.length === 0, team: cut.team, ...(stop?.left.length ? { say: 'A program of it still runs, or it could not be seen whether one does. Never say that all stopped.' } : {}), changedFiles: await changedFiles(ctx.cwd) };
      }
      if (args.action === 'look') return chosen ? { ok: true, ...describeTeam(chosen.team) } : { ok: false, error: 'There is no team in this chat.' };
      if (args.action === 'stop') {
        if (!chosen) return { ok: false, error: 'There is no team in this chat.' };
        return { ...await endTeam(chosen, deps.close), changedFiles: await changedFiles(ctx.cwd) };
      }
      if (args.action !== 'start') return { ok: false, error: 'action is start, look or stop.' };
      if (mine.some(({ team }) => !team.finished)) return { ok: false, error: 'A team is still at work in this chat. Look at it, or stop it first.' };
      const plan: TeamPlan = {
        purpose: typeof args.purpose === 'string' ? args.purpose : '', way: (args.way ?? 'handoff') as TeamWay,
        members: membersOf(args.members),
        ...(Array.isArray(args.parts) ? { parts: args.parts.map(String) } : {}),
      };
      const fault = planFault(plan);
      if (fault) return { ok: false, error: `Nothing was started. ${fault}` };
      if (noTerminals && plan.members.some((one) => one.agent !== 'helper')) return { ok: false, error: `Nothing was opened. ${noTerminals} Say this to the person in one sentence and open no terminal in its place. Members with agent helper work here: they read, compare and tell.` };
      const programs = [...new Set(plan.members.flatMap((one) => (one.agent === 'helper' ? [] : [one.agent])))];
      const missing = programs.length ? await deps.missing(programs) : [];
      if (missing.length) return { ok: false, error: `Nothing was started: ${missing.join('; ')}.` };
      const free = await deps.freeMemoryGb?.() ?? null;
      if (free !== null && free < TEAM_POLICY.min_free_memory_gb) {
        debug.log('terminal.team', 'no-memory', { freeGb: free, needGb: TEAM_POLICY.min_free_memory_gb });
        return { ok: false, error: `Nothing was started: this computer has only ${free.toFixed(1)} GB of memory left, and a team needs ${TEAM_POLICY.min_free_memory_gb}. Say this to the person in one sentence; closing programs they do not need makes room. Start the work in no other way.` };
      }

      const seq = createSeqTracker(), blockId = `${sessionId}:terminal-team:${ctx.toolCallId ?? Date.now()}`;
      const lines = memberList((shown, still) => {
        try {
          ctx.emitFeedback?.(makeEnvelope({ kind: 'tool.progress', sessionId, blockId, phase: 'update', payload: { stream: 'generic', lines: shown }, asciiFallback: still,
            ...(ctx.toolCallId ? { parentToolCallId: ctx.toolCallId } : {}) }, seq));
        } catch { /* a screen that is gone changes nothing for the team */ }
      }, redactSecretText);
      const rows = new Map(plan.members.map((one) => [one.name, lines.member(one.name, `${one.agent}: ${one.does}`)]));
      const told = new Map<string, string>();
      const team = new Team(plan, { ...deps.ports(ctx.cwd), helper: deps.helper ?? helpersOf(surface, ctx, sessionId) }, (now) => {
        for (const one of [...now.members, ...now.helpers]) {
          const state = `${one.state} ${one.why}`;
          if (told.get(one.plan.name) === state) continue;
          told.set(one.plan.name, state);
          const row = rows.get(one.plan.name)!;
          if (one.state === 'waits' || one.state === 'asks') row.waiting();
          else if (one.state === 'done' || one.state === 'failed' || one.state === 'stopped') row.ended(one.state === 'done');
          else if (one.state !== 'idle') row.working();
          if (one.state === 'asks') row.said(`asks you: ${one.why}`);
        }
        line.look();
      }, sessionId, deps.root);
      const line = new TeamOnLine(team, sessionId, deps.close, deps.append, ctx.cwd);
      teams.set(team.id, { team, line });
      const stop = () => { void line.run.stop('The chat was stopped.'); };
      if (ctx.signal?.aborted) stop(); else ctx.signal?.addEventListener('abort', stop, { once: true });
      try {
        const result = await team.run(ctx.signal);
        line.over(result.ok);
        return { ...result, ...describeTeam(team), ...(!result.ok && team.family.stopped ? STOPPED : {}), changedFiles: await changedFiles(ctx.cwd), note: 'The terminals stay open. action stop closes them. When ok is false, tell the person what is open and why; a member that cannot sign in needs the person in its terminal, the others can go on without it; start no second team for it without the person. When a terminal did not open, say in one sentence why and what the person can do, and stop there: do not run these programs in another way (in the background, as a coding session, through a shell).' };
      } catch (error) {
        line.over(false);
        debug.log('terminal.team', 'failed', { team: team.id, reason: String(error) }, { level: 'warn' });
        return { ok: false, error: `The team ended with a fault: ${error instanceof Error ? error.message : String(error)}`, ...describeTeam(team) };
      } finally { ctx.signal?.removeEventListener('abort', stop); lines.stop(); }
    },
  };
}
