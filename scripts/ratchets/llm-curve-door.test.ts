// LLM-CURVE-BYPASS-PATHS — the static check bites: the shipped registry has 0 bypass · 0 missing, and a site whose body lost its
// door (or whose door sits only in a comment) is a bypass, a renamed function is missing.
import { describe, expect, test } from 'bun:test';
import { ROOT, checkSites, codeOnly, functionBody, readRegistry } from './llm-curve-door.js';

describe('llm-curve-door', () => {
  test('CLI checks hand-spawn supply liveFacts after the model choice moved out of converge-tick', async () => {
    const child = Bun.spawn([process.execPath, 'scripts/ratchets/llm-curve-door.ts'], {
      cwd: ROOT,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    expect(exitCode).toBe(0);
    expect(stderr).toBe('');
    expect(stdout).toContain('ok     src/kit/hand-spawn/supply.ts liveFacts');
    expect(stdout).not.toContain('src/kit/hand-spawn/converge-tick.ts runHandConvergeTick');
    expect(stdout).toContain('bypass 0 · missing 0');
  });

  test('every registered selection site calls the usage-curve door (bypass 0 · missing 0)', () => {
    const verdicts = checkSites(readRegistry());
    expect(verdicts.filter((v) => v.state !== 'door').map((v) => `${v.state} ${v.site.file} ${v.site.fn}`)).toEqual([]);
    expect(verdicts.length).toBeGreaterThanOrEqual(15);
  });

  test('mutation: a body without the door is a bypass · a door named only in a comment still is · a lost function is missing', () => {
    const door = /\b(?:curveFactorFor|livePayerCurve)\b/;
    const src = [
      'function withDoor(p): { ok: boolean } {\n  if (curveFactorFor(p, 90) <= 0) return { ok: false };\n  return { ok: true };\n}',
      'export function noDoor(p) {\n  if (p.used >= 95) return null;\n  return p;\n}',
      'function commentOnly(p) {\n  // curveFactorFor(p) would go here\n  /* livePayerCurve(p) too */\n  return p;\n}',
      'const arrow = (p) => {\n  return livePayerCurve(p) > 0;\n};',
    ].join('\n');
    expect(door.test(functionBody(src, 'withDoor')!)).toBe(true);
    expect(door.test(functionBody(src, 'noDoor')!)).toBe(false);
    expect(door.test(functionBody(src, 'commentOnly')!)).toBe(false);
    expect(door.test(functionBody(src, 'arrow')!)).toBe(true);
    expect(functionBody(src, 'renamedAway')).toBeNull();
    expect(codeOnly('a(1) // curveFactorFor }')).not.toContain('curveFactorFor');
  });
});
