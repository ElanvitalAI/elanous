// MISSION-MODEL-MEASURED: which model a mission really ran on. A CLI starts on its own default unless told, and its words are no proof.
// Observe: codex writes the model of every turn in its session file · claude puts it on every answer line. Decide: the measured name is the
// only one recorded, and only once a turn of it succeeded (a refused model stands in the session file too). Recover: a mission asked for one model and answered by another, or by none it can name, stops with both names.
import { readFileSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** Why this body cannot take a model by name, or null. Only a CLI whose answering model can be read back may be asked for one. */
export function modelRefusal(agent: string | undefined): string | null {
  return agent === 'codex' || agent === 'claude' ? null : `--model needs --agent codex or claude: ${agent ?? 'the brain door'} does not say which model answered`;
}

export function modelArgs(agent: string, args: readonly string[], model: string | undefined, effort?: string): string[] {
  if (!model) return [...args];
  return agent === 'codex' ? [args[0]!, '-m', model, ...codexEffortArgs(effort), ...args.slice(1)] : ['--model', model, ...args];
}

/** CODEX-MISSION-THINKS-ENOUGH: a mission must finish the job, so it says how hard to think; a review keeps the CLI's own. */
export const codexEffortArgs = (effort: string | undefined): string[] => effort ? ['-c', `model_reasoning_effort="${effort}"`] : [];

/** The effort of role `implement` (brain-door.yaml `codex_effort`) for a model that role names; any other model keeps its own level. */
export function codexMissionEffort(model: string | undefined): string | undefined {
  if (!model) return undefined;
  const { liveBrainDoor, loadBrainDoorPolicy } = require('../kit/brain-door/index.js') as typeof import('../kit/brain-door/index.js');
  return liveBrainDoor().candidatesFor('implement').some(c => c.provider === 'codex' && c.model === model) ? loadBrainDoorPolicy().policy?.roles.implement?.codexEffort : undefined;
}

/** What a codex child must know about its sandbox. A dearer model asked for the rerun by itself; terra stopped at the first refused write
 *  (12-22: 7 of 7 missions ended at `bun install`). The reviewer still decides every rerun. */
const CODEX_SANDBOX_NOTE = 'Your commands start inside a sandbox: outside this folder it is read-only and there is no network. When a command fails because of that '
  + '(EROFS, EPERM, read-only file system, network), run the same command again asking for escalated permissions (sandbox_permissions require_escalated '
  + 'with a one-line justification); a reviewer decides. Report a block only after that is refused.';

/** The prompt of a codex child: a run that may ask for escalation is told how. */
export function codexPrompt(prompt: string, args: readonly string[]): string {
  return args.includes('--approve-for-me') ? `${CODEX_SANDBOX_NOTE}\n\n${prompt}` : prompt;
}

/** The model a codex mission runs when nobody names one: the brain door's implement route of this account, else HQ's codex backend route.
 *  Without it the CLI takes its own default (12-22: 209 missions chosen as terra ran on astra). Only for an account the policy names: a
 *  person's own login (none, or `default`) keeps the model of their CLI, which may be too old to be offered the policy's (0.156.1). */
export function codexMissionModel(account: string | null | undefined): string | undefined {
  if (!account || account === 'default') return undefined;
  const { liveBrainDoor } = require('../kit/brain-door/index.js') as typeof import('../kit/brain-door/index.js');
  const own = liveBrainDoor().candidatesFor('implement').find(c => c.provider === 'codex' && !c.unresolved && c.accounts.includes(account));
  if (own) return own.model;
  const { liveRelayPolicy, liveRelayRef } = require('../llm/brain-relay/policy.js') as typeof import('../llm/brain-relay/policy.js');
  const backend = liveRelayPolicy().policy.backends.codex;
  const ref = backend ? liveRelayRef(backend) : null;
  if (!ref?.ref) throw new Error(`mission-model-unknown: no policy names the codex model (${ref?.why ?? 'mix.yaml hq_relay.backends.codex is missing'})`);
  return ref.ref;
}

/** The same model, or its dated release. */
const same = (asked: string, answered: string): boolean => answered === asked || (answered.startsWith(`${asked}-`) && /^\d{8}$/.test(answered.slice(asked.length + 1)));

/** The model of the last turn in a codex session file. */
export function codexSessionModel(home: string | null, sessionId: string): string | null {
  const root = join(home ?? join(homedir(), '.codex'), 'sessions');
  try {
    const file = readdirSync(root, { recursive: true }).map(String).filter(name => name.endsWith(`${sessionId}.jsonl`)).sort().at(-1);
    if (!file) return null;
    const turns = readFileSync(join(root, file), 'utf8').split('\n').filter(line => line.includes('"turn_context"')).flatMap(line => {
      try { const row = JSON.parse(line) as { type?: string; payload?: { model?: unknown } }; return row.type === 'turn_context' && typeof row.payload?.model === 'string' ? [row.payload.model] : []; }
      catch { return []; }
    });
    return turns.at(-1) ?? null;
  } catch { return null; }
}

export interface ModelMeasure { line(line: string): void; end(mustProve?: boolean): string | null; readonly answered: string | null }

/** `stop` is called once, as soon as another model than the asked one answers. `end` gives the refusal, or null. `mustProve` false: the policy, not a
 *  person, named the model — a CLI that left no record is then only recorded as not known. */
export function measureModel(agent: string, asked: string | undefined, home: string | null, stop: () => void): ModelMeasure {
  let ran: string | null = null, answered: string | null = null, wrong: string | null = null, sessionId: string | null = null;
  const saw = (model: string | null, proven: boolean): void => {
    if (!model) return;
    ran = model;
    if (proven) answered = model;
    if (asked && !wrong && !same(asked, model)) { wrong = model; stop(); }
  };
  return {
    get answered() { return wrong ?? answered; },
    line(text) {
      if (!text.startsWith('{')) return;
      let e: { type?: string; thread_id?: unknown; parent_tool_use_id?: unknown; message?: { model?: unknown } };
      try { e = JSON.parse(text) as typeof e; } catch { return; }
      if (agent === 'codex') {
        if (e.type === 'thread.started' && typeof e.thread_id === 'string') sessionId = e.thread_id;
        else if (sessionId && (e.type === 'turn.completed' || (!ran && e.type?.startsWith('item.')))) saw(codexSessionModel(home, sessionId), e.type === 'turn.completed');
      // A helper of the CLI (parent_tool_use_id) may run on a smaller model; `<synthetic>` is the CLI's own text.
      } else if (agent === 'claude' && e.type === 'assistant' && !e.parent_tool_use_id && typeof e.message?.model === 'string' && !e.message.model.startsWith('<')) saw(e.message.model, true);
    },
    end(mustProve = true) {
      if (agent === 'codex' && sessionId) saw(codexSessionModel(home, sessionId), false);
      if (wrong) return `mission-model-mismatch: ${asked} was asked for and ${wrong} answered`;
      return mustProve && asked && !answered ? `mission-model-unknown: ${asked} was asked for and the ${agent} CLI left no record of the model that answered` : null;
    },
  };
}
