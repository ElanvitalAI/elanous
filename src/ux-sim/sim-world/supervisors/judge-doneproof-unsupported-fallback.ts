// JUDGE-DONEPROOF-UNSUPPORTED-FALLBACK — a doneProof command outside the evidence allow-list falls back to the cell's
// title/done-when command and the run's E4 line carries one fallback reason · the deterministic sim options are policy values.
// 12-12: ELAN-SIM-SIMKIT-PACK («eln sim run … --cell …» — the form `eln work cell new` writes) and ELAN-SIM-BRAIN-REPLAY
// («eln sim elan … --brain replay») were returned «Evidence command missing» by the judge butler.
import { Command } from 'commander';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { registerReleaseCommands } from '../../../cli/release-cli.js';
import { runChecklistEvidence, type ChecklistEvidenceRunDeps } from '../../../cli/release-checklist-read-cli.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { runTick } from '../../../judge-butler/body.js';
import { simEvidenceLine, type CellIn } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { e4ReceiptOf } from '../../../kit/requirement-judge/contract-evidence.js';
import { devVersion, evidenceCommandResolution, listChecklist, setItem } from '../../../release-loop/checklist.js';
import { EVIDENCE_COMMAND_POLICY_FLOOR, loadEvidenceCommandPolicy, parseEvidenceRunCommand } from '../../../release-loop/checklist-evidence-run.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'JUDGE-DONEPROOF-UNSUPPORTED-FALLBACK',
    title: "a doneProof command outside the evidence allow-list falls back to the cell's title/done-when command and the run's E4 line carries one fallback reason",
    async run(ctx) {
      const previous = getElanousConfigDirOverride();
      const previousSource = getElanousConfigDirOverrideSource();
      const fail = (diff: string) => ({ ok: false as const, diff, reason: diff });
      try {
        setElanousConfigDir(ctx.universeRoot, 'programmatic');
        const version = devVersion().split('-')[0]!;
        const program = new Command().exitOverride();
        registerReleaseCommands(program);
        const add = (id: string, proof: string, done: string) => program.parseAsync(['release', 'checklist', '--version', version, 'add', id,
          'Synthetic doneProof fallback', '--kind', 'ops', '--proof-universe', 'sim', '--proof-command', proof, '--done', done], { from: 'user' });
        const read = (id: string) => listChecklist(version).items.find(item => item.id === id);

        // ① the form `eln work cell new` writes is the doneProof itself now (policy: sim_run_options.cell)
        const cellNew = 'CELL-NEW-PROOF';
        const cellNewProof = `eln sim run ${ctx.world}/${ctx.scenarioId} --cell ${cellNew}`;
        await add(cellNew, cellNewProof, '완료 증거 명령: bun test src/release-loop/checklist.test.ts');
        const r1 = evidenceCommandResolution(read(cellNew)!);
        if (r1.command !== cellNewProof || r1.source !== 'doneProof' || r1.refused.length) return fail(`cell-new doneProof not allow-listed: ${JSON.stringify(r1)}`);
        ctx.recorder.event('cell-new-proof', { command: r1.command, source: r1.source });

        // ② a non-deterministic brain is still outside → the done-when runs and the receipt names why
        const live = 'LIVE-BRAIN-PROOF';
        const fallbackCommand = 'bun test src/release-loop/checklist.test.ts';
        await add(live, 'eln sim elan brd --scene BRD-RATE-VS-STOCK --brain live', `완료 증거 명령: ${fallbackCommand}`);
        const ran: string[][] = [];
        const deps: ChecklistEvidenceRunDeps = {
          hqWriteAllowed: () => true, readItem: (v, id) => listChecklist(v).items.find(item => item.id === id), localHost: () => 'sim',
          registryHosts: () => [], headSha: () => null, localTreeRunsTests: () => true,
          dispatch: () => { throw new Error('unexpected remote dispatch'); }, logDispatch: () => { throw new Error('unexpected remote dispatch log'); },
          remoteEventObserved: () => false, cwd: process.cwd(), execute: argv => { ran.push([...argv]); return { status: 0 }; },
          now: () => new Date('2026-12-12T11:00:00.000Z'), runId: () => 'sim-run-1', log: () => {},
          appendEvidence: (_, item, evidence) => { setItem(version, item.id, { evidence }, 'sim'); },
        };
        const receipt = runChecklistEvidence(version, live, deps);
        const line = receipt.evidenceLine ?? '';
        if (receipt.rc !== 0 || receipt.command !== fallbackCommand || ran.at(-1)?.join(' ') !== `bun test ./src/release-loop/checklist.test.ts`)
          return fail(`fallback did not run the done-when command (ran ${JSON.stringify(ran)} · command ${receipt.command})`);
        if (!line.includes('· 폴백: doneProof «eln sim elan brd --scene BRD-RATE-VS-STOCK --brain live» 허용 밖') || !line.endsWith('→ done-when 폴백'))
          return fail(`receipt carries no fallback reason: ${line}`);
        if (e4ReceiptOf(line)?.command !== fallbackCommand || simEvidenceLine(read(live)!) !== line)
          return fail(`fallback receipt is not read back as the cell's E4 line: ${line}`);
        ctx.recorder.event('fallback-receipt', { command: receipt.command, line });

        // ②' the HQ path: the same fallback dispatched to a registered test host carries the same reason, read back the same
        const remote = 'LIVE-BRAIN-REMOTE';
        await add(remote, 'eln sim elan brd --scene BRD-RATE-VS-STOCK --brain live', `완료 증거 명령: ${fallbackCommand}`);
        const remoteReceipt = runChecklistEvidence(version, remote, {
          ...deps, localTreeRunsTests: () => false, registryHosts: () => [{ key: 'sim-host-a', host: 'sim-host-a' }], headSha: () => 'a'.repeat(40),
          execute: () => { throw new Error('HQ must dispatch, not run locally'); }, logDispatch: () => {}, remoteEventObserved: () => true,
          dispatch: request => ({ kind: 'ran', rc: 0, outputTail: '', receipt: { runId: request.runId, cellId: request.cellId, version: request.version, host: request.host,
            selfReportedHost: request.host, ledgerHost: request.ledgerHost, commit: request.commit, command: request.argv.join(' '), rc: 0, durationMs: 1, at: '2026-12-12T11:00:00.000Z' } }),
        });
        const remoteLine = remoteReceipt.evidenceLine ?? '';
        if (remoteReceipt.dispatch?.executedOn !== 'sim-host-a' || !remoteLine.includes('원장 ') || !remoteLine.endsWith('→ done-when 폴백') ||
            e4ReceiptOf(remoteLine)?.command !== fallbackCommand || simEvidenceLine(read(remote)!) !== remoteLine)
          return fail(`the dispatched fallback receipt lost its reason or its command: ${remoteLine}`);
        ctx.recorder.event('fallback-receipt-remote', { line: remoteLine });

        // ③ nothing allowed anywhere → nothing runs and the refusal stays (no receipt)
        const none = 'NO-ALLOWED-PROOF';
        await add(none, 'eln sim elan brd --brain live', '완료 증거 명령: eln logs --since 1h');
        const before = ran.length;
        let refused = '';
        try { runChecklistEvidence(version, none, deps); } catch (e) { refused = String(e); }
        if (!refused || ran.length !== before || (read(none)!.evidence ?? '').includes('E4 '))
          return fail(`a cell with no allowed command still ran or wrote a receipt (${refused || 'no refusal'})`);
        // ④ a partial or malformed evidence_command block never widens the allow-list (floor = --scene only)
        const partial = join(ctx.universeRoot, 'judging-partial.yaml');
        writeFileSync(partial, 'evidence_command:\n  sim_run_options:\n    cell: identifier\n');
        const partialPolicy = loadEvidenceCommandPolicy(partial);
        if (JSON.stringify(partialPolicy) !== JSON.stringify(EVIDENCE_COMMAND_POLICY_FLOOR) ||
            !('refused' in parseEvidenceRunCommand(cellNewProof, partialPolicy)))
          return fail(`a partial evidence_command block widened the allow-list: ${JSON.stringify(partialPolicy)}`);

        // ⑤ a refused «완료 증거 명령:» whose done-when also names a test file: the test runs and the refusal is still reported
        const r5 = evidenceCommandResolution({ doneCriterion: '완료 증거 명령: eln logs --since 1h · src/release-loop/checklist.test.ts' });
        if (r5.command !== fallbackCommand || r5.source !== 'done-when' ||
            JSON.stringify(r5.refused.map(r => [r.source, r.command])) !== JSON.stringify([['done-when', 'eln logs --since 1h']]))
          return fail(`the refused done-when declaration was not reported next to its test fallback: ${JSON.stringify(r5)}`);

        // ⑥ the judge butler: a cell that already got the bare «missing» request gets ONE new request naming the refusals
        const requests: { to: string; body: string }[] = [];
        const butlerCell = { id: 'FALLBACK-REASON-E4', status: 'yellow', owner: 'TC', title: 'Missing evidence', doneCriterion: 'Confirm the result' };
        const memory = fileMemory(join(ctx.universeRoot, 'butler'));
        const tick = (cell: CellIn, at: Date) => runTick({ now: at, version: '0.4.13', cells: [cell], prFacts: new Map(), holds: [], blocks: [], hands: [] }, {
          memory, merged: new Set(), readCell: () => cell, freshFacts: () => new Map(),
          sign: () => { throw new Error('unexpected sign'); }, expireHolds: () => [], answerHand: () => null, escalateHand: () => null,
          post: (_key: string, to: string, body: string) => { requests.push({ to, body }); return requests.length; },
        } as unknown as Parameters<typeof runTick>[1]);
        const t0 = new Date('2026-12-12T11:00:00Z');
        await tick(butlerCell, t0);
        const withProof = { ...butlerCell, doneProof: { universe: 'sim', command: 'eln sim elan brd --brain live' } } as CellIn;
        await tick(withProof, new Date(t0.getTime() + 60_000));
        await tick(withProof, new Date(t0.getTime() + 120_000));
        const missing = requests.filter(r => r.body.startsWith('Evidence command missing for FALLBACK-REASON-E4.'));
        const bare = missing.filter(r => !r.body.includes('허용 밖'));
        const reasoned = missing.filter(r => r.body.includes('doneProof «eln sim elan brd --brain live» 허용 밖'));
        if (bare.length !== 3 || reasoned.length !== 3 || JSON.stringify(reasoned.map(r => r.to).sort()) !== '["BRD","DSP","TC"]')
          return fail(`butler returns: bare ${bare.length} · with reasons ${reasoned.length} (want 3 · 3 — once each to BRD, DSP and the owner) ${JSON.stringify(missing)}`);
        ctx.recorder.event('butler-reason-request', { bare: bare.length, reasoned: reasoned.length });

        ctx.recorder.event('doneproof-fallback', { cellNew: r1.command, fallback: receipt.command, refusedNone: true });
        return { ok: true };
      } finally {
        if (previous) setElanousConfigDir(previous, previousSource);
        else resetElanousConfigDir();
      }
    },
  },
];
