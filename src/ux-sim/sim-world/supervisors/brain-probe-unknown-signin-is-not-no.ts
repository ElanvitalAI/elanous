// BRAIN-PROBE-UNKNOWN-SIGNIN-IS-NOT-NO — eln brain probe --capsule treats loggedIn: null as unknown and probes with one short turn
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { catalogRouteModelId } from '../../../kit/resource-facts/llm-catalog.js';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const AGY_MODEL = `agy:${catalogRouteModelId('gemini-acp')}`;
const CLAUDE_MODEL = `claude:${catalogRouteModelId('claude-acp')}`;

function fakeAgyScript(modeFile: string): string {
  return `#!${process.execPath}
import { appendFileSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const args = process.argv.slice(2);
if (args[0] !== 'acp') {
  if (args[0] === 'usage' && readFileSync(${JSON.stringify(modeFile)}, 'utf8').trim() === 'ok') console.log('quota remaining');
  process.exit(0);
}

appendFileSync(${JSON.stringify(modeFile + '.acp')}, 'called\\n');
const mode = readFileSync(${JSON.stringify(modeFile)}, 'utf8').trim();
if (mode === 'crash') { console.error('agy: Silent sign-in failed'); process.exit(1); }

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\\n');
for await (const line of rl) {
  if (!line.trim()) continue;
  const req = JSON.parse(line);
  if (req.method === 'initialize') {
    send({ jsonrpc: '2.0', id: req.id, result: { protocolVersion: 1, agentCapabilities: {} } });
  } else if (req.method === 'session/new') {
    send({ jsonrpc: '2.0', id: req.id, result: { sessionId: 'sim-session-1' } });
  } else if (req.method === 'session/prompt') {
    if (mode === 'fail') {
      send({ jsonrpc: '2.0', id: req.id, error: { code: -32000, message: 'agy: Silent sign-in failed' } });
    } else {
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'sim-session-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'OK' } } } });
      send({ jsonrpc: '2.0', id: req.id, result: { stopReason: 'end_turn' } });
    }
  } else if (req.id !== undefined) {
    send({ jsonrpc: '2.0', id: req.id, result: {} });
  }
}
`;
}

function runProbe(stateDir: string, env: Record<string, string>, noPing = false): { status: number | null; stdout: string; stderr: string; ready?: boolean } {
  const res = spawnElanousSync(['--config-dir', stateDir, 'brain', 'probe', '--capsule', '--json', ...(noPing ? ['--no-ping'] : [])], {
    cwd: REPO_ROOT,
    stateDir,
    env: { ...process.env, ...env, ELANOUS_CAPSULE_PROD_DISPATCH: '', ELANOUS_SIM_UNIVERSE: '', ELANOUS_UX_SIM_RUN_ID: '', ELANOUS_TEST_FAKE_LLM: '' },
    encoding: 'utf8',
    timeout: 20_000,
  });
  const stdout = String(res.stdout ?? '');
  const stderr = String(res.stderr ?? '');
  let ready: boolean | undefined;
  for (const line of stdout.split(/\r?\n/)) {
    try {
      const parsed = JSON.parse(line) as { ready?: unknown };
      if (typeof parsed.ready === 'boolean') ready = parsed.ready;
    } catch { /* ignore non-JSON lines */ }
  }
  return { status: res.status, stdout, stderr, ready };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'BRAIN-PROBE-UNKNOWN-SIGNIN-IS-NOT-NO',
    title: 'eln brain probe --capsule treats loggedIn: null as unknown and probes with one short turn',
    async run(ctx) {
      const root = ctx.universeRoot;
      const home = join(root, 'home');
      const bin = join(root, 'bin');
      const stateDir = join(root, 'state');
      const configDir = join(root, 'config');
      mkdirSync(join(home, '.gemini', 'antigravity-cli'), { recursive: true });
      mkdirSync(bin, { recursive: true });
      mkdirSync(stateDir, { recursive: true });
      mkdirSync(configDir, { recursive: true });

      const agyModeFile = join(root, 'agy-mode.txt');
      writeFileSync(join(bin, 'agy'), fakeAgyScript(agyModeFile), { mode: 0o755 });

      const claudeStatusFile = join(root, 'claude-status.json');
      const claudeAcpCalledFile = join(root, 'claude-acp-called.txt');
      writeFileSync(join(bin, 'claude'), `#!/bin/sh\nif [ "$1" = "auth" ] && [ "$2" = "status" ]; then cat ${JSON.stringify(claudeStatusFile)}; exit 0; fi\nexit 1\n`, { mode: 0o755 });
      writeFileSync(join(bin, 'claude-agent-acp'), `#!/bin/sh\necho called >> ${JSON.stringify(claudeAcpCalledFile)}\nexit 1\n`, { mode: 0o755 });

      const baseEnv = {
        HOME: home,
        PATH: `${bin}:/usr/bin:/bin`,
        ELANOUS_LLM_MODE: 'real',
      };

      // Unknown detection with no turn must still use the vendor's zero-cost login check.
      writeFileSync(join(home, '.gemini', 'antigravity-cli', 'antigravity-oauth-token'), 'fixture');
      writeFileSync(agyModeFile, 'ok');
      const noPingOk = runProbe(stateDir, { ...baseEnv, ELANOUS_LLM_MODEL: AGY_MODEL }, true);
      ctx.recorder.event('probe-no-ping-signed-in', { status: noPingOk.status, ready: noPingOk.ready });
      if (noPingOk.status !== 0 || noPingOk.ready !== true) {
        return simWorldFailure('unknown login with successful vendor check must be ready without a turn', `got status=${noPingOk.status} ready=${noPingOk.ready} out=${noPingOk.stdout} err=${noPingOk.stderr}`);
      }
      writeFileSync(agyModeFile, 'fail');
      const noPingFail = runProbe(stateDir, { ...baseEnv, ELANOUS_LLM_MODEL: AGY_MODEL }, true);
      ctx.recorder.event('probe-no-ping-signed-out', { status: noPingFail.status, ready: noPingFail.ready });
      if (noPingFail.status !== 0 || noPingFail.ready !== false) {
        return simWorldFailure('failed vendor check must not be ready', `got status=${noPingFail.status} ready=${noPingFail.ready} out=${noPingFail.stdout} err=${noPingFail.stderr}`);
      }

      if (existsSync(`${agyModeFile}.acp`)) {
        return simWorldFailure('no-ping must not start ACP', 'agy acp was invoked');
      }

      // 1. Unknown login (loggedIn: null) + short turn answers -> ready: true + fresh ok fact
      const stateOk = join(root, 'state-ok');
      mkdirSync(stateOk, { recursive: true });
      const ledgerOk = join(stateOk, 'resource-ledger', 'events.jsonl');
      writeFileSync(agyModeFile, 'ok');
      const okRes = runProbe(stateOk, { ...baseEnv, ELANOUS_LLM_MODEL: AGY_MODEL });
      ctx.recorder.event('probe-unknown-ok', { status: okRes.status, ready: okRes.ready });
      if (okRes.status !== 0 || okRes.ready !== true) {
        return simWorldFailure('unknown login with answering turn must be ready:true', `got status=${okRes.status} ready=${okRes.ready} out=${okRes.stdout} err=${okRes.stderr}`);
      }
      const okFacts = existsSync(ledgerOk) ? readFileSync(ledgerOk, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : [];
      if (!okFacts.some(f => f.event === 'brain-observed' && f.provider === 'agy' && f.fact === 'ok')) {
        return simWorldFailure('answering turn must record fresh ok fact', `ledger=${JSON.stringify(okFacts)}`);
      }

      // 2. Unknown login (loggedIn: null) + short turn fails -> ready: false + fresh fail fact
      const stateFail = join(root, 'state-fail');
      mkdirSync(stateFail, { recursive: true });
      const ledgerFail = join(stateFail, 'resource-ledger', 'events.jsonl');
      writeFileSync(agyModeFile, 'fail');
      const failRes = runProbe(stateFail, { ...baseEnv, ELANOUS_LLM_MODEL: AGY_MODEL });
      ctx.recorder.event('probe-unknown-fail', { status: failRes.status, ready: failRes.ready });
      if (failRes.status !== 0 || failRes.ready !== false) {
        return simWorldFailure('unknown login with failing turn must be ready:false', `got status=${failRes.status} ready=${failRes.ready} out=${failRes.stdout} err=${failRes.stderr}`);
      }
      const failFacts = existsSync(ledgerFail) ? readFileSync(ledgerFail, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : [];
      if (!failFacts.some(f => f.event === 'brain-observed' && f.provider === 'agy' && f.fact === 'fail')) {
        return simWorldFailure('failing turn must record fresh fail fact', `ledger=${JSON.stringify(failFacts)}`);
      }

      // 3. Known login true -> ready: true without running a test turn
      writeFileSync(claudeStatusFile, JSON.stringify({ loggedIn: true, authMethod: 'claude.ai' }));
      const trueRes = runProbe(stateDir, { ...baseEnv, ELANOUS_LLM_MODEL: CLAUDE_MODEL });
      ctx.recorder.event('probe-known-true', { status: trueRes.status, ready: trueRes.ready });
      if (trueRes.status !== 0 || trueRes.ready !== true) {
        return simWorldFailure('loggedIn:true must remain ready:true', `got status=${trueRes.status} ready=${trueRes.ready} out=${trueRes.stdout} err=${trueRes.stderr}`);
      }

      // 4. Known login false -> ready: false without running a test turn
      writeFileSync(claudeStatusFile, JSON.stringify({ loggedIn: false, authMethod: 'claude.ai' }));
      const falseRes = runProbe(stateDir, { ...baseEnv, ELANOUS_LLM_MODEL: CLAUDE_MODEL });
      ctx.recorder.event('probe-known-false', { status: falseRes.status, ready: falseRes.ready });
      if (falseRes.status !== 0 || falseRes.ready !== false) {
        return simWorldFailure('loggedIn:false must remain ready:false', `got status=${falseRes.status} ready=${falseRes.ready} out=${falseRes.stdout} err=${falseRes.stderr}`);
      }
      if (existsSync(claudeAcpCalledFile)) {
        return simWorldFailure('known loggedIn true/false must not send a test turn', 'claude-agent-acp was invoked');
      }

      ctx.recorder.event('simkit.metric', { tasks: 6, completed: 6, hints: 0, calls: 2 });
      return { ok: true };
    },
  },
];
