// ELAN-SIM-SCENE-SUP-AUDIT-FALSE-NORMAL — a sup-audit-kpi.yaml change runs the fleet-audit scenes in the policy-change gate:
//   · shipped policy → SUP-AUDIT-FALSE-NORMAL GREEN · the 12-12 TC unanswered-mail scene stays a known defect (non-blocking · exit 0)
//   · regression (primary_breach.sick_after_min raised so «busy but red» buys «정상» again — the pre-#45351 verdict) → gate RED
//   · a broken policy (a required section gone) → error · exit 2, never a pass
import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runPolicyChangeGate } from '../policy-change-gate.js';
import { REPO_ROOT } from '../policy.js';

setDefaultTimeout(60_000); // 출처: one pure audit pass per scene — well under a second; headroom for a loaded host
const ACCT = 'graphs/policies/sup-audit-kpi.yaml';
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function checkout(edit?: (text: string) => string): string {
  const root = mkdtempSync(join(tmpdir(), 'fleet-audit-gate-')); dirs.push(root);
  for (const p of ['graphs/policies', 'graphs/loop-agents', 'graphs/triggers/supervisor-auditor-agent.yaml', 'src/ux-sim/elan-sim/scenes/fleet-audit']) cpSync(join(REPO_ROOT, p), join(root, p), { recursive: true });
  if (edit) {
    const file = join(root, ACCT); const before = readFileSync(file, 'utf8'); const after = edit(before);
    if (after === before) throw new Error('the regression edit did not apply — the shipped policy changed shape; update this test');
    writeFileSync(file, after);
  }
  return root;
}
const verdicts = (g: Awaited<ReturnType<typeof runPolicyChangeGate>>) => g.results.map(r => [r.receipt?.scene, r.receipt?.verdict]);

test('shipped policy: SUP-AUDIT-FALSE-NORMAL GREEN · the unanswered-mail scene is a known defect (non-blocking)', async () => {
  const g = await runPolicyChangeGate([ACCT], checkout());
  // the unanswered-mail scene is known-defect until SUP-AUDIT-UNANSWERED-MAIL-FACT lands, then pass (its mark dropped) — both honest
  expect({ exitCode: g.exitCode, warnings: g.warnings, scenes: verdicts(g) }).toEqual({
    exitCode: 0, warnings: [],
    scenes: [['SUP-AUDIT-FALSE-NORMAL-UNANSWERED-MAIL', expect.stringMatching(/^(known-defect|pass)$/u)], ['SUP-AUDIT-FALSE-NORMAL', 'pass']],
  });
  const kd = g.results[0]!.receipt!;
  if (kd.verdict === 'known-defect') {
    expect(kd.knownDefect?.cell).toBe('SUP-AUDIT-UNANSWERED-MAIL-FACT');
    expect(kd.warnings.join(' ')).toContain('미답 우편 58');
  }
});

test('regression: «busy but red» no longer sick (sick_after_min raised) → gate RED on brd-busy-red', async () => {
  const g = await runPolicyChangeGate([ACCT], checkout(t => t.replace(/^( {2}sick_after_min: )\d+/mu, '$1100000')));
  expect(g.exitCode).toBe(1);
  const main = g.results.find(r => r.receipt?.scene === 'SUP-AUDIT-FALSE-NORMAL')!.receipt!;
  expect(main.verdict).toBe('fail');
  expect(main.expect.filter(e => !e.pass).map(e => e.expect.row)).toEqual(['brd-busy-red']);
});

test('a broken policy is an error (exit 2), never a pass', async () => {
  const g = await runPolicyChangeGate([ACCT], checkout(t => t.replace(/^primary_breach:\n(?: .*\n)+/mu, '')));
  expect(g.exitCode).toBe(2);
  expect(g.results.every(r => r.receipt?.verdict === 'error')).toBe(true);
});
