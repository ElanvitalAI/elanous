import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { runCouncilNode } from '../../../kit/pipeline-council/node.js';
import type { HandsOffVerification } from '../../../kit/pipeline-council/hands-off.js';
import { actsPath, loadActDoors, runActDoor } from '../../../kit/elan-organ/act-doors.js';
import { observeCoordinatorOrgan } from '../../../kit/elan-organ/coordinator-observe.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TWO-SMALL-HOLES-IN-OUR-OWN-REPORTS', title: 'Hourly landings and a stopped empty mail road',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'two-holes');
    mkdirSync(root, { recursive: true });
    const start = Date.parse('2026-12-30T00:00:00Z');
    const hours = Array.from({ length: 24 }, (_, h) => ({ at: new Date(start + h * 3600000).toISOString(), pullRequests: Array.from({ length: h === 4 ? 0 : 50 }, (_, i) => ({ mergedAt: new Date(start + h * 3600000 + i * 1000).toISOString(), mergedBy: i < 45 ? 'system' : 'human' })) })).filter((_, h) => h !== 9);
    const file = join(root, 'evidence.json');
    writeFileSync(file, JSON.stringify({ hours, commands: [], ownerResponses: [] }));
    const result = await runCouncilNode({ nodeInput: { operation: 'hands-off-verify' }, input: { vars: { stateRoot: root, handsOffEvidenceFile: file } }, outputs: {} } as never) as unknown as HandsOffVerification;
    const rows = result.report.hourlyLandings;
    if (result.ok || rows.length !== 24 || rows.some((row, h) => row.at !== new Date(start + h * 3600000).toISOString() || row.landed !== (h === 9 ? null : h === 4 ? 0 : 50)) || result.report.systemShare !== 0.9) return simWorldFailure('hourly report', JSON.stringify(result));
    const now = new Date('2026-12-31T01:00:00.000Z');
    const door = loadActDoors('tc').find(d => d.id === 'mail-drain');
    if (!door) return simWorldFailure('missing door', 'mail-drain');
    const at = new Date(now.getTime() - 1000);
    runActDoor({ stateRoot: root, organ: 'tc', door, now: at, items: [1, 2, 3].map(n => ({ id: `cell-${n}`, version: 'board', why: 'mail' })), port: { run: () => ({ ok: false, detail: 'judge required' }) } });
    let sent = 0, acted = 0;
    const tick = () => observeCoordinatorOrgan({ stateRoot: root, agentId: 'tc-super-agent', now, railProbe: false, liveness: false, actPort: { run: () => { acted++; return true; } }, mail: { unread: () => [], ack() {}, reply() {}, fileGoal: cell => cell, cosCard: () => { sent++; return true; } }, stageFacts: () => ({ facts: {}, ageMin: 0 }), subTicks: () => ({}) });
    const stopped = await tick();
    const again = await tick();
    if (stopped.acts?.yellowSeen !== 0 || stopped.acts.stopped?.reason !== 'judge required' || stopped.acts.stopped.since !== at.toISOString() || stopped.acts.stopped.waiting !== 0 || acted !== 0 || sent !== 1 || !again.acts?.stopped) return simWorldFailure('empty stopped road', JSON.stringify({ stopped, again, sent, acted }));
    const cleanRoot = join(ctx.universeRoot, 'two-holes-clean');
    mkdirSync(dirname(actsPath(cleanRoot, 'tc')), { recursive: true });
    const clean = await observeCoordinatorOrgan({ stateRoot: cleanRoot, agentId: 'tc-super-agent', now, railProbe: false, liveness: false, actPort: { run: () => { acted++; return true; } }, stageFacts: () => ({ facts: {}, ageMin: 0 }), subTicks: () => ({}) });
    if (!clean.acts || clean.acts.yellowSeen !== 0 || clean.acts.stopped || clean.acts.acted !== 0 || clean.acts.undoFile !== null || acted !== 0) return simWorldFailure('empty open road', JSON.stringify(clean));
    ctx.recorder.event('two-holes', { rows, systemShare: result.report.systemShare, stop: stopped.acts.stopped, sent });
    return { ok: true };
  },
}];
