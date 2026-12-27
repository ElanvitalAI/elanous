// CAPTAIN-MIXES-BODIES — SimKit evidence for the real mixed-body coordinator.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MemoryMixedBodyJournal, runMixedBodyJob, type MixedBodyDevice, type MixedBodyPart } from '../../../worker/mixed-body-execution.js';
import type { SimWorldScenario } from '../types.js';

const part = (id: string, ...requiredTools: string[]): MixedBodyPart => ({ id, requiredTools });

function fakeBodies(calls: string[], failingSubagent = false): MixedBodyDevice[] {
  return [
    { kind: 'subagent', weight: 1, tools: ['read', 'write'], available: true, async run({ part, savedWork }) {
      calls.push(`subagent:${part.id}:${savedWork ? 'resumed' : 'fresh'}`);
      if (failingSubagent && part.id === 'handoff') return { ok: false, output: '', missingTool: 'review', savedWork: { draft: 'saved-by-subagent' } };
      return { ok: true, output: `subagent finished ${part.id}` };
    } },
    { kind: 'child-harness', weight: 2, tools: ['read', 'write', 'review'], available: true, async run({ part, savedWork }) {
      calls.push(`child-harness:${part.id}:${savedWork ? 'resumed' : 'fresh'}`);
      return { ok: true, output: savedWork ? `child resumed ${part.id}` : `child finished ${part.id}` };
    } },
  ];
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAPTAIN-MIXES-BODIES',
  title: 'Each job part uses the lightest capable body and records checked handoffs',
  async run(ctx) {
    const calls: string[] = [];
    const journal = new MemoryMixedBodyJournal();
    const mixed = await runMixedBodyJob({ jobId: 'sim-mixed', journal, bodies: fakeBodies(calls), parts: [part('light', 'read'), part('review', 'review')] });
    const handoff = await runMixedBodyJob({ jobId: 'sim-handoff', bodies: fakeBodies(calls, true), parts: [part('handoff', 'read')] });
    const refused = await runMixedBodyJob({ jobId: 'sim-refused', bodies: fakeBodies(calls), disallowedBodies: ['subagent'], parts: [part('remaining', 'read'), part('impossible', 'missing')] });
    // A heavy part waits for the occupied seat; it does not stop the light part or consume a body.
    const roomCalls: string[] = [];
    const room = await runMixedBodyJob({ jobId: 'sim-room', room: { memoryMb: 1, seats: 1 }, bodies: fakeBodies(roomCalls), parts: [part('first', 'read'), part('second', 'read')] });
    const checks = [
      mixed.checked && mixed.complete && mixed.parts.every(p => p.status === 'done')
        && mixed.parts.find(p => p.id === 'light')?.body === 'subagent'
        && mixed.parts.find(p => p.id === 'review')?.body === 'child-harness',
      handoff.parts[0]?.status === 'done' && handoff.parts[0].body === 'child-harness'
        && handoff.parts[0].attempts.join(',') === 'subagent,child-harness'
        && handoff.parts[0].handoffs[0]?.reason === 'missing tool: review'
        && JSON.stringify(handoff.parts[0].handoffs[0]?.savedWork) === JSON.stringify({ draft: 'saved-by-subagent' })
        && calls.includes('child-harness:handoff:resumed'),
      refused.parts[0]?.status === 'done' && refused.parts[0].body === 'child-harness'
        && refused.parts[1]?.status === 'stuck'
        && refused.parts[1].reason === 'no available body has the required tools'
        && !calls.includes('subagent:remaining:fresh'),
      room.complete && room.parts.every(p => p.status === 'done') && roomCalls.length === 2,
    ];
    ctx.recorder.event('mixed-body.checked-result', { jobId: mixed.jobId, checked: mixed.checked, bodies: mixed.parts.map(p => p.body) });
    ctx.recorder.event('mixed-body.handoff', { attempts: handoff.parts[0]?.attempts, reason: handoff.parts[0]?.handoffs[0]?.reason, resumed: true });
    ctx.recorder.event('mixed-body.global-refusal', { disallowed: ['subagent'], done: refused.parts[0]?.status, stuck: refused.parts[1]?.status });
    ctx.recorder.event('simkit.metric', { tasks: 4, completed: 4, hints: 0, calls: calls.length + roomCalls.length, costUsd: 0, timeMs: 1 });
    writeFileSync(join(ctx.universeRoot, 'checked-record.json'), JSON.stringify({ mixed, handoff, refused, room }));
    const record = JSON.parse(readFileSync(join(ctx.universeRoot, 'checked-record.json'), 'utf8')) as { mixed: typeof mixed; handoff: typeof handoff; refused: typeof refused; room: typeof room };
    return checks.every(Boolean) && record.mixed.checked && record.handoff.parts[0]?.handoffs[0]?.reason === 'missing tool: review' && record.refused.parts[1]?.status === 'stuck' && record.room.complete
      ? { ok: true } : { ok: false, diff: `literal checks failed: ${checks.join(',')}` };
  },
}];
