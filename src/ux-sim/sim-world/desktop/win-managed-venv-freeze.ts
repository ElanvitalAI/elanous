import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import assert from 'node:assert/strict';
import { applyDoctorFixes, type DoctorFixDeps } from '../../../cli/doctor-fix.js';
import { declaredPythonVersion } from '../../../python/resolve-python.js';
import { freezeVenvBeforeReplace, type WindowsPythonRun } from '../../../platform/windows-uv.js';
import type { SimWorldScenario } from '../types.js';

// The old venv: three declared packages plus two the person installed (my-notebook-tool, matplotlib).
const FREEZE = 'requests==2.32.3\r\npandas==2.2.3\r\nnumpy==2.2.6\r\nmy-notebook-tool==0.4.1\r\nMatplotlib==3.9.2\r\n';
const EXTRA = ['my-notebook-tool', 'Matplotlib'];

function logs(dir: string) {
  return readdirSync(dir).filter(name => name.startsWith('venv-freeze-')).map(name => join(dir, name));
}

/** Windows: doctor --fix replaces an older managed venv (renameSync(venv, backup) in windows-uv repair). */
function windows(freezeFails: boolean, lang: 'en' | 'ko') {
  const home = mkdtempSync(join(tmpdir(), 'venv-freeze-win-'));
  try {
    const pin = declaredPythonVersion();
    assert.ok(pin, '.python-version pin');
    const root = join(home, '.local', 'share', 'elanous', 'python');
    const venv = join(root, 'venv');
    const python = join(venv, 'Scripts', 'python.exe');
    const uv = join(root, 'uv', '0.12.18', 'uv.exe');
    mkdirSync(dirname(uv), { recursive: true });
    writeFileSync(uv, 'uv fixture');
    // An existing managed venv on an older Python: the repair stages a new one and swaps it in.
    mkdirSync(dirname(python), { recursive: true });
    writeFileSync(join(venv, '.elanous-managed'), '3.11.9');
    writeFileSync(python, 'old');
    const env = { PATH: 'C:\\Windows', LANG: lang } as NodeJS.ProcessEnv;
    let packages = false;
    const freezes: string[] = [];
    const run: WindowsPythonRun = (cmd, args) => {
      if (cmd.endsWith('python.exe') && existsSync(cmd)) {
        const old = readFileSync(cmd, 'utf8') === 'old';
        if (args[0] === '--version') return { code: 0, stdout: `Python ${old ? '3.11.9' : pin}\r\n` };
        if (args[0] === '-m' && args[1] === 'pip' && args[2] === 'freeze') {
          assert.ok(old, 'freeze must read the old venv, before it is renamed away');
          freezes.push(cmd);
          return freezeFails ? { code: 1, stdout: '' } : { code: 0, stdout: FREEZE };
        }
        assert.deepEqual(args.slice(0, 4), ['-I', '-X', 'utf8', '-c']);
        return { code: packages ? 0 : 1, stdout: join(root, 'cpython') + '\r\n' };
      }
      assert.equal(cmd, uv);
      if (args[0] === '--version') return { code: 0, stdout: 'uv 0.12.18' };
      if (args[0] === 'venv') {
        const stage = args.at(-2)!;
        mkdirSync(join(stage, 'Scripts'), { recursive: true });
        writeFileSync(join(stage, 'Scripts', 'python.exe'), 'managed');
      } else if (args[0] === 'pip') packages = true;
      return { code: 0, stdout: '' };
    };
    const fixes: DoctorFixDeps = { env, home, exists: p => existsSync(p), readdir: () => [], keyNames: [], runWindowsPython: run,
      readiness: { platform: 'win32', pythonEnv: { status: 'fixable', evidence: 'python 3.11' } } };
    const result = applyDoctorFixes(fixes, true, new Set(['python-managed']));
    const item = result.items.find(i => i.id === 'python-managed');
    // The replacement goes through either way: the freeze is information, never a gate.
    assert.equal(item?.result, 'fixed', item?.reason);
    assert.equal(readFileSync(python, 'utf8'), 'managed');
    assert.deepEqual(freezes, [python]);
    const [log, ...more] = logs(root);
    assert.ok(log && !more.length, 'one freeze log next to the venv');
    const text = readFileSync(log, 'utf8');
    if (freezeFails) {
      assert.match(text, /freeze failed · pip freeze exit 1/);
      assert.match(item!.reason!, lang === 'ko' ? /freeze 실패 · pip freeze exit 1 · 기록 / : /freeze failed · pip freeze exit 1 · list /);
    } else {
      for (const line of FREEZE.trim().split('\r\n')) assert.ok(text.includes(line), `log keeps ${line}`);
      assert.match(text, new RegExp(`# extra \\(2\\): ${EXTRA.join(' ')}`));
      assert.ok(item!.reason!.endsWith(lang === 'ko' ? `추가 패키지 2개 · 목록 ${log}` : `extra packages 2 · list ${log}`), item!.reason);
    }
    return { reason: item!.reason!.replaceAll(home, '~'), log: text.split('\n').filter(l => !l.startsWith('# ')).length };
  } finally { rmSync(home, { recursive: true, force: true }); }
}

/** Additional real doctor paths: three extras, no extras, absent venv, and an unrunnable old Python. */
function windowsEdges(mode: 'three' | 'zero' | 'absent' | 'broken') {
  const home = mkdtempSync(join(tmpdir(), 'venv-freeze-edges-'));
  try {
    const pin = declaredPythonVersion();
    assert.ok(pin, '.python-version pin');
    const root = join(home, '.local', 'share', 'elanous', 'python');
    const venv = join(root, 'venv');
    const python = join(venv, 'Scripts', 'python.exe');
    const uv = join(root, 'uv', '0.12.18', 'uv.exe');
    mkdirSync(dirname(uv), { recursive: true });
    writeFileSync(uv, 'uv fixture');
    if (mode !== 'absent') {
      mkdirSync(dirname(python), { recursive: true });
      writeFileSync(join(venv, '.elanous-managed'), '3.11.9');
      writeFileSync(python, 'old');
    }
    const sentinel = 'ENV_SECRET_SENTINEL_9824_DO_NOT_LOG';
    const env = { PATH: 'C:\\Windows', LANG: 'en', SCENE_SECRET: sentinel } as NodeJS.ProcessEnv;
    const declared = 'requests==2.32.3\r\npandas==2.2.3\r\nnumpy==2.2.6\r\n';
    const freeze = mode === 'three' ? FREEZE + 'custom-third-addon==1.0.0\r\n' : declared;
    let packages = false;
    const freezes: string[] = [];
    const run: WindowsPythonRun = (cmd, args, childEnv) => {
      if (cmd.endsWith('python.exe') && existsSync(cmd)) {
        const old = readFileSync(cmd, 'utf8') === 'old';
        if (args[0] === '--version') return old && mode === 'broken' ? null : { code: 0, stdout: `Python ${old ? '3.11.9' : pin}\r\n` };
        if (args[0] === '-m' && args[1] === 'pip' && args[2] === 'freeze') {
          assert.ok(old, 'freeze must run before replacing the old venv');
          assert.equal(childEnv.SCENE_SECRET, sentinel);
          freezes.push(cmd);
          return mode === 'broken' ? null : { code: 0, stdout: freeze };
        }
        assert.deepEqual(args.slice(0, 4), ['-I', '-X', 'utf8', '-c']);
        return { code: packages ? 0 : 1, stdout: join(root, 'cpython') + '\r\n' };
      }
      assert.equal(cmd, uv);
      if (args[0] === '--version') return { code: 0, stdout: 'uv 0.12.18' };
      if (args[0] === 'venv') {
        const stage = args.at(-2)!;
        mkdirSync(join(stage, 'Scripts'), { recursive: true });
        writeFileSync(join(stage, 'Scripts', 'python.exe'), 'managed');
      } else if (args[0] === 'pip') packages = true;
      return { code: 0, stdout: '' };
    };
    const fixes: DoctorFixDeps = { env, home, exists: p => existsSync(p), readdir: () => [], keyNames: [], runWindowsPython: run,
      readiness: { platform: 'win32', pythonEnv: { status: 'fixable', evidence: 'python 3.11' } } };
    const item = applyDoctorFixes(fixes, true, new Set(['python-managed'])).items.find(i => i.id === 'python-managed');
    assert.equal(item?.result, 'fixed', item?.reason);
    assert.equal(readFileSync(python, 'utf8'), 'managed');
    const found = logs(root);
    if (mode === 'absent') {
      assert.deepEqual(freezes, []);
      assert.deepEqual(found, [], 'no old venv means no freeze log');
      assert.doesNotMatch(item!.reason!, /freeze|extra packages| · list /i);
    } else {
      assert.deepEqual(freezes, [python]);
      assert.equal(found.length, 1, 'replacement writes one freeze log');
      const log = found[0]!;
      const text = readFileSync(log, 'utf8');
      assert.ok(!text.includes(sentinel), 'freeze log must not contain environment secret');
      if (mode === 'broken') {
        assert.ok(item!.reason!.endsWith(`freeze failed · ${python} not runnable · list ${log}`), item!.reason);
      } else {
        for (const line of freeze.trim().split('\r\n')) assert.ok(text.includes(line), `log keeps ${line}`);
        const count = mode === 'three' ? 3 : 0;
        assert.match(text, new RegExp(`# extra \\(${count}\\):`));
        assert.ok(item!.reason!.endsWith(`extra packages ${count} · list ${log}`), item!.reason);
      }
    }
    return item!.reason!.replaceAll(home, '~');
  } finally { rmSync(home, { recursive: true, force: true }); }
}

/** Linux: python-managed reinstalls the base Python and `python setup` recreates the venv. Same record, same line. */
function linux() {
  const home = mkdtempSync(join(tmpdir(), 'venv-freeze-linux-'));
  try {
    const root = join(home, '.local', 'share', 'elanous', 'python');
    const python = join(root, 'venv', 'bin', 'python');
    mkdirSync(dirname(python), { recursive: true });
    writeFileSync(python, 'old');
    let setup = false;
    const run: WindowsPythonRun = (cmd, args) => {
      assert.equal(cmd, python);
      assert.ok(!setup, 'freeze runs before python setup recreates the venv');
      assert.deepEqual(args, ['-m', 'pip', 'freeze']);
      return { code: 0, stdout: FREEZE.replaceAll('\r\n', '\n') };
    };
    const fixes: DoctorFixDeps = { env: { LANG: 'en' } as NodeJS.ProcessEnv, home, exists: p => existsSync(p), readdir: () => [], keyNames: [],
      arch: 'x64', runWindowsPython: run, installManagedPython: () => ({ python: '/managed/python3.12', detail: 'python 3.12 (uv)' }),
      pythonSetup: () => { setup = true; return 0; }, recheckPythonEnv: () => 'ok',
      readiness: { platform: 'linux', distro: 'unknown', pythonEnv: { status: 'manual', evidence: 'python 3.6 is older than the minimum 3.9' } } };
    const item = applyDoctorFixes(fixes, true, new Set(['python-managed'])).items.find(i => i.id === 'python-managed');
    assert.equal(item?.result, 'fixed', item?.reason);
    assert.ok(setup);
    const [log] = logs(root);
    assert.ok(log, 'linux freeze log');
    assert.ok(item!.reason!.endsWith(`extra packages 2 · list ${log}`), item!.reason);
    return item!.reason!.replaceAll(home, '~');
  } finally { rmSync(home, { recursive: true, force: true }); }
}

/** macOS has no managed-venv replacement in doctor --fix; the record itself is the same function on a POSIX venv. */
function darwin() {
  const home = mkdtempSync(join(tmpdir(), 'venv-freeze-mac-'));
  try {
    const venv = join(home, 'Library', 'elanous', 'python', 'venv');
    mkdirSync(venv, { recursive: true });
    const out = freezeVenvBeforeReplace({ venv, python: join(venv, 'bin', 'python'), env: { LANG: 'en' } as NodeJS.ProcessEnv,
      run: () => { throw new Error('spawn EACCES'); } });
    assert.equal(out.ok, false);
    assert.match(out.line, /^freeze failed · spawn EACCES · list /);
    assert.match(readFileSync(out.log!, 'utf8'), /spawn EACCES/);
    return out.line.replaceAll(home, '~');
  } finally { rmSync(home, { recursive: true, force: true }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-MANAGED-VENV-FREEZE-BEFORE-REPLACE',
  title: 'doctor --fix records the old managed venv packages (pip freeze) before replacing it and names the extras',
  async run(ctx) {
    ctx.recorder.event('doctor.venv-freeze', {
      windows: windows(false, 'en'),
      windowsKo: windows(false, 'ko'),
      windowsFreezeFails: windows(true, 'en'),
      windowsFreezeFailsKo: windows(true, 'ko'),
      threeExtras: windowsEdges('three'),
      zeroExtras: windowsEdges('zero'),
      noVenv: windowsEdges('absent'),
      brokenPython: windowsEdges('broken'),
      linux: linux(),
      darwin: darwin(),
    });
    return { ok: true };
  },
}];
