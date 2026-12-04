// Actual separate Bun processes, one isolated on-disk checklist and policy; no live CLI or mail is used.
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const restrictions = fileURLToPath(new URL('../kit/restriction-policy/restrictions.ts', import.meta.url));
const config = fileURLToPath(new URL('../elanous-config-dir.ts', import.meta.url));
const checklist = fileURLToPath(new URL('../release-loop/checklist.ts', import.meta.url));
const work = fileURLToPath(new URL('../steward/space/work-next.ts', import.meta.url));

// Each invocation starts afresh, initializes the same isolated ledger if necessary, binds the policy,
// then runs the real claim path against that ledger. Clock injection fixes expiry deterministically.
const program = `
  import { setElanousConfigDir } from ${JSON.stringify(config)};
  import { addItem, listChecklist, swapOwnerIf } from ${JSON.stringify(checklist)};
  import { bindRestrictionRequest } from ${JSON.stringify(restrictions)};
  import { workNext } from ${JSON.stringify(work)};
  setElanousConfigDir(process.env.TEST_ROOT);
  const version = '9.9.9';
  if (!listChecklist(version).items.some(i => i.id === 'POLICY-CELL'))
    addItem(version, { id: 'POLICY-CELL', title: 'isolated test', priority: 'P0' });
  try {
    const policy = bindRestrictionRequest(process.env.TEST_POLICY, new Date('2026-11-25T08:00:00Z'));
    const r = workNext('TC-1', {
      now: () => Date.parse('2026-11-25T08:00:00Z'), version,
      cells: () => listChecklist(version).items,
      scopeOf: () => 'TC', lastActiveMs: () => undefined,
      swap: (id, input) => swapOwnerIf(version, id, input), record: () => {},
      restrictionOf: (hand, cell) => ({ version: policy.version, ids: policy.matching({ hand, cell }).map(r => r.id) }),
    });
    console.log(JSON.stringify({ pid: process.pid, code: r.code, owner: listChecklist(version).items[0].owner ?? null, version: policy.version }));
  } catch (e) {
    console.log(JSON.stringify({ pid: process.pid, error: String(e), owner: listChecklist(version).items[0].owner ?? null }));
  }
`;

test('process restart reloads policy and preserves isolated real checklist claims', () => {
  const root = mkdtempSync(join(tmpdir(), 'jud-policy-restart-'));
  const policy = join(root, 'judging.yaml');
  const invoke = () => {
    const child = Bun.spawnSync([process.execPath, '-e', program], {
      cwd: root,
      env: { HOME: root, TMPDIR: root, PATH: process.env.PATH ?? '', TEST_ROOT: root, TEST_POLICY: policy },
      stdout: 'pipe', stderr: 'pipe',
    });
    expect({ exitCode: child.exitCode, stderr: child.stderr.toString() }).toEqual({ exitCode: 0, stderr: '' });
    return JSON.parse(child.stdout.toString().trim());
  };
  try {
    const missing = invoke();
    expect(missing.error).toContain('ENOENT');
    expect(missing.owner).toBeNull();
    writeFileSync(policy, 'restrictions: [');
    const invalid = invoke();
    expect(invalid.error).toBeTruthy();
    expect(invalid.owner).toBeNull();
    const activeTs = '2026-11-25T08:01:00Z';
    writeFileSync(policy, `restrictions:\n  - id: R-1\n    issuer: OP\n    reason: isolated test\n    scope: 'cell:POLICY-CELL'\n    expires: '${activeTs}'\n`);
    const blocked = invoke();
    expect(blocked).toMatchObject({ code: 3, owner: null });
    writeFileSync(policy, 'restrictions: []\n');
    const claimed = invoke();
    expect(claimed).toMatchObject({ code: 0, owner: 'TC-1' });
    expect(claimed.version).not.toBe(blocked.version);
    const restarted = invoke();
    expect(restarted).toMatchObject({ code: 4, owner: 'TC-1', version: claimed.version });
    expect(new Set([invalid.pid, blocked.pid, claimed.pid, restarted.pid]).size).toBe(4);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);

test('request keeps one policy snapshot across a mid-request file replacement', () => {
  const empty = 'restrictions: []\n';
  const activeTs = '2026-11-25T08:01:00Z';
  const blocked = `restrictions:\n  - id: R-1\n    issuer: OP\n    reason: isolated test\n    scope: 'cell:POLICY-CELL'\n    expires: '${activeTs}'\n`;
  // Replace on disk only after bind, before the real workNext invocation.
  const changingProgram = program.replace(
    "    const r = workNext('TC-1', {",
    "    require('node:fs').writeFileSync(process.env.TEST_POLICY, process.env.TEST_REPLACEMENT);\n    const r = workNext('TC-1', {",
  );
  expect(changingProgram).not.toBe(program);
  for (const [initial, replacement, expectedCode, expectedOwner] of [
    [blocked, empty, 3, null], [empty, blocked, 0, 'TC-1'],
  ] as const) {
    const root = mkdtempSync(join(tmpdir(), 'jud-policy-change-'));
    const policy = join(root, 'judging.yaml');
    try {
      writeFileSync(policy, initial);
      const child = Bun.spawnSync([process.execPath, '-e', changingProgram], {
        cwd: root,
        env: { HOME: root, TMPDIR: root, PATH: process.env.PATH ?? '', TEST_ROOT: root, TEST_POLICY: policy, TEST_REPLACEMENT: replacement },
        stdout: 'pipe', stderr: 'pipe',
      });
      expect({ exitCode: child.exitCode, stderr: child.stderr.toString() }).toEqual({ exitCode: 0, stderr: '' });
      const result = JSON.parse(child.stdout.toString().trim());
      expect(result).toMatchObject({ code: expectedCode, owner: expectedOwner });
      expect(result.version).toBe(new Bun.CryptoHasher('sha256').update(initial).digest('hex'));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
}, 30_000);
