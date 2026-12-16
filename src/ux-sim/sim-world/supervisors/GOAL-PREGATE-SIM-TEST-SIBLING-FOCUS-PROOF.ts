// Exercise the shipped pregate script in isolated git repositories, not a copy of its selector.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { buildPregateLightScript } from '../../../kit/gate-desk/live.js';
import type { SimWorldScenario } from '../types.js';

type Payload = { failure: string | null; focused: string[]; steps: {name: string; exit: number}[] };
function runCase(sibling: boolean, changedTest: boolean): Payload {
  const root = mkdtempSync(join(tmpdir(), 'sim-sibling-focus-'));
  try {
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'pipe', encoding: 'utf8' }).trim();
    const put = (file: string, text: string) => { mkdirSync(dirname(join(root, file)), { recursive: true }); writeFileSync(join(root, file), text); };
    git('init', '-qb', 'main'); git('config', 'user.name', 'Sim'); git('config', 'user.email', 'sim@example.invalid');
    put('package.json', '{"private":true}');
    if (sibling) put('src/example.sim.test.ts', "import { test, expect } from 'bun:test'; test('sibling', () => expect(1).toBe(1));\n");
    git('add', '-A'); git('commit', '-qm', 'base'); git('update-ref', 'refs/remotes/origin/main', git('rev-parse', 'HEAD'));
    put('src/example.ts', 'export const value = 1;\n');
    if (changedTest) put('src/example.sim.test.ts', "import { test, expect } from 'bun:test'; test('changed', () => expect(1).toBe(1));\n");
    git('add', '-A'); git('commit', '-qm', 'change');
    let out = ''; try { out = execFileSync(process.execPath, ['-e', buildPregateLightScript(null)], { cwd: root, encoding: 'utf8', stdio: 'pipe' }); } catch (e) { out = String((e as { stdout?: string }).stdout ?? ''); }
    const match = /__GATE_DESK_PREGATE_BEGIN__\r?\n(.+)\r?\n__GATE_DESK_PREGATE_END__/u.exec(out);
    if (!match) throw new Error(`missing pregate receipt: ${out}`);
    return JSON.parse(match[1]) as Payload;
  } finally { rmSync(root, { recursive: true, force: true }); }
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-PREGATE-SIM-TEST-SIBLING-FOCUS-PROOF',
  title: 'Pregate selects existing sim.test sibling, fails closed without it and deduplicates',
  async run(ctx) {
    const sibling = runCase(true, false), missing = runCase(false, false), duplicate = runCase(true, true);
    ctx.recorder.event('E1', { sibling, missing, duplicate });
    const selected = (p: Payload) => JSON.stringify(p.focused) === JSON.stringify(['src/example.sim.test.ts']) && p.steps.some(s => s.name === 'focused' && s.exit === 0);
    if (!selected(sibling) || !selected(duplicate) || missing.failure !== 'no-focused-stage' || missing.focused.length !== 0) return { ok: false, reason: 'E1 sibling selection / missing / dedup', diff: JSON.stringify({ sibling, missing, duplicate }) };
    return { ok: true };
  },
}];