import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { parse } from 'yaml';
import { elanousCliArgv } from '../instance/cli-bin.js';
import type { OperationalExecutor } from './ta-execute-handler.js';

const run = promisify(execFile);

// Validate both directions before dispatch. Never accept command words, flags,
// a state root or a substitute undo command from the request.
function triggerArgs(template: unknown, op: 'revive' | 'retire', id: string): string[] {
  if (!Array.isArray(template) || template.length !== 6 ||
      template[0] !== 'loop' || template[1] !== 'trigger' || template[2] !== op ||
      template[3] !== '{graphId}' || template[4] !== '--yes' || template[5] !== '--json') {
    throw new Error('Invalid trigger command in execution policy');
  }
  return template.map(token => token === '{graphId}' ? id : token);
}

function triggerTransition(op: 'revive' | 'retire'): OperationalExecutor {
  return async ({ action, params, stateRoot, beforeEffect }) => {
  const id = params.graphId;
  if (!stateRoot || typeof id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/u.test(id)) {
    throw new Error('Trigger transition requires a runner state root and a valid params.graphId');
  }
  const policy = parse(readFileSync(new URL('../../graphs/policies/verb-execute.yaml', import.meta.url), 'utf8'));
  // Both directions use the reviewed revival policy; retire is its explicit inverse.
  const entry = policy?.actions?.['trigger.revive'];
  if (!Number.isSafeInteger(entry?.timeoutMs)) throw new Error('Missing or invalid execution policy');
  const timeout = Math.max(1_000, Math.min(120_000, entry.timeoutMs));
  const root = resolve(stateRoot);
  const args = (template: unknown, op: 'revive' | 'retire') =>
    ['--config-dir', root, ...triggerArgs(template, op, id), '--state-root', root];
  const inverse = op === 'revive' ? 'retire' : 'revive';
  const argv = args(op === 'revive' ? entry.argv : entry.undo, op);
  const undo = { argv: ['eln', ...args(op === 'revive' ? entry.undo : entry.argv, inverse)] };
  const [bin, ...prefix] = elanousCliArgv();
  if (!beforeEffect) throw new Error('Trigger revival requires a durable effect barrier');
  const recovery = { result: { executed: 'unknown', graphId: id }, undo,
    evidence: { action, argv, inspect: ['eln', '--config-dir', root, 'loop', 'trigger', 'list', '--state-root', root, '--json'],
      reason: `Inspect the target before retrying. ${inverse} only if this invocation changed it.` } };
  beforeEffect(recovery);
  try {
    const { stdout } = await run(bin!, [...prefix, ...argv], { timeout });
    const receipt = JSON.parse(stdout);
    if (op === 'revive' && receipt.graphId === id && receipt.changed === false) {
      // A verified refusal is a declared unit exit with contract outputs.
      return { ok: true, outcome: 'failed', result: { executed: false, graphId: id, stage: receipt.stage },
        evidence: { reason: 'Trigger was not retired' }, error: 'Trigger was not retired' };
    }
    const valid = op === 'revive'
      ? receipt.was === 'retired' && receipt.stage === 'live' && receipt.changed === true
      : receipt.was === 'live' && receipt.stage === 'retired';
    if (receipt.graphId !== id || !valid) throw new Error('Unexpected trigger transition receipt');
    return { ok: true, result: { executed: true, ...receipt }, evidence: { argv, stage: receipt.stage }, undo };
  } catch {
    // A timeout or lost receipt can follow a committed write. Avoid blind retries.
    return { ok: true, outcome: 'needs-human', ...recovery };
  }
  };
}

export const liveExecutors: Readonly<Record<string, OperationalExecutor>> = { 'trigger.revive': triggerTransition('revive'), 'trigger.retire': triggerTransition('retire') };
