import { describe, expect, test } from 'bun:test';
import { burstDemoRun, burstDemoRunWithGateHosts } from './burst-replay.js';

describe('burst board synthetic RES gate leases', () => {
  test('a synthetic grant is displayed before a pregate lane can grow', () => {
    const frames = burstDemoRun(1);
    const allEvents = frames.flatMap(f => f.events.map(e => e.text));
    expect(allEvents.some(e => e.includes('gate RES lease +'))).toBe(true);
    const grant = frames.findIndex(f => f.events.some(e => e.text.includes('gate RES lease +')));
    const growth = frames.findIndex(f => (f.lanes.find(l => l.label === 'Pregate')?.now ?? 0) > 5);
    expect(growth).toBeGreaterThanOrEqual(grant);
  });
  test('no synthetic capacity refuses leases and prevents pregate growth', () => {
    const frames = burstDemoRunWithGateHosts(1, []);
    expect(frames.flatMap(f => f.events).some(e => e.text.includes('gate RES lease refused'))).toBe(true);
    const refusal = frames.findIndex(f => f.freshEvent && f.events[0]?.text.includes('gate RES lease refused'));
    expect(refusal).toBeGreaterThanOrEqual(0); // 출처: #40655 자원 부족 시 거부 장면
    const queue = (index: number) => frames[index]?.lanes.find(l => l.label === 'Pregate')?.queue ?? 0;
    // The replay models a count, not work item IDs: backlog is still present on refusal and on the next tick.
    expect(queue(refusal)).toBeGreaterThan(0); // 출처: #40655 자원 부족 시 대기 유지
    expect(queue(refusal + 1)).toBeGreaterThan(0); // 출처: #40655 거부 후에도 대기 유지
    // Four baseline slots plus the planner's minimum one; no lease means no additional slots.
    expect(frames.every(f => (f.lanes.find(l => l.label === 'Pregate')?.now ?? 0) <= 5)).toBe(true);
  });
});
