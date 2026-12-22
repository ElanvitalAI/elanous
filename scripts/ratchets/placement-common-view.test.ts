import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// Placement may transport launches over SSH; it may not measure resource/capability truth.
const probes = /\b(?:loadavg|freemem|statfsSync|brainLoginProbe|padMirrorProbe)\b|\bdf\s+-|\/proc\/(?:loadavg|meminfo)|\b(?:remote|ssh)\s*\([^\n]*(?:\bprobe\b|command -v)|\[\s*['"]ssh['"][^\n]*(?:\bprobe\b|command -v)/;
const consumers = [
  'src/kit/fleet-conductor/graph-nodes.ts', 'src/kit/fleet-conductor/mission-pad.ts',
  'src/kit/gate-desk/placement.ts', 'src/land-graph/land-check-hosts.ts',
  'src/agent-substrate/review-placement.ts', 'src/kit/gate-desk/live.ts',
  'src/cli/pr-land-heavy-remote.ts',
];
// One named exception: the two `loadPerCore` lines in gate-desk/live.ts (#49845). HQ reads its own load as a brake before it starts
// another check; it does not choose a host with it. Expires with GATE-DESK-LOAD-FROM-LEDGER, which reads the guardian ledger instead.
const OWN_LOAD_FILE = 'src/kit/gate-desk/live.ts';
const OWN_LOAD = 'loadPerCore: () => loadavg()[0] / cpus().length,';
function withoutOwnLoad(file: string, text: string): string {
  if (file !== OWN_LOAD_FILE) return text;
  return text.replace("import { hostname, cpus, loadavg } from 'node:os';\n", '').replace(OWN_LOAD, '').replace(OWN_LOAD, '');
}
const direct = (file: string, text: string): string | null => withoutOwnLoad(file, text).match(probes)?.[0] ?? null;
/** Every violation of every file at once: a check that stops at the first one hides the rest (12-22: main stayed red one more round). */
const violations = (files: readonly { file: string; text: string }[]): string[] => files.flatMap(({ file, text }) =>
  [...withoutOwnLoad(file, text).matchAll(new RegExp(probes, 'g'))].map(m => `${file}: ${m[0].replace(/\s+/g, ' ').trim()}`));
test('placement consumers read the guardian view instead of probing resource truth', () => {
  expect(violations(consumers.map(file => ({ file, text: readFileSync(join(import.meta.dir, '../..', file), 'utf8') })))).toEqual([]);
});
test('all violations are listed together, not only the first', () => {
  expect(violations([{ file: 'a.ts', text: 'freemem();\nconst x = 1;\nloadavg();' }, { file: 'b.ts', text: "remote(host, 'command -v codex', 1);\nspawnSync([\n'ssh', host, 'probe'])" }]))
    .toEqual(['a.ts: freemem', 'a.ts: loadavg', "b.ts: remote(host, 'command -v", "b.ts: [ 'ssh', host, 'probe"]);
});
test('ratchet rejects a direct fleet SSH capability probe', () => {
  expect("remote(host, 'command -v codex', timeout)").toMatch(probes);
  expect("spawnSync(['ssh', host, 'probe-capability'])").toMatch(probes);
  expect('os.freemem()').toMatch(probes);
  expect('remote(host, launchScript, timeout)').not.toMatch(probes);
});
test('the own-load exception covers two lines of the gate desk and nothing else', () => {
  const text = readFileSync(join(import.meta.dir, '../..', OWN_LOAD_FILE), 'utf8');
  expect(text.split(OWN_LOAD).length - 1).toBe(2);
  expect(direct(OWN_LOAD_FILE, text)).toBeNull();
  expect(direct(OWN_LOAD_FILE, `${text}\nconst third = { ${OWN_LOAD} };\n`)).toBe('loadavg');
  expect(direct(OWN_LOAD_FILE, `${text}\nconst best = loadavg()[1];\n`)).toBe('loadavg');
  expect(direct(OWN_LOAD_FILE, `${text}\nfreemem();\n`)).toBe('freemem');
  expect(direct('src/kit/gate-desk/placement.ts', text)).toBe('loadavg');
});
