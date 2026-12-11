import { readFile } from 'node:fs/promises';

export interface DesktopDebugInput {
  probe: { ok: boolean; summary: string };
  recording: string | null;
  expected: Record<string, string>;
  actual: Record<string, string>;
}

/** Build an actionable handoff only when all three diagnostic artifacts exist. */
export async function buildDesktopDebugBundle(input: DesktopDebugInput) {
  const keys = [...new Set([...Object.keys(input.expected), ...Object.keys(input.actual)])].sort();
  const contractDiff = keys.filter(key => input.expected[key] !== input.actual[key]).map(key => ({
    key, expected: input.expected[key] ?? null, actual: input.actual[key] ?? null,
  }));
  let recording: string | null = null;
  if (input.recording) {
    try { await readFile(input.recording); recording = input.recording; } catch { /* Missing recordings cannot support a handoff. */ }
  }
  const ready = !input.probe.ok && recording !== null && contractDiff.length > 0;
  const reason = ready ? 'probe-failed-with-recording-and-contract-diff' : 'diagnostic-evidence-incomplete';
  const redScene = ready ? { world: 'supervisors', id: 'DESKTOP-DEBUG-BUNDLE' } as const : null;
  const harnessGoalInput = ready ? {
    goal: 'Reproduce and repair the desktop contract mismatch',
    scene: 'supervisors/DESKTOP-DEBUG-BUNDLE',
    probe: input.probe, recording, contractDiff,
  } : null;
  return { status: ready ? 'red' as const : 'incomplete' as const, reason, probe: input.probe, recording, contractDiff, redScene, harnessGoalInput,
    nextAction: ready ? 'Run the scene and repair the mismatch' : 'Collect a failed probe, recording, and contract mismatch' };
}
