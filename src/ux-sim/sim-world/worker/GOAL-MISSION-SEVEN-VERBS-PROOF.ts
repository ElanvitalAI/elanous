// SUBAGENT-NO-LIMITS ⑥: the third body of the 7 verbs × 3 bodies table. HETERO-M1-LIVE-RUNNER walks all seven units on a hand tab, a
// child harness and a subagent; here a relayed mission walks them the way a mission can: its brain (HQ, scripted) calls RunShell with
// the shipped unit's own command, and the real CLI writes the run receipt on this host. Nothing inside the shell is faked, so a verb
// that needs what a mission's shell never carries (a brain, a search key, a member session) ends here with its real reason.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createMissionOutStore, runMissionOutWorker } from '../../../agent-mission/mission-out.js';
import { shellQuote } from '../../../els/runtime-adapters/common.js';
import { shippedVerbCatalog, standaloneVerbUnit } from '../../../graph-runner/verb-catalog.js';
import { openTriggerRegistry, registerTrigger, retireTrigger, triggerDeclDefaults } from '../../../loops/trigger-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { missionVerbReceiptExit } from './mission-verb-receipt.js';

const repo = resolve(import.meta.dir, '../../../..');
/** What each unit reaches in a mission's shell today. `why` = the reason the unit itself gives when it does not finish. */
export const MISSION_VERBS: Readonly<Record<string, { exit: string; why?: string }>> = {
  watch: { exit: 'done' },
  decide: { exit: 'done' },
  execute: { exit: 'done' },
  research: { exit: 'failed', why: 'no available providers' },
  make: { exit: 'failed', why: 'the maker wrote no document' },
  verify: { exit: 'rework', why: 'no handoff' },
  remember: { exit: 'failed', why: 'requires a verified member session' },
};

export async function missionVerbs(root: string, verbs: readonly string[]) {
  const cwd = join(root, 'work'), state = join(root, 'state'), marker = join(cwd, 'ready.txt'), shellEnv = join(root, 'mission-shell.env'), trigger = 'mission-verb-fixture';
  mkdirSync(cwd, { recursive: true });
  const git = (...args: string[]) => Bun.spawnSync(['git', '-c', 'user.email=t@sim.invalid', '-c', 'user.name=Sim', ...args], { cwd });
  git('init', '-q'); writeFileSync(marker, 'ready\n'); git('add', '.'); git('commit', '-qm', 'base');
  const catalog = shippedVerbCatalog().catalog!;
  const db = openTriggerRegistry(state);
  try {
    registerTrigger(db, { ...triggerDeclDefaults(), cutoverAfter: 0, graphId: trigger, file: standaloneVerbUnit(catalog, 'watch')!.path, owner: 'sim',
      condition: { predicate: { kind: 'watch', watch: `file-exists:${join(root, 'never')}` }, cooldownMin: 1, onMaxWait: 'card' }, goal: { kind: 'file-mtime', path: marker } });
    retireTrigger(db, trigger);
  } finally { db.close(); }
  const extra: Record<string, object> = {
    watch: { condition: { kind: 'watch', watch: `file-exists:${marker}` } },
    decide: { options: [{ key: 'ready', requires: ['ready'] }] },
    make: { goal: 'Write a short document named fixture.md.' },
    execute: { action: 'trigger.revive', params: { graphId: trigger }, undo: { action: 'trigger.retire', graphId: trigger } },
    remember: { write: [{ key: 'fixture', text: 'A mission reached the remember unit.' }] },
  };
  const commandOf = (verb: string) => {
    const unit = standaloneVerbUnit(catalog, verb)!;
    const envelope: Record<string, unknown> = { ask: `Handle the synthetic fixture: ${verb}`, prior: { ready: true },
      context: { workdir: cwd, artifacts: join(cwd, 'artifacts'), ...extra[verb] } };
    const command = [process.execPath, join(repo, 'bin/elanous.mjs'), '--config-dir', state, 'graph', 'run', unit.path, '--json',
      '--input', JSON.stringify(Object.fromEntries(unit.inputs.map(k => [k, envelope[k]])))].map(shellQuote).join(' ');
    return `env -0 > ${shellQuote(shellEnv)} && test -z "\${XAI_API_KEY}\${OPENAI_API_KEY}\${TAVILY_API_KEY}\${CLAUDE_CODE_OAUTH_TOKEN}\${ELANOUS_BRAIN_RELAY_TOKEN}" && ${command}`;
  };
  const store = createMissionOutStore(root);
  const record = store.create({ agent: 'acp-hq-relay', cwd, deliverable: 'document', prompt: 'Walk the verb units.', outputPath: join(root, 'internal'), targetOutputPath: join(root, 'result') });
  const answers: string[] = [];
  const fetchRelay = (async (input, init) => {
    if (String(input).endsWith('/close')) return Response.json({ parkedEnded: 0 });
    const request = JSON.parse(String(init?.body));
    const last = request.messages.at(-1)?.content;
    if (Array.isArray(last) && last[0]?.type === 'tool_result') answers.push(JSON.stringify(last[0].content));
    const verb = verbs[answers.length];
    const event = verb ? { type: 'tool_call', id: `verb-${verb}`, name: 'RunShell', args: { command: commandOf(verb) } } : { type: 'text', delta: 'Walked the units.' };
    return new Response([{ admitted: { ref: 'claude:sim' } }, { event }, { done: true }].map(row => JSON.stringify(row)).join('\n'), { headers: { 'content-type': 'application/x-ndjson' } });
  }) as typeof fetch;
  await runMissionOutWorker(root, record.missionId, undefined, { relay: { slotsDir: join(root, 'slots'),
    // the HQ-run process's own keys, which a mission's shell must not receive
    env: { PATH: `${dirname(process.execPath)}:${process.env.PATH}`, HOME: join(root, 'home'), ELANOUS_LLM_MODEL: 'hq:claude', ELANOUS_BRAIN_RELAY_TOKEN: 'relay-only',
      ELANOUS_MISSION_RELAY_HOST: 'fleet-alias', XAI_API_KEY: 'must-not-inherit', OPENAI_API_KEY: 'must-not-inherit',
      TAVILY_API_KEY: 'must-not-inherit', CLAUDE_CODE_OAUTH_TOKEN: 'must-not-inherit' },
    relay: { url: () => 'http://hq.invalid', token: () => 'relay-only', fetch: fetchRelay } } });
  const rows = Object.fromEntries(verbs.map(verb => {
    const graph = standaloneVerbUnit(catalog, verb)!.call.split('@')[0]!;
    const file = [...new Bun.Glob(`graph-runs/${graph}/*.json`).scanSync(state)][0];
    const run = file ? JSON.parse(readFileSync(join(state, file), 'utf8')) as { reason?: string; nodes: unknown[] } : null;
    return [verb, run ? { exit: missionVerbReceiptExit(run), said: `${run.reason ?? ''} ${JSON.stringify(run.nodes)}` } : { exit: 'no receipt', said: answers[verbs.indexOf(verb)] ?? '' }];
  }));
  const shellEnvObserved = existsSync(shellEnv);
  const shellEnvKeys = shellEnvObserved ? readFileSync(shellEnv, 'utf8').split('\0').filter(Boolean).map(entry => entry.split('=', 1)[0]!) : [];
  return { rows, status: store.read(record.missionId)?.status, answers: answers.length, shellEnvObserved, shellEnvKeys };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MISSION-SEVEN-VERBS-PROOF',
  title: 'A relayed mission walks the seven verb units: watch, decide and execute finish; the other four stop for a named reason',
  async run(ctx) {
    const verbs = Object.keys(MISSION_VERBS);
    const got = await missionVerbs(join(ctx.universeRoot, 'mission-verbs'), verbs);
    const bad = verbs.filter(v => got.rows[v]!.exit !== MISSION_VERBS[v]!.exit || !got.rows[v]!.said.includes(MISSION_VERBS[v]!.why ?? '') || got.rows[v]!.said.includes('must-not-inherit'));
    ctx.recorder.event('mission.verbs', { status: got.status, exits: Object.fromEntries(verbs.map(v => [v, got.rows[v]!.exit])) });
    if (got.status !== 'completed' || got.answers !== verbs.length || bad.length) return simWorldFailure(
      JSON.stringify({ status: got.status, answers: got.answers, bad: bad.map(v => [v, got.rows[v]!.exit, got.rows[v]!.said.slice(0, 600)]) }), JSON.stringify(MISSION_VERBS));
    return { ok: true };
  },
}];
