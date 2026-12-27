import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { join } from 'node:path';
import { closeFailure, escalateUnresolved, failures, recordFailure, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { conductorLockPath } from '../../../kit/fleet-conductor/conductor-lock.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'COREFIX-49694', title: 'Re-report and failed closure remain eligible for escalation', async run({ universeRoot }) {
  const errors: string[] = [];
  const check = (part: string, expected: unknown, observed: unknown) => {
    if (JSON.stringify(expected) !== JSON.stringify(observed)) errors.push(`${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
  };
  const minute = 60_000, start = Date.now();
  for (const part of ['C1', 'E1', 'U1']) {
    const root = join(universeRoot, part); mkdirSync(root, { recursive: true });
    try {
      const submit = (line: string, irreversible = false) => {
        const child = spawnElanousSync([`--test=${root}`, 'fail', 'submit', line, '--kind', 'host', '--ref', line, ...(irreversible ? ['--irreversible'] : [])], { stateDir: root, encoding: 'utf8' });
        if (child.status !== 0) throw Error(`fail submit exit ${child.status}: ${child.stderr}`);
        return JSON.parse(String(child.stdout));
      };
      const first = submit('Corefix irreversible');
      const again = submit('Corefix irreversible', true);
      const normal = submit('Corefix reversible');
      const row = (id: string) => failures(root).find(r => r.id === id)!;
      check(`${part} same incident`, first.id, again.id);
      check(`${part} irreversible fact`, true, row(first.id).irreversible);
      await sweepFailures(root, start + minute);
      for (const n of [16, 31, 46]) await sweepFailures(root, start + n * minute);
      check(`${part} CEO stage`, [3, 'CEO'], [row(first.id).escalationStep, row(first.id).escalationTo]);
      check(`${part} reversible stage`, [2, 'OP'], [row(normal.id).escalationStep, row(normal.id).escalationTo]);
      const mail = openMsgStore(join(root, 'msg', 'messages.db'));
      try { check(`${part} CEO mail`, 1, mail.list('CEO', 0, 100, { includeAcked: true }).filter(m => m.body.includes(first.id) && m.body.startsWith('Escalate-3')).length); } finally { mail.close(); }
    } catch (e) { errors.push(`${part} submit: expected CLI and sweep to complete, observed ${String(e)}`); }
    try {
      // A repair whose proof is on its way raises nobody.
      const state = join(root, 'proof'); mkdirSync(state, { recursive: true });
      const id = recordFailure('Synthetic wait', { kind: 'host', evidence: 'synthetic' }, state, start);
      const old = failures(state).find(r => r.id === id)!;
      appendFileSync(join(state, 'failure-inbox.jsonl'), JSON.stringify({ ...old, routed: start, owner: 'RECOVERY', status: 'fixing', verdict: 'STRUCTURAL', pendingProof: 'synthetic proof on its way' }) + '\n');
      escalateUnresolved(state, id, start + 20 * minute);
      check(`${part} proof on its way is not escalated`, undefined, failures(state).find(r => r.id === id)!.escalationStep);
    } catch (e) { errors.push(`${part} proof: ${String(e)}`); }
    try {
      const state = join(root, 'finish'); mkdirSync(state, { recursive: true });
      const id = recordFailure('Synthetic test failure', { kind: 'test', evidence: 'error: synthetic test failure' }, state, start);
      const old = failures(state).find(r => r.id === id)!;
      appendFileSync(join(state, 'failure-inbox.jsonl'), JSON.stringify({ ...old, goalId: 'TEST-CORE-49694', routed: start, owner: 'RECOVERY', status: 'fixing', verdict: 'STRUCTURAL' }) + '\n');
      const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', state);
      mkdirSync(dir, { recursive: true });
      writeFileSync(conductorLockPath(dir), JSON.stringify({ run: 'stale', at: new Date(start - 86400_000).toISOString() }));
      mkdirSync(conductorLockPath(dir) + '.step');
      await closeFailure(id, 'test green synthetic-receipt', state, start + minute);
      const get = () => failures(state).find(r => r.id === id)!;
      check(`${part} finish remained open with proof and error`, [true, true, true], [get().closed === undefined, !!get().pendingProof, !!get().error]);
      for (const n of [16, 31]) await sweepFailures(state, start + n * minute, { brain: async () => 'STRUCTURAL' });
      check(`${part} failed finish escalated`, [2, 'OP'], [get().escalationStep, get().escalationTo]);
      const mail = openMsgStore(join(state, 'msg', 'messages.db'));
      try { check(`${part} failed finish OP mail`, 1, mail.list('OP', 0, 100, { includeAcked: true }).filter(m => m.body.includes(id) && m.body.startsWith('Escalate-2')).length); } finally { mail.close(); }
    } catch (e) { errors.push(`${part} finish: expected failed closure and sweep to complete, observed ${String(e)}`); }
  }
  return errors.length ? { ok: false, diff: errors.join('\u2028') } : { ok: true };
} }];
