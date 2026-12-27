// START-REFUSAL-REACHES-HQ — a goal that the door of a mission refuses says why at headquarters, and the next one like it never leaves headquarters.
// Real: the question the conductor asks a server about a mission without an id (run by a shell on a real folder), the reading of its answer, the class the
// autopsy gives it, the shipped launch lint, and the door of `harness ask`. Made up: the folder of the mission (written as the server of 12-26 left it:
// batch fc-202612260406-114620) and the fleet that would take the goal.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadFleetConductorPolicy, missionStartRead, missionStartupFailure } from '../../../kit/fleet-conductor/graph-nodes.js';
import { classifyEnvelope } from '../../../kit/fleet-conductor/index.js';
import { contractDocumentBlock, type GoalContract } from '../../../kit/goal-contract/index.js';
import { askLaunchDoor, submitAskFleet } from '../../../self-dev/harness-ask-fleet.js';
import type { RunLedgerEntry } from '../../../self-implement/run-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REFUSED = 'PrinciplesRefusedError: principles-lint core-edge-proof @launch · mission run: C1 proof unavailable: the check of the written files (missing) · E1 proof unavailable: the check of the written files (missing)';
const goalWith = (proof: GoalContract['core'][number]['proof']): string => `# Write the words of two cells anew\n\nDo it.\n\n${contractDocumentBlock({ contract: 'goal-contract@1', goal: 'WORDS-1', sim: { device: 'fleet', status: 'exists' },
  core: [{ id: 'C1', claim: 'each cell has a text that names an outcome somebody can see', security4: 'none', proof }], edges: [{ id: 'E1', case: 'a line that other cells have too is written anew', expect: 'fixed', proof }],
  universe: [{ id: 'U1', universe: 'test', event: 'the check reads the written files', proof }] })}\n`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'START-REFUSAL-REACHES-HQ', title: 'A start that the door of a mission refused says why, and such a goal is stopped at headquarters', async run(ctx) {
  const root = mkdtempSync(join(tmpdir(), 'start-refusal-'));
  try {
    // 1. The folder as the server left it: the word «failed», an empty launch.log, and the refusal in receipt.tmp.
    const work = join(root, 'fc-1'); mkdirSync(join(work, 'starting'), { recursive: true });
    writeFileSync(join(work, 'failed'), ''); writeFileSync(join(work, 'launch.log'), ''); writeFileSync(join(work, 'launch.pid'), '1\n');
    writeFileSync(join(work, 'receipt.tmp'), JSON.stringify({ refused: true, reason: `${REFUSED} → Add goal-contract@1 with core claims` }));
    const asked = spawnSync('sh', ['-c', missionStartRead(JSON.stringify(work))], { encoding: 'utf8' }), summary = missionStartupFailure(asked.stdout.trim()) ?? '';
    if (!summary.includes('proof unavailable: the check of the written files')) return simWorldFailure(`expected the refusal of the door in the summary, observed «${summary}»`, 'cause-lost');
    const cls = classifyEnvelope(summary, loadFleetConductorPolicy()).cls;
    if (cls !== 'launch-contract-refused') return simWorldFailure(`expected the class launch-contract-refused, observed ${cls}`, 'class');
    // A start that failed for another reason keeps the end of its log, and a folder whose receipt is whole is read as before.
    const race = join(root, 'fc-2'); mkdirSync(race); writeFileSync(join(race, 'failed'), ''); writeFileSync(join(race, 'launch.log'), "error: cannot lock ref 'refs/remotes/origin/main'\n");
    assert.equal(missionStartupFailure(spawnSync('sh', ['-c', missionStartRead(JSON.stringify(race))], { encoding: 'utf8' }).stdout.trim()), "mission startup failed before receipt: error: cannot lock ref 'refs/remotes/origin/main'");
    const done = join(root, 'fc-3'); mkdirSync(done); writeFileSync(join(done, 'receipt.json'), '{"missionId":"x"}'); writeFileSync(join(done, 'receipt.tmp'), '{"refused":true}');
    assert.equal(spawnSync('sh', ['-c', missionStartRead(JSON.stringify(done))], { encoding: 'utf8' }).stdout.trim(), '{"missionId":"x"}');

    // 2. The same goal asked again: the shipped lint answers at headquarters, with the proofs of this repository's own commit.
    const repo = resolve(import.meta.dir, '../../../..'), bad = goalWith({ kind: 'synthetic', ref: 'the check of the written files', status: 'exists' }), good = goalWith({ kind: 'sim', ref: 'fleet/MISSION-WORKSPACE-DEPS', status: 'exists' });
    const no = askLaunchDoor(bad, repo, 'HEAD');
    if (!no?.includes('proof unavailable: the check of the written files')) return simWorldFailure(`expected the door to refuse the goal with its unavailable proof, observed «${no}»`, 'door-open');
    if (askLaunchDoor(good, repo, 'HEAD') !== null) return simWorldFailure(`a goal whose proof is a scene on main was refused: ${askLaunchDoor(good, repo, 'HEAD')}`, 'door-shut');
    if (askLaunchDoor(bad, root, 'HEAD') !== null) return simWorldFailure('a place where main cannot be read refused a goal: only the server can tell there', 'blind-refusal');
    // 3. `harness ask` with that door: nothing is sent, and the run says why.
    const rows: RunLedgerEntry[] = [], sent = { n: 0 }, count = (): number => sent.n;
    const fleet = { spawn: async () => { sent.n++; return { ok: true as const, workerId: 'w1' } as never; } };
    const refused = await submitAskFleet({ fleet, runId: 'run-1', goal: bad, host: 'one', why: 'sim', correlation: 'green-hands-1', append: e => rows.push(e), door: g => askLaunchDoor(g, repo, 'HEAD') });
    const row = rows[0]?.data as { reason?: string; next?: string } | undefined;
    if (refused.ok || count() !== 0 || rows[0]?.event !== 'fleet-refused' || !row?.reason?.includes('the check of the written files')) return simWorldFailure(`expected one refused row and nothing sent, observed sent ${sent.n}, ${JSON.stringify(rows)}`, 'sent-anyway');
    const taken = await submitAskFleet({ fleet, runId: 'run-2', goal: good, host: 'one', why: 'sim', append: e => rows.push(e), door: g => askLaunchDoor(g, repo, 'HEAD') });
    if (!taken.ok || count() !== 1) return simWorldFailure(`a goal that the door takes was not sent: ${JSON.stringify(taken)}`, 'good-not-sent');
    ctx.recorder.event('start-refusal-reaches-hq', { cls, refused: row.reason.slice(0, 120), sent: sent.n });
    return { ok: true };
  } finally { rmSync(root, { recursive: true, force: true }); }
} }];
