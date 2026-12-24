import { ensureWinUserPathDir } from '../../../platform/win-node-install.js';
import { fakeHkcu, simWorldScenarios } from './win-onboard-user-path-expand-sz.js';
import type { SimWorldScenarioContext } from '../types.js';

/** E1: exercise the real TypeScript door against the simulated Windows registry. */
export async function assertUserPathEdges(ctx: SimWorldScenarioContext): Promise<string | null> {
  const env = { USERPROFILE: 'C:\\Users\\s', LOCALAPPDATA: 'C:\\Users\\s\\AppData\\Local', SystemRoot: 'C:\\Windows' };
  const dir = 'C:\\Users\\s\\.local\\bin';
  const cases = [
    { name: 'literal REG_SZ', init: { raw: '%USERPROFILE%\\.local\\bin;C:\\old', kind: 'String' as const }, expected: [true, dir + ';%USERPROFILE%\\.local\\bin;C:\\old', 'String', 1, 1, true] },
    { name: 'missing key', init: { keyExists: false }, expected: [true, dir, 'ExpandString', 1, 1, true] },
    { name: 'missing value', init: { keyExists: true, raw: null }, expected: [true, dir, 'ExpandString', 1, 1, true] },
    { name: 'existing case and trailing slash', init: { raw: 'C:\\old;%USERPROFILE%\\.Local\\Bin\\' }, expected: [true, 'C:\\old;%USERPROFILE%\\.Local\\Bin\\', 'ExpandString', 0, 0, true] },
    { name: 'write refused', init: { raw: 'C:\\old' }, refused: true, expected: [false, 'C:\\old', 'ExpandString', 0, 0, true] },
  ];
  for (const c of cases) {
    const host = fakeHkcu(c.init, env);
    host.reg.refuseWrite = !!c.refused;
    const result = ensureWinUserPathDir(dir, { env, run: (cmd, args, vars) => host.probe.run(cmd, [...args], vars) });
    const actual = [result.ok, host.reg.raw, host.reg.kind, host.reg.writes, host.reg.broadcasts, host.reg.keyExists];
    if (JSON.stringify(actual) !== JSON.stringify(c.expected)) return `E1 ${c.name} result is wrong: expected ${JSON.stringify(c.expected)}; observed ${JSON.stringify(actual)}.`;
  }
  // This neighbouring scene scans tracked src/apps/scripts and checks planted direct writers.
  const scan = simWorldScenarios.find(s => s.id === 'WIN-USER-PATH-ONE-DOOR');
  if (!scan) return 'E1 source scan is missing: expected present; observed missing.';
  try {
    const result = await scan.run(ctx);
    if (!result.ok) return `E1 source scan failed: expected success; observed ${result.diff ?? 'failure'}.`;
  } catch (error) {
    const failure = error as { actual?: unknown; expected?: unknown; message?: string };
    return `E1 source scan result is wrong: expected ${JSON.stringify(failure.expected) ?? 'success'}; observed ${JSON.stringify(failure.actual) ?? JSON.stringify(failure.message ?? String(error))}.`;
  }
  return null;
}
