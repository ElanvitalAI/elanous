import { Command } from 'commander';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { casePath } from '../../../kit/case-ledger/index.js';
import type { IncidentNotice } from '../../../kit/incident/index.js';
import { registerCaseResolveCommand } from '../../../cli/case-resolve-cli.js';
import { loadIncidentPolicy, raise, readIncidents, resolve, tick } from '../../../kit/incident/index.js';
import type { SimWorldScenario } from '../types.js';

const ownerProof: SimWorldScenario = {
  id: 'GOAL-CASE-OWNER-CHANGE-VERB-PROOF',
  title: 'Case owner handoff persists and controls the ladder',
  async run(ctx) {
    const stateRoot = join(ctx.universeRoot, 'case-owner-proof');
    const policy = loadIncidentPolicy().policy;
    if (!policy) return { ok: false, diff: 'policy unavailable' };
    const io = { stateRoot, policy };
    const now = new Date('2026-12-22T00:00:00.000Z');
    raise(io, { key: 'proof:open', owner: 'OP', coordinator: 'OP', severity: 'P1', detail: 'repair', by: 'sensor' }, now);
    const failed: IncidentNotice[] = [];
    raise({ ...io, notify: n => { failed.push(n); return false; } }, { key: 'proof:retry', owner: 'OP', coordinator: 'OP', severity: 'P1', detail: 'repair', by: 'sensor', actionRequired: true }, now);
    if (failed.length !== 1 || failed[0]?.to !== 'OP' || readIncidents(io).find(i => i.key === 'proof:retry')?.meta.pendingNotices?.length !== 1) return { ok: false, diff: 'failed delivery was not retained' };
    raise(io, { key: 'proof:closed', owner: 'OP', coordinator: 'OP', severity: 'P1', detail: 'repair', by: 'sensor' }, now);
    resolve(io, 'proof:closed', { by: 'OP', why: 'fixed' }, now);
    async function command(id: string, owner: string, deadline = '2026-12-22T01:00:00Z', root = stateRoot) {
      const program = new Command();
      registerCaseResolveCommand(program, { stateRoot: root, now: () => now, by: 'OP' });
      process.exitCode = 0;
      await program.parseAsync(['case', 'change-owner', id, '--owner', owner, '--deadline', deadline, '--cause', 'repair handoff'], { from: 'user' });
      const result = process.exitCode;
      process.exitCode = 0;
      return result;
    }
    const ledgerPath = casePath(stateRoot, policy.domain);
    const beforeInvalid = readFileSync(ledgerPath, 'utf8');
    for (const invalid of ['2027-02-31T00:00:00Z', '2027-01-01T24:00:00Z', '2027-01-01T12:00:00+24:00', '2026-12-22T00:00:00Z', '2026-12-21T23:59:59Z']) {
      if (await command('proof:open', 'TC', invalid) !== 1 || readFileSync(ledgerPath, 'utf8') !== beforeInvalid) return { ok: false, diff: `invalid deadline ${invalid} accepted or changed ledger` };
    }
    if (await command('proof:missing', 'TC') !== 1 || readFileSync(ledgerPath, 'utf8') !== beforeInvalid) return { ok: false, diff: 'unknown case accepted or changed ledger' };
    const unreadableRoot = join(ctx.universeRoot, 'not-a-directory');
    writeFileSync(unreadableRoot, 'unavailable');
    if (await command('proof:open', 'TC', '2026-12-22T01:00:00Z', unreadableRoot) !== 1 || readFileSync(ledgerPath, 'utf8') !== beforeInvalid) return { ok: false, diff: 'unreadable ledger accepted or changed ledger' };
    if (await command('proof:retry', 'TC') !== 0) return { ok: false, diff: 'retry handoff rejected' };
    const addedRows = readFileSync(ledgerPath, 'utf8').slice(beforeInvalid.length).trim().split('\n');
    if (addedRows.length !== 1) return { ok: false, diff: 'handoff was not one ledger row' };
    const row = JSON.parse(addedRows[0]!);
    if (row.owner !== 'TC' || row.meta?.pendingNotices?.[0]?.to !== 'TC') return { ok: false, diff: 'handoff row omitted pending delivery' };
    const handoff = readIncidents(io).find(i => i.key === 'proof:retry');
    if (handoff?.meta.pendingNotices?.length !== 1 || handoff.meta.pendingNotices[0]?.to !== 'TC' || handoff.meta.pendingNotices[0]?.deadlineAt !== '2026-12-22T01:00:00.000Z') return { ok: false, diff: `handoff lost pending delivery: ${JSON.stringify(handoff)}` };
    const sent: IncidentNotice[] = [];
    tick({ ...io, notify: n => { sent.push(n); } }, now);
    if (sent.length !== 1 || sent[0]?.to !== 'TC' || readIncidents(io).find(i => i.key === 'proof:retry')?.meta.pendingNotices?.length !== 0) return { ok: false, diff: `retry not delivered to new owner: ${JSON.stringify(sent)}` };
    if (await command('proof:open', 'TC') !== 0) return { ok: false, diff: 'open handoff rejected' };
    const secondReader = readIncidents({ stateRoot, policy }).find(i => i.key === 'proof:open');
    if (secondReader?.owner !== 'TC' || secondReader.meta.holder !== 'TC' || secondReader.meta.deadlineAt !== '2026-12-22T01:00:00.000Z' || !secondReader.history.some(h => h.why === 'owner OP → TC: repair handoff')) return { ok: false, diff: `wrong persisted handoff: ${JSON.stringify(secondReader)}` };
    if (await command('proof:closed', 'TC') !== 1 || await command('proof:open', 'UNKNOWN-SEAT') !== 1) return { ok: false, diff: 'closed case or unknown seat accepted' };
    const unchanged = readIncidents({ stateRoot, policy }).find(i => i.key === 'proof:open');
    if (unchanged?.owner !== 'TC' || unchanged.meta.deadlineAt !== '2026-12-22T01:00:00.000Z') return { ok: false, diff: 'rejected command changed case' };
    const result = tick(io, new Date('2026-12-22T01:00:01Z'));
    if (!result.climbed.some(s => s.startsWith('proof:open→'))) return { ok: false, diff: `handoff did not climb: ${JSON.stringify(result)}` };
    const after = readIncidents(io).find(i => i.key === 'proof:open');
    if (after?.owner !== 'TC' || !after.history.some(h => h.why.includes('TC did not resolve'))) return { ok: false, diff: `climb used wrong owner: ${JSON.stringify(after)}` };
    // Run the shipped CLI in a child with its own home, config and ledger, not the sim's process globals.
    const childRoot = join(ctx.universeRoot, 'case-owner-cli');
    const configRoot = childRoot;
    mkdirSync(configRoot, { recursive: true });
    writeFileSync(join(configRoot, 'config.json'), '{}');
    const childIo = { stateRoot: childRoot, policy };
    if (raise(childIo, { key: 'proof:binary', owner: 'OP', coordinator: 'OP', severity: 'P1', detail: 'repair', by: 'sensor' }, new Date()).outcome !== 'opened') return { ok: false, diff: 'binary fixture failed to open' };
    const entry = fileURLToPath(new URL('../../../../bin/elanous.mjs', import.meta.url));
    const { ELANOUS_CONFIG_DIR: _inheritedConfig, ...parentEnv } = process.env;
    const env = { ...parentEnv, HOME: childRoot, XDG_CONFIG_HOME: configRoot, ELANOUS_STATE_DIR: childRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_SUPPRESS_XDG_WARNING: '1' };
    const binary = (owner: string) => spawnElanousSync(['--config-dir', configRoot, 'case', 'change-owner', 'proof:binary', '--owner', owner, '--deadline', '2099-01-01T00:00:00Z', '--cause', 'handoff'], { bin: entry, stateDir: childRoot, env, encoding: 'utf8', timeout: 30000 });
    const known = binary('TC');
    if (known.status !== 0 || readIncidents(childIo).find(i => i.key === 'proof:binary')?.owner !== 'TC') return { ok: false, diff: `binary known seat failed: ${known.status} ${known.stderr}` };
    const beforeUnknown = readFileSync(casePath(childRoot, policy.domain), 'utf8');
    const unknown = binary('UNKNOWN-SEAT');
    if (unknown.status !== 1 || !unknown.stderr?.toString().includes('unknown seat') || readFileSync(casePath(childRoot, policy.domain), 'utf8') !== beforeUnknown) return { ok: false, diff: `binary unknown seat not refused: ${unknown.status} ${unknown.stderr}` };
    ctx.recorder.event('case.owner.handoff', { owner: 'TC', rejected: 7, climbed: true, binary: true });
    return { ok: true };
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [ownerProof];
