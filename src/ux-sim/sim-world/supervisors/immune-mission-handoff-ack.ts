import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { listChecklist } from '../../../release-loop/checklist.js';
import { evidenceAdd } from '../../../release-loop/feature-store.js';
import { collectPrFacts } from '../../../judge-butler/collector.js';
import { sweepMainCellLinks } from '../../../land-graph/main-cell-link.js';
import { releaseLine } from '../../../release-loop/release-line.js';
import { join } from 'node:path';
import { parse } from 'yaml';
import { failures, submitFailure, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { opsNumber, policiesDir } from '../../../kit/ops-values/reader.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { loadFleetConductorPolicy, nodePlace, nodeHarvest, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { missionDoorFor } from '../../../kit/fleet-conductor/mission-door.js';
import type { SimWorldScenario } from '../types.js';

// Each event starts at the shipped failure intake and observes its durable records.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'IMMUNE-MISSION-HANDOFF-ACK',
  title: 'Repair handoff and failure intake',
  async run({ universeRoot }) {
    const start = Date.parse('2026-12-21T00:00:00Z');
    const policy = parse(readFileSync(join(policiesDir(), 'immune.yaml'), 'utf8')).repair_handoff;
    const deadline = start + policy.ack_after_min * 60_000;
    const handoff = async (part: string, acknowledge: boolean) => {
      const root = join(universeRoot, part);
      const row = await submitFailure('Synthetic repair recipient', { kind: 'host', ref: 'host-' + part }, root, start);
      await sweepFailures(root, start);
      const store = openMsgStore(join(root, 'msg/messages.db'));
      try {
        const original = store.findByProvenanceKey('failure:' + row.id + ':HEAL');
        if (acknowledge && original) store.ackMessage('HEAL', original.id);
        // A fresh occurrence changes the sweep fingerprint, forcing the shipped
        // patrol to run before the deadline instead of being skipped as unchanged.
        await submitFailure('Synthetic repair recipient', { kind: 'host', ref: 'host-' + part }, root, deadline - 2);
        await sweepFailures(root, deadline - 1);
        const key = 'failure:' + row.id + ':HEAL:unacknowledged';
        const before = store.findByProvenanceKey(key);
        await sweepFailures(root, deadline);
        const at = store.findByProvenanceKey(key);
        await sweepFailures(root, deadline + 60_000);
        const after = store.findByProvenanceKey(key);
        const count = store.db.query("SELECT COUNT(*) AS n FROM msg_messages WHERE body LIKE 'Repair handoff %'").get() as { n: number };
        return { originalTo: original?.to ?? null, needsAck: original?.needsAck ?? null,
          ack: original ? store.explicitAck('HEAL', original.id) : null,
          before: before?.id ?? null, owner: at?.to ?? null,
          linked: !!(original && at?.refs?.includes('handoff:' + original.id)),
          stable: !!(at && after?.id === at.id), count: count.n };
      } finally { store.close(); }
    };
    const duplicate = async (part: string) => {
      const root = join(universeRoot, part);
      const report = { kind: 'host' as const, ref: 'sim-duplicate', signature: 'same-failure' };
      const first = await submitFailure('First failure text', report, root, start);
      const second = await submitFailure('Different failure text', report, root, start + 1);
      const rows = failures(root);
      return { sameId: first.id === second.id, rows: rows.length, count: rows[0]?.count ?? null };
    };
    const intake = async (part: string) => {
      const root = join(universeRoot, part);
      const row = await submitFailure('EHOSTUNREACH synthetic failure intake', { ref: 'sim-intake' }, root, start);
      const accepted = failures(root);
      await sweepFailures(root, start);
      const rows = failures(root);
      const classified = rows.find(r => r.id === row.id);
      const store = openMsgStore(join(root, 'msg/messages.db'));
      try {
        const message = store.findByProvenanceKey('failure:' + row.id + ':HEAL');
        return { accepted: accepted.length, occurrences: accepted[0]?.count ?? null, intakeId: !!row.id && accepted[0]?.id === row.id,
          rows: rows.length, id: !!row.id, kind: classified?.kind ?? null,
          owner: classified?.owner ?? null, status: classified?.status ?? null,
          recipient: message?.to ?? null, needsAck: message?.needsAck ?? null };
      } finally { store.close(); }
    };
    // Exercise the actual board writer as well as the incident deduplication.
    const boardCase = async (part: string) => {
      const root = join(universeRoot, part);
      const env = { dir: process.env.ELANOUS_STATE_DIR, source: process.env.ELANOUS_STATE_DIR_SOURCE };
      const before = getElanousConfigDirOverride(), origin = getElanousConfigDirOverrideSource();
      process.env.ELANOUS_STATE_DIR = root; process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
      setElanousConfigDir(root);
      try {
        const version = releaseLine().working;
        mkdirSync(join(root, 'release', version), { recursive: true });
        writeFileSync(join(root, 'release', version, 'checklist.json'), JSON.stringify({ version, items: [], history: [] }));
        const input = { kind: 'loop' as const, ref: 'worker:sim', signature: 'same-signature', by: 'RUN-DOCTOR', evidence: 'worker exited 7' };
        const first = await submitFailure('Synthetic worker failed', input, root, start);
        const sweep = (minute: number) => sweepFailures(root, start + minute * 60_000, { brain: async () => 'P0 medium STRUCTURAL' });
        await sweep(1);
        const second = await submitFailure('Synthetic worker failed again', { ...input, by: 'OTHER' }, root, start + 60_001);
        await sweep(2);
        const id = 'FU-RECOVERY-' + first.id;
        const rows = failures(root), item = listChecklist(version).items.find(i => i.id === id);
        return { sameId: first.id === second.id, failures: rows.length, count: rows[0]?.count ?? null,
          cells: listChecklist(version).items.filter(i => i.id.startsWith('FU-RECOVERY-')).length,
          cellLinked: rows[0]?.cell === id, cellStatus: item?.status ?? null,
          failureStatus: rows[0]?.status ?? null, proof: rows[0]?.proof ?? null };
      } finally {
        if (before) setElanousConfigDir(before, origin); else resetElanousConfigDir();
        for (const [key, value] of [['ELANOUS_STATE_DIR', env.dir], ['ELANOUS_STATE_DIR_SOURCE', env.source]] as const)
          if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
    };
    const landing = async (part: string) => {
      const root = join(universeRoot, part);
      const env = { dir: process.env.ELANOUS_STATE_DIR, source: process.env.ELANOUS_STATE_DIR_SOURCE };
      const before = getElanousConfigDirOverride(), origin = getElanousConfigDirOverrideSource();
      process.env.ELANOUS_STATE_DIR = root; process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
      setElanousConfigDir(root);
      try {
        const version = releaseLine().working;
        mkdirSync(join(root, 'release', version), { recursive: true });
        writeFileSync(join(root, 'release', version, 'checklist.json'), JSON.stringify({ version, items: [], history: [] }));
        const submitted = await submitFailure('Synthetic worker failed', { kind: 'loop', ref: 'worker:landing', by: 'RUN-DOCTOR', evidence: 'worker exited 7' }, root, start);
        const accepted = failures(root);
        const sweep = (min: number) => sweepFailures(root, start + min * 60_000, { brain: async () => 'P0 medium STRUCTURAL' });
        await sweep(1);
        const classified = failures(root).find(r => r.id === submitted.id);
        const elapsed = 1 + opsNumber('failure-inbox.yaml#escalation_after_min', root);
        await sweep(elapsed);
        const msg = openMsgStore(join(root, 'msg/messages.db'));
        const card = msg.findByProvenanceKey('failure:' + submitted.id + ':Escalate-1');
        const cardBefore = card ? msg.explicitAck(card.to, card.id) : 'missing';
        msg.close();
        const cell = 'FU-RECOVERY-' + submitted.id;
        const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
        writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'mission' }, spot: {} }, limited: {} }));
        const policy = loadFleetConductorPolicy();
        const head = 'a'.repeat(40);
        let result = false;
        const ports: ConductorPorts = {
          boards: () => [version], throughput: () => ({ lands: null, target: null }), boardList: () => [], boardSet: () => false,
          brain: async () => null, readBatch: () => null, pregateStart: () => ({ ok: false, detail: 'unused' }), pregatePoll: () => null,
          prReady: () => false, mail: () => true, prView: () => ({ state: 'OPEN', head, isDraft: false }),
          hosts: () => ['hand-1'], preemptible: () => false, accountPin: () => ({ account: null, why: 'sim' }),
          launch: () => ({ ok: false, detail: 'unused' }),
          missionAvailable: () => missionDoorFor({ nativeLogin: true, relayCli: false, relayEnabled: false, relayUrl: null }),
          launchMission: () => ({ ok: true, id: 'sim-mission' }),
          readMission: () => result ? { status: 'done', summary: `CHILD_RESULT ${cell} pr=12345 head=${head}` } : { status: 'running', id: 'sim-mission' },
        };
        const d = { dir, now: new Date(start + 2 * 60_000), policy, ports, runId: 'sim' };
        const placement = nodePlace(d);
        result = true;
        const harvest = nodeHarvest({ ...d, now: new Date(start + 3 * 60_000) });
        // GitHub is outside the product: supply its merged PR, but let the shipped
        // post-merge sweep link it and create its own durable checkpoint.
        const mergedAt = new Date(start + 4 * 60_000).toISOString();
        await sweepMainCellLinks({
          now: () => new Date(start + 5 * 60_000), stateRoot: root,
          listMerged: () => [{ number: 12345, mergedAt, head, base: 'main', draft: false, state: 'MERGED',
            title: `fix: ${cell}`, author: 'sim', files: [], body: `칸: ${cell}` }],
          checklist: () => ({ version, items: listChecklist(version).items }),
          attach: (v, id, pr) => { const snap = listChecklist(v); evidenceAdd(id, v, `#${pr}`, 'land-graph', snap.released, snap.dev); },
          post: () => {},
        });
        collectPrFacts([12345], {
          merged: new Map([[12345, head]]), landedHead: () => null, mergedHead: () => head,
          prMeta: () => ({ head, files: [], title: `fix: ${cell}`, body: `칸: ${cell}` }),
          receipt: () => null, security: () => [], cacheDir: join(root, 'loop-agents', 'judge-butler'),
          budget: { budgetMs: 10_000, hardBudgetMs: 20_000, carryMaxMs: 3_600_000, clock: () => start + 5 * 60_000 },
        });
        await sweep(elapsed + 4);
        const msgAfter = openMsgStore(join(root, 'msg/messages.db'));
        const cardAfter = card ? msgAfter.explicitAck(card.to, card.id) : 'missing';
        msgAfter.close();
        const failure = failures(root).find(r => r.id === submitted.id);
        const item = listChecklist(version).items.find(i => i.id === cell);
        const goal = readLedger({ dir }).goals[cell];
        return { accepted: accepted.length === 1 && !!submitted.id && accepted[0]?.id === submitted.id,
          classified: classified?.verdict === 'STRUCTURAL', handoff: classified?.cell === cell,
          placement: placement.outcome, harvested: Array.isArray(harvest.queued) && harvest.queued.includes(12345), failure: failure?.status ?? null, proof: failure?.proof ?? null, cell: item?.status ?? null, goal: goal?.status ?? null, pr: goal?.pr ?? null, cardBefore, cardAfter };
      } finally {
        if (before) setElanousConfigDir(before, origin); else resetElanousConfigDir();
        for (const [key, value] of [['ELANOUS_STATE_DIR', env.dir], ['ELANOUS_STATE_DIR_SOURCE', env.source]] as const)
          if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
    };
    const cases: Array<{ part: string; event: () => Promise<unknown>; expect: unknown }> = [
      { part: 'C1.1', event: () => handoff('C1.1', true), expect: { originalTo: 'HEAL', needsAck: true, ack: 'acked', before: null, owner: null, linked: false, stable: false, count: 0 } },
      { part: 'C1.2', event: () => handoff('C1.2', false), expect: { originalTo: 'HEAL', needsAck: true, ack: null, before: null, owner: policy.recovery_owner, linked: true, stable: true, count: 1 } },
      { part: 'E1.1', event: () => duplicate('E1.1'), expect: { sameId: true, rows: 1, count: 2 } },
      { part: 'E1.2', event: () => boardCase('E1.2'), expect: { sameId: true, failures: 1, count: 2, cells: 1, cellLinked: true, cellStatus: 'yellow', failureStatus: 'routed', proof: null } },
      { part: 'E1.3', event: () => landing('E1.3'), expect: { accepted: true, classified: true, handoff: true, placement: 'placed', harvested: true, failure: 'closed', proof: 'PR merged #12345', cell: 'done', goal: 'done', pr: 12345, cardBefore: null, cardAfter: 'done' } },
      { part: 'U1.4', event: () => landing('U1.4'), expect: { accepted: true, classified: true, handoff: true, placement: 'placed', harvested: true, failure: 'closed', proof: 'PR merged #12345', cell: 'done', goal: 'done', pr: 12345, cardBefore: null, cardAfter: 'done' } },
      { part: 'U1.5', event: () => landing('U1.5'), expect: { accepted: true, classified: true, handoff: true, placement: 'placed', harvested: true, failure: 'closed', proof: 'PR merged #12345', cell: 'done', goal: 'done', pr: 12345, cardBefore: null, cardAfter: 'done' } },
      { part: 'U1.6', event: () => landing('U1.6'), expect: { accepted: true, classified: true, handoff: true, placement: 'placed', harvested: true, failure: 'closed', proof: 'PR merged #12345', cell: 'done', goal: 'done', pr: 12345, cardBefore: null, cardAfter: 'done' } },
      { part: 'E1.4', event: () => handoff('E1.4', false), expect: { originalTo: 'HEAL', needsAck: true, ack: null, before: null, owner: policy.recovery_owner, linked: true, stable: true, count: 1 } },
      { part: 'U1.1', event: () => intake('U1.1'), expect: { accepted: 1, occurrences: 1, intakeId: true, rows: 1, id: true, kind: 'host', owner: 'HEAL', status: 'routed', recipient: 'HEAL', needsAck: true } },
      { part: 'U1.2', event: () => intake('U1.2'), expect: { accepted: 1, occurrences: 1, intakeId: true, rows: 1, id: true, kind: 'host', owner: 'HEAL', status: 'routed', recipient: 'HEAL', needsAck: true } },
      { part: 'U1.3', event: () => intake('U1.3'), expect: { accepted: 1, occurrences: 1, intakeId: true, rows: 1, id: true, kind: 'host', owner: 'HEAL', status: 'routed', recipient: 'HEAL', needsAck: true } },
    ];
    const errors: string[] = [];
    for (const row of cases) {
      try {
        const observed = await row.event();
        if (JSON.stringify(observed) !== JSON.stringify(row.expect)) {
          const wanted = row.expect as Record<string, unknown>;
          const actual = observed as Record<string, unknown>;
          const focus: Record<string, string> = { 'E1.2': 'cells', 'E1.3': 'cell', 'U1.1': 'occurrences', 'U1.2': 'kind', 'U1.3': 'recipient', 'U1.4': 'proof', 'U1.5': 'cell', 'U1.6': 'cardAfter' };
          const differing = Object.keys(wanted).filter(key => JSON.stringify(wanted[key]) !== JSON.stringify(actual[key]));
          const field = differing.includes(focus[row.part] ?? '') ? focus[row.part]! : differing[0] ?? 'result';
          errors.push(`${row.part} ${field} is wrong: expected ${JSON.stringify(wanted[field])}, observed ${JSON.stringify(actual[field])}`);
        }
      } catch (error) {
        errors.push(`${row.part} failure handling did not complete: expected ${JSON.stringify(row.expect)}, observed ${String(error)}`);
      }
    }
    if (errors.length) {
      // The sim kernel retains the first LF-delimited line. Unicode line separators
      // keep every failed case visible as a separate line in the CLI receipt.
      throw Error(errors.join('\u2028'));
    }
    return { ok: true };
  },
}];