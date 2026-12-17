// WIN-RUST-USER-PATH-EXPAND-SZ — `doctor --add rust` adds cargo bin to HKCU\Environment Path through the same door as Node
// (ensureWinUserPathDir): raw value in, REG_EXPAND_SZ out, existing %VAR% entries untouched, add only, WM_SETTINGCHANGE.
// The pre-fix SetEnvironmentVariable('Path', …, 'User') rewrite (REG_SZ · every %VAR% frozen) turns this scene red.
import assert from 'node:assert/strict';
import { Command } from 'commander';
import { registerDoctorCommand } from '../../../cli/doctor-cli.js';
import type { SimWorldScenario } from '../types.js';
import { windows } from './win-doctor-rust.js';

const bin = 'C:\\Users\\student\\.cargo\\bin';
const key = (entry: string) => entry.replace(/\\+$/, '').toLowerCase();

async function doctorAddRust(pc: ReturnType<typeof windows>) {
  const lines: string[] = [];
  let exit = 0;
  const program = new Command().exitOverride();
  registerDoctorCommand(program, {
    onboardingDeps: pc.rustHost.probe, onboardingFixRunner: pc.rustHost.run, onboardingAdminRunner: pc.rustHost.admin,
    out: { log: line => lines.push(line) }, setExitCode: code => { exit = code; },
  });
  await program.parseAsync(['doctor', '--add', 'rust', '--json'], { from: 'user' });
  return { exit, report: JSON.parse(lines.at(-1)!) as { status: string; firstFailure?: { id: string; reason: string } } };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-RUST-USER-PATH-EXPAND-SZ',
  title: 'doctor --add rust keeps the user PATH a REG_EXPAND_SZ value and only prepends cargo bin',
  async run(ctx) {
    // ① a real user PATH: REG_EXPAND_SZ with %USERPROFILE% / %LOCALAPPDATA% entries.
    const raw = '%USERPROFILE%\\bin;%LOCALAPPDATA%\\Programs\\tool;C:\\old';
    const pc = windows('clean');
    Object.assign(pc.registry, { raw, kind: 'ExpandString' });
    const first = await doctorAddRust(pc);
    assert.equal(first.exit, 0);
    assert.equal(first.report.status, 'ok');
    assert.equal(pc.registry.kind, 'ExpandString');
    assert.equal(pc.registry.raw, bin + ';' + raw);
    assert.equal(pc.registry.raw!.split(';').filter(e => key(e) === key(bin)).length, 1);
    assert.equal(pc.registry.writes, 1);
    assert.equal(pc.registry.broadcasts, 1);
    ctx.recorder.event('rust.user-path.add', { kind: pc.registry.kind, raw: pc.registry.raw, writes: pc.registry.writes });

    // ② re-run is idempotent: nothing to fix, no script, no write, no broadcast.
    const again = await doctorAddRust(pc);
    assert.equal(again.exit, 0);
    assert.equal(pc.user.length, 1);
    assert.deepEqual([pc.registry.raw, pc.registry.writes, pc.registry.broadcasts], [bin + ';' + raw, 1, 1]);

    // ③ an existing entry (raw %USERPROFILE% form · other case · trailing \) means zero writes even when the toolchain updates.
    const existing = windows('existing');
    const kept = 'C:\\old;%USERPROFILE%\\.Cargo\\Bin\\';
    Object.assign(existing.registry, { raw: kept, kind: 'ExpandString' });
    const update = await doctorAddRust(existing);
    assert.equal(update.exit, 0);
    assert.equal(existing.user.length, 1);
    assert.deepEqual([existing.registry.raw, existing.registry.kind, existing.registry.writes, existing.registry.broadcasts], [kept, 'ExpandString', 0, 0]);

    // ④ no Path value at all → created as REG_EXPAND_SZ holding only cargo bin.
    const empty = windows('clean');
    Object.assign(empty.registry, { raw: null });
    assert.equal((await doctorAddRust(empty)).exit, 0);
    assert.deepEqual([empty.registry.raw, empty.registry.kind, empty.registry.writes], [bin, 'ExpandString', 1]);

    // ⑥ must① — REG_SZ is never expanded by Windows: a literal %USERPROFILE%\.cargo\bin there is not cargo bin.
    //    Add cargo bin and keep the kind REG_SZ (preserve the person's value kind; only a missing value starts as ExpandString).
    const literal = windows('clean');
    const sz = '%USERPROFILE%\\.cargo\\bin;C:\\old';
    Object.assign(literal.registry, { raw: sz, kind: 'String' });
    assert.equal((await doctorAddRust(literal)).exit, 0);
    assert.deepEqual([literal.registry.raw, literal.registry.kind, literal.registry.writes, literal.registry.broadcasts], [bin + ';' + sz, 'String', 1, 1]);
    assert.equal((await doctorAddRust(literal)).exit, 0);
    assert.equal(literal.registry.writes, 1);

    // ⑦ must② — no HKCU\Environment key at all → the key and a REG_EXPAND_SZ Path are created.
    const keyless = windows('clean');
    Object.assign(keyless.registry, { keyExists: false, raw: null });
    assert.equal((await doctorAddRust(keyless)).exit, 0);
    assert.deepEqual([keyless.registry.keyExists, keyless.registry.raw, keyless.registry.kind, keyless.registry.writes], [true, bin, 'ExpandString', 1]);

    // ⑤ a write that fails is a failed path step, never a silent ok.
    const locked = windows('clean');
    const run = locked.rustHost.probe.run;
    locked.rustHost.probe.run = (cmd, args, env) => args.at(-1)?.includes("SetValue('Path'") ? { code: 1, stdout: '' } : run(cmd, args, env);
    const refused = await doctorAddRust(locked);
    assert.equal(refused.exit, 1);
    assert.equal(refused.report.firstFailure?.id, 'path');
    assert.equal(refused.report.firstFailure?.reason, 'path_failed');
    assert.deepEqual([locked.registry.raw, locked.registry.writes], ['C:\\old', 0]);
    ctx.recorder.event('rust.user-path.edges', { existingWrites: existing.registry.writes, created: empty.registry.raw, szKind: literal.registry.kind, keyCreated: keyless.registry.keyExists, refused: refused.report.firstFailure?.reason });
    return { ok: true };
  },
}];
