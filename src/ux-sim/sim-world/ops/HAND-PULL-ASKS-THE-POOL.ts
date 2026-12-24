import { catalogModelId } from '../../../kit/resource-facts/llm-catalog.js';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { parse, stringify } from 'yaml';
import { Database } from 'bun:sqlite';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { liveWorkNextContext } from '../../../kit/work-pull/board-walk-live.js';
import { addItem, setItem } from '../../../release-loop/checklist.js';
import { runWorkNextCli } from '../../../steward/space/work-next-cli.js';
import { pullLedgerPath } from '../../../steward/space/sources.js';
import { runIncidentCli } from '../../../cli/incident-cli.js';
import { defaultIncidentModePolicyPath } from '../../../ops/incident-mode.js';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import { clearSessionProvider, getSessionProvider, parseSessionProvider, sessionProviderChildEnv, setSessionProvider } from '../../../tui-client/session-provider.js';
import { runLocalProviderCommand } from '../../../tui-client/local-provider-command.js';
import { runShell } from '../../../shell-primitive/runtime.js';
import { llmActivePool, resolveHandModelAlias } from '../../../kit/resource-facts/llm-pack.js';
import type { SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const SEAT = 'HAND-71';
const BLOCKED_MODEL = catalogModelId('tier.best');
const [TERRA, LUNA, GLM] = ['terra', 'luna', 'glm'].map(name => catalogModelId(name)) as [string, string, string];
const ALLOWED_MODEL = 'sim-model-with-room';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HAND-PULL-ASKS-THE-POOL',
  title: 'A hand asks the active pool before taking a new cell',
  async run(ctx) {
    const version = `9.${ctx.seed ?? 0}.${ctx.engine === 'graph' ? 92 : 91}`;
    const scratch = isInsideOpsRoot(ctx.universeRoot) ? (isInsideOpsRoot(tmpdir()) ? join(sep, 'tmp') : tmpdir()) : ctx.universeRoot;
    if (isInsideOpsRoot(scratch)) throw new Error('hand-pull scene needs a temporary directory outside the operational root');
    mkdirSync(scratch, { recursive: true });
    const sceneRoot = mkdtempSync(join(scratch, 'hand-pool-'));
    const prevConfig = getElanousConfigDirOverride();
    const prevSource = getElanousConfigDirOverrideSource();
    const keys = ['ELANOUS_STATE_DIR', 'ELANOUS_STATE_DIR_SOURCE', 'LLM_POLICY_PACK_DIR', 'CODEX_HOME', 'CODEX_THREAD_ID', 'ELANOUS_MODEL', 'ELANOUS_TRACK', 'ELANOUS_LLM_PROVIDER', 'ELANOUS_LLM_MODEL', 'ELANOUS_REMOTE_HOST', 'ELANOUS_HAND_MODEL'] as const;
    const old = Object.fromEntries(keys.map(k => [k, process.env[k]]));
    const oldEntry = process.argv[1] ?? '';
    process.argv[1] = join(import.meta.dir, 'HAND-PULL-ASKS-THE-POOL.sim.test.ts');
    const failures: string[] = [];
    async function pull(name: string, model: string | null, others: 'allow' | 'no-new-cell', held = false, zero = false, emergency = false, ownPr = false, tui = false) {
      const root = join(sceneRoot, name);
      const pack = join(root, 'pack');
      const home = join(root, 'codex');
      mkdirSync(home, { recursive: true });
      cpSync(join(REPO, 'graphs/policies/llm'), pack, { recursive: true });
      const handsPath = join(pack, 'hands.yaml');
      const hands = parse(readFileSync(handsPath, 'utf8'));
      hands.models['sim-room'] = { provider: 'sim', model: ALLOWED_MODEL };
      hands.models['sim-other'] = { provider: 'sim', model: 'sim-other-model' };
      hands.active_pool = { paced: true, ttl_minutes: 20, size: 1, models: { 'sim-room': zero ? 0 : 1, 'sim-other': 1 }, spread: 'any', others };
      if (tui) hands.active_pool = { paced: true, ttl_minutes: 20, size: 1, acp: ['claude-acp', 'gemini-acp'], models: { glm: 1, 'glm-flash': 1, 'claude-acp': 1, 'gemini-acp': 1, grok: 1 }, spread: 'any', others };
      writeFileSync(handsPath, stringify(hands));
      const sessionDir = join(home, 'sessions', '2026', '12', '24');
      mkdirSync(sessionDir, { recursive: true });
      if (model) {
        const rollout = join(sessionDir, 'rollout-sim-thread.jsonl');
        writeFileSync(rollout, `${JSON.stringify({ type: 'turn_context', payload: { model } })}\n`);
        const db = new Database(join(home, 'state_5.sqlite'), { create: true });
        try { db.run('CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT NOT NULL)'); db.run('INSERT INTO threads VALUES (?, ?)', ['sim-thread', rollout]); } finally { db.close(); }
      }
      process.env.ELANOUS_STATE_DIR = root;
      process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
      process.env.LLM_POLICY_PACK_DIR = pack;
      process.env.CODEX_HOME = home;
      process.env.CODEX_THREAD_ID = 'sim-thread';
      process.env.ELANOUS_TRACK = SEAT;
      delete process.env.ELANOUS_MODEL;
      delete process.env.ELANOUS_LLM_PROVIDER;
      delete process.env.ELANOUS_LLM_MODEL;
      delete process.env.ELANOUS_REMOTE_HOST;
      delete process.env.ELANOUS_HAND_MODEL;
      setElanousConfigDir(root, 'programmatic');
      if (tui) {
        delete process.env.CODEX_THREAD_ID;
        const choice = getSessionProvider('hand-pull-tui');
        Object.assign(process.env, sessionProviderChildEnv(choice).env);
        const shell = await runShell({ command: [process.execPath, '-e', 'process.stdout.write(JSON.stringify([process.env.ELANOUS_LLM_PROVIDER, process.env.ELANOUS_LLM_MODEL]))'], cwd: root, envPolicy: 'allowlist', approval: 'none', sandbox: 'off' });
        if (shell.exitCode !== 0) throw new Error(`TUI tool environment: ${shell.stderr}`);
        const observed = JSON.parse(shell.stdout) as [string | null, string | null];
        process.env.ELANOUS_LLM_PROVIDER = observed[0] ?? '';
        process.env.ELANOUS_LLM_MODEL = observed[1] ?? '';
        const pool = llmActivePool(pack);
        if (!pool) throw new Error('active pool was not readable');
        const alias = observed[0] && observed[1] ? resolveHandModelAlias({ model: `${observed[0]}/${observed[1]}` }, pool) : null;
        if (name === 'tui-blocked' && (alias !== 'terra' || Object.hasOwn(pool.models, alias))) failures.push(`TUI model unexpectedly in live-shaped pool: ${alias}`);
        if (name === 'tui-luna' && (alias !== 'luna' || Object.hasOwn(pool.models, alias))) failures.push(`second TUI model unexpectedly in live-shaped pool: ${alias}`);
        if (name === 'tui-switched' && alias !== 'glm') failures.push(`switched TUI model resolved as ${alias}`);
      }
      const id = `SIM-${name.toUpperCase()}-${ctx.seed ?? 0}-${ctx.engine ?? 'test'}`;
      addItem(version, { id, title: 'A ready cell', priority: 'P0', doneCriterion: 'The work is complete' });
      setItem(version, id, { status: 'yellow', ...(held ? { owner: SEAT } : {}) }, 'sim');
      if (emergency) {
        const incident = runIncidentCli(['open', '--id', 'sim-incident', '--commander', 'OP', '--summary', 'sim emergency', '--cell', id],
          { stateRoot: root, policyPath: defaultIncidentModePolicyPath(REPO), defaultSeat: 'OP', seats: [], postMail: () => {}, notify: () => {}, now: () => new Date() });
        if (incident.exitCode !== 0) throw new Error(`incident fixture: ${incident.output}`);
      }
      const now = Date.now();
      const prs = ownPr ? [{ number: 701, title: `fix ${id}`, headRefName: 'fix/sim', headRefOid: 'a'.repeat(40), body: `칸: ${id}\n작성: ${SEAT}\n`, isDraft: true, updatedAt: new Date(now).toISOString() }] : [];
      const walk = liveWorkNextContext(now, { readOpenPrs: () => prs, receipts: () => [], verdicts: () => [], lanes: () => undefined,
        active: () => new Map([[SEAT, now]]), mergeLog: () => ({ log: '', shallow: false }) });
      const lines: string[] = [];
      const code = await runWorkNextCli({ seat: SEAT, version, ctx: walk, json: true, write: line => lines.push(line) });
      const path = pullLedgerPath(root);
      const rows = existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
      return { code, answer: lines.join('\n'), rows };
    }
    try {
      const blocked = await pull('blocked', BLOCKED_MODEL, 'no-new-cell');
      if (blocked.code !== 3 || !blocked.answer.includes(BLOCKED_MODEL) || !blocked.answer.includes('active_pool') ||
          !blocked.rows.some(row => JSON.stringify(row).includes(BLOCKED_MODEL) && JSON.stringify(row).includes('active_pool'))) failures.push(`blocked: ${JSON.stringify(blocked)}`);
      const held = await pull('held', BLOCKED_MODEL, 'no-new-cell', true);
      if (held.code !== 4 || !held.answer.includes('SIM-HELD')) failures.push(`held: ${JSON.stringify(held)}`);
      const repair = await pull('repair', BLOCKED_MODEL, 'no-new-cell', false, false, false, true);
      if (repair.code !== 4 || !repair.answer.includes('SIM-REPAIR')) failures.push(`repair: ${JSON.stringify(repair)}`);
      const allowed = await pull('allowed', ALLOWED_MODEL, 'no-new-cell');
      if (allowed.code !== 0 || !allowed.answer.includes('SIM-ALLOWED')) failures.push(`allowed: ${JSON.stringify(allowed)}`);
      const unknown = await pull('unknown', null, 'no-new-cell');
      if (unknown.code !== 0 || unknown.rows.filter(row => /model.?unknown/i.test(JSON.stringify(row))).length !== 1) failures.push(`unknown: ${JSON.stringify(unknown)}`);
      const zero = await pull('zero', ALLOWED_MODEL, 'allow', false, true);
      if (zero.code !== 3 || !zero.answer.includes(ALLOWED_MODEL) || !zero.answer.includes('active_pool')) failures.push(`zero: ${JSON.stringify(zero)}`);
      const emergency = await pull('emergency', BLOCKED_MODEL, 'no-new-cell', false, false, true);
      if (emergency.code !== 0 || !emergency.answer.includes('SIM-EMERGENCY')) failures.push(`emergency: ${JSON.stringify(emergency)}`);
      for (const [name, model] of [['allow-other', BLOCKED_MODEL], ['allow-named', ALLOWED_MODEL]] as const) {
        const result = await pull(name, model, 'allow');
        if (result.code !== 0) failures.push(`${name}: ${JSON.stringify(result)}`);
      }
      setSessionProvider('hand-pull-tui', parseSessionProvider('openai-codex', TERRA));
      const tuiBlocked = await pull('tui-blocked', null, 'no-new-cell', false, false, false, false, true);
      if (tuiBlocked.code !== 3 || !tuiBlocked.answer.includes(TERRA) || !tuiBlocked.answer.includes('active_pool') || !tuiBlocked.rows.some(row => JSON.stringify(row).includes(TERRA) && JSON.stringify(row).includes('active_pool'))) failures.push(`tui-blocked: ${JSON.stringify(tuiBlocked)}`);
      await runLocalProviderCommand(`use glm ${GLM}`, new AbortController().signal, () => {}, 'hand-pull-tui');
      const tuiSwitched = await pull('tui-switched', null, 'no-new-cell', false, false, false, false, true);
      if (tuiSwitched.code !== 0 || !tuiSwitched.answer.includes('SIM-TUI-SWITCHED') || tuiSwitched.rows.some(row => /model.?unknown/i.test(JSON.stringify(row)))) failures.push(`tui-switched: ${JSON.stringify(tuiSwitched)}`);
      await runLocalProviderCommand(`use openai-codex ${LUNA}`, new AbortController().signal, () => {}, 'hand-pull-tui');
      const tuiLuna = await pull('tui-luna', null, 'no-new-cell', false, false, false, false, true);
      if (tuiLuna.code !== 3 || !tuiLuna.answer.includes(LUNA) || !tuiLuna.answer.includes('active_pool')) failures.push(`tui-luna: ${JSON.stringify(tuiLuna)}`);
      ctx.recorder.event('hand.pool', { failures });
      return failures.length ? { ok: false, reason: 'The hand pull did not follow active_pool', diff: failures.join('\n') } : { ok: true };
    } finally {
      if (prevConfig) setElanousConfigDir(prevConfig, prevSource ?? 'programmatic'); else resetElanousConfigDir();
      clearSessionProvider('hand-pull-tui');
      process.argv[1] = oldEntry;
      for (const k of keys) { const v = old[k]; if (v === undefined) delete process.env[k]; else process.env[k] = v; }
      rmSync(sceneRoot, { recursive: true, force: true });
    }
  },
}];
