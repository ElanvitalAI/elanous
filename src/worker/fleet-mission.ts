// UNION-MEMBER-MISSION: a mission as a fleet body. The capsule lifecycle (own folder, push check, salvage, cleanup) is the one every body has;
// only the worker differs: `eln mission run` starts the host's own CLI on its own sign-in, or a mission that thinks over the HQ relay where there is none.
// Observe: the mission's record and the memory of its process tree. Decide: the delivery check, not the CLI's word. Recover: the same mission
// session is asked for what is missing; a CLI that cannot start ends the body, and the caller moves the work to another one.
import { execFile } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createMissionOutStore, type MissionAgent } from '../agent-mission/mission-out.js';
import { modelRefusal } from '../agent-mission/mission-model.js';
import { parseAcpModelRef } from '../llm/acp-llm/backends.js';
import { HQ_RELAY_PROVIDER_NAME } from '../llm/brain-relay/client.js';
import { parseHqRelayRef } from '../llm/brain-relay/policy.js';
import { childHarnessEndLine, type ChildHarnessContinueResult } from './child-harness-continue.js';
import { createChildHarnessFleetDriver, realChildHarnessHost, type CapsuleBodyInput, type ChildHarnessDriverOptions, type ChildHarnessHost } from './fleet-child-harness.js';
import type { FleetDriver } from './fleet.js';

type Env = Readonly<Record<string, string | undefined>>;
type Status = { answeredModel?: string; status?: string; body?: string; error?: string; tried?: { class?: string }[] };
/** One call of the body's own `eln mission` command: the JSON it answers. */
export type MissionCall = (body: CapsuleBodyInput, args: readonly string[]) => Promise<Record<string, unknown>>;

/** The agent and the model the goal asked for. A relayed brain names its relay in the environment, and the relay says which model answered.
 *  A CLI that cannot say it would leave a guess in the receipt: it is refused, never swapped. */
export function missionBrainFor(env: Env): { agent: MissionAgent; model: string | null } {
  const model = env.ELANOUS_LLM_MODEL, provider = env.ELANOUS_LLM_PROVIDER;
  if (parseHqRelayRef(model)) return { agent: 'acp-hq-relay', model: null };
  const acp = parseAcpModelRef(model);
  const agent = acp?.backend ?? (provider === 'openai-codex' ? 'codex' : provider);
  const name = acp ? acp.model : model;
  if (!agent || !name) throw new Error(`no mission CLI runs ${model ?? 'an unnamed brain'} (${provider ?? 'no provider'})`);
  const refused = modelRefusal(agent);
  if (refused) throw new Error(refused);
  return { agent: agent as MissionAgent, model: name };
}

const call: MissionCall = (body, args) => new Promise((resolve, reject) => {
  const [command, ...head] = body.workdir.eln.argv;
  execFile(command!, [...head, ...args], { cwd: body.cwd, env: body.workdir.env as NodeJS.ProcessEnv, encoding: "utf8", maxBuffer: 16 * 1024 * 1024, timeout: 120_000 }, (error, stdout, stderr) => {
    const at = stdout.indexOf('{');
    try { resolve(JSON.parse(stdout.slice(at)) as Record<string, unknown>); }
    catch { reject(new Error(`mission ${args[1]}: ${(stderr || stdout || error?.message || 'no answer').trim().split('\n').at(-1)!.slice(0, 400)}`)); }
  });
});

export function createMissionFleetDriver(host: ChildHarnessHost = realChildHarnessHost, options: Omit<ChildHarnessDriverOptions, 'runBody'> = {},
  mission: MissionCall = call, pollMs = 5_000): FleetDriver {
  const workers = new Map<string, number>();
  const runBody = async (body: CapsuleBodyInput): Promise<ChildHarnessContinueResult> => {
    const { agent, model } = missionBrainFor(body.workdir.env), { id: self, scratchDir, artifactsDir } = body.workdir.body!;
    // A relay mission has no session to go on in: what is missing is asked of a new one in the same folder.
    const relayed = agent === 'acp-hq-relay';
    let id = body.repair?.sessionId ?? null, turns = 0;
    const ask = async (text: string): Promise<Status> => {
      const prompt = join(scratchDir, `mission-${++turns}.md`), out = join(scratchDir, `mission-${turns}.out.md`);
      writeFileSync(prompt, text);
      const files = ['--prompt-file', prompt, '--out', out, '--json'];
      const started = await mission(body, id && !relayed ? ['mission', 'continue', id, ...files]
        : ['mission', 'run', '--agent', agent, ...(model ? ['--model', model] : ['--keep-work']), '--deliverable', 'code', ...files]);
      if (typeof started.missionId !== 'string') throw new Error(`the ${agent} mission did not start: ${String(started.error ?? started.message ?? 'no mission id')}`);
      id = started.missionId;
      const store = createMissionOutStore(body.workdir.env.ELANOUS_STATE_DIR ?? body.workdir.stateRoot);
      for (;;) {
        const worker = store.read(id)?.workerPid;
        if (worker) workers.set(self, worker);
        const now = await mission(body, ['mission', 'status', id, '--json']) as Status;
        if (now.status !== 'running') return now;
        if (body.signal.aborted) { await mission(body, ['mission', 'cancel', id, '--json']); return { ...now, status: 'cancelled', error: 'stopped by the fleet' }; }
        await new Promise(done => { const timer = setTimeout(done, pollMs); body.signal.addEventListener('abort', () => { clearTimeout(timer); done(null); }, { once: true }); });
      }
    };
    // A session that only had to put its receipt right makes no new commit, and the mission reads that as no progress.
    const ended = (s: Status) => s.status === 'done' || s.tried?.at(-1)?.class === 'no-progress';
    // The mission's own environment is filtered, so the folder for the receipt is named in the text.
    const whole = `${body.goal}\n\nELANOUS_ELAN_ARTIFACTS is the folder ${artifactsDir}. End with one line: CHILD_HARNESS_END done <what you did>, or CHILD_HARNESS_END blocked <reason>.`;
    const goOn = (what: string) => relayed ? `${whole}\n\nAn earlier mission did part of this in your folder. ${what}` : what;
    let last = await ask(body.repair ? goOn(body.repair.feedback) : whole);
    const said = () => last.body ?? last.error ?? '';
    let gap: string | null = null;
    for (;;) {
      if (!ended(last) || body.signal.aborted || childHarnessEndLine(said())?.state === 'blocked') break;
      gap = await body.unfinished?.(said(), { open: turns <= (body.continues ?? 0) }) ?? null;
      if (!gap || turns > (body.continues ?? 0)) break;
      last = await ask(goOn(`The work is not delivered yet: ${gap}\nYour changes are still in ${body.cwd}. Finish what is missing, then end your turn.`));
    }
    const blocked = childHarnessEndLine(said())?.state === 'blocked';
    const ok = ended(last) && !gap && !blocked && !body.signal.aborted;
    return { state: ok ? 'done' : 'blocked', turns, sessionId: id, brains: [{ provider: relayed ? HQ_RELAY_PROVIDER_NAME : body.workdir.env.ELANOUS_LLM_PROVIDER ?? agent, model: last.answeredModel ?? null }], reply: said(),
      reason: ok ? `${agent} mission ${id} completed` : `${agent} mission ${id}: ${gap ?? (blocked ? said() : last.error ?? last.status ?? 'unknown').slice(0, 400)}` };
  };
  const capsule = createChildHarnessFleetDriver(host, { ...options, runBody });
  return {
    ...capsule, id: 'mission',
    // The capsule's folder, salvage and continue settings are the child harness's.
    async spawn(input, driverPolicy, emit, fleetPolicy, onPid) {
      const shared = fleetPolicy?.drivers['child-harness'];
      if (!shared) throw new Error('A mission body requires the shared child-harness lifecycle policy');
      return capsule.spawn(input, shared, emit, fleetPolicy, onPid);
    },
    // The member's process is the mission's worker, not this one.
    async collect(ref, policy, state) {
      const got = await capsule.collect(ref, policy, state), pid = workers.get(ref);
      return got.result?.code && pid ? { ...got, result: { ...got.result, pid } } : got;
    },
    rss: async ref => { const pid = workers.get(ref); return pid ? host.rssBytes(pid) : null; },
  };
}
