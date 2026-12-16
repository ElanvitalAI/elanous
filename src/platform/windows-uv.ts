import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, win32, posix } from 'node:path';
import { parse } from 'yaml';
import { loadShellProfilesPolicy } from './default-shell.js';
import { declaredPythonVersion, elanousVenvDir, managedPythonRoot, parseRequirements, REPO_ROOT, resolvePython, windowsVenvPython } from '../python/resolve-python.js';

export type WindowsPythonRun = (cmd: string, args: string[], env: NodeJS.ProcessEnv) => { code: number; stdout: string } | null;
type Host = { home: string; env: NodeJS.ProcessEnv; exists: (path: string) => boolean; run?: WindowsPythonRun; removeVenv?: typeof rmSync };

const messages = {
  en: {
    cleanup: (dir: string) => `Delete the folder ${dir} and retry`,
    verify: 'Python environment verification failed',
    restored: 'Restored the previous environment',
    recover: 'Close Python, move any new venv aside, then rename this sibling folder to venv',
    conflict: 'Move or remove the existing venv, then retry', missing: 'missing or unavailable', needs: 'managed venv required', packages: 'install required packages', clean: 'ready', retry: 'Check your connection and retry', pin: 'Restore .python-version' },
  ko: {
    cleanup: (dir: string) => `${dir} 폴더를 지우고 다시 실행`,
    verify: 'Python 환경 검증 실패',
    restored: '기존 환경을 복원했습니다',
    recover: 'Python을 종료하고 새 venv가 있으면 옮긴 뒤 같은 폴더의 다음 백업 이름을 venv로 변경하세요',
    conflict: '기존 venv를 옮기거나 지운 뒤 다시 실행', missing: '없거나 실행할 수 없음', needs: '관리형 venv 필요', packages: '필수 패키지 설치 필요', clean: '깨끗함', retry: '네트워크 확인 후 다시 실행', pin: '.python-version 복원 필요' },
};
export const pythonFixLine = 'eln doctor --fix --yes';

type Asset = { version: string; url: string; sha256: string };
type State = { ok: boolean; value: string; managed?: boolean; manual?: boolean };
function policy(read = (file: string) => readFileSync(file, 'utf8')): { uv: Asset; install_timeout_ms: number } {
  return parse(read(join(REPO_ROOT, 'graphs/policies/desktop-win-native-fallback.yaml'))).desktop_win_native_fallback;
}

function runWindows(cmd: string, args: string[], env: NodeJS.ProcessEnv) {
  const timeout = Math.max(1, Number(policy().install_timeout_ms));
  const r = spawnSync(cmd, args, { env, encoding: 'utf8', windowsHide: true, timeout });
  return { code: r.status ?? 1, stdout: r.stdout ?? '' };
}

function expandUv(run: WindowsPythonRun, env: NodeJS.ProcessEnv, temp: string) {
  const { powershell, pwsh } = loadShellProfilesPolicy().profiles;
  const root = env.SystemRoot ?? env.SYSTEMROOT;
  const builtin = powershell.locations?.find(location => location.root === 'SystemRoot');
  const args = ['-NoProfile', '-NonInteractive', '-Command',
    'Expand-Archive -LiteralPath $env:UV_ZIP -DestinationPath $env:UV_DEST -ErrorAction Stop'];
  const candidates = [powershell.executable, pwsh.executable];
  // Machine PATH can omit Windows PowerShell even when the built-in exe is present.
  if (root && win32.isAbsolute(root) && builtin) candidates.unshift(win32.join(root, builtin.path));
  for (const [index, exe] of candidates.entries()) {
    // A failed Expand-Archive can leave files that block the next attempt.
    const dest = join(temp, `x${index + 1}`);
    mkdirSync(dest);
    if (run(exe, args, { ...env, UV_DEST: dest })?.code === 0) return join(dest, 'uv.exe');
    rmSync(dest, { recursive: true, force: true });
  }
  return undefined;
}

export function windowsPython(host: Host, readPolicy?: (file: string) => string) {
  const asset = policy(readPolicy).uv;
  const { home, env, exists, run = runWindows } = host;
  const lang = /^ko/i.test(env.LC_ALL || env.LANG || Intl.DateTimeFormat().resolvedOptions().locale) ? 'ko' : 'en';
  const msg = messages[lang];
  const pin = declaredPythonVersion();
  const venv = elanousVenvDir(env, home);
  const path = venv.startsWith('/') ? posix : win32;
  const python = windowsVenvPython(venv);
  const marker = (dir: string) => path.join(dir, '.elanous-managed');
  const incomplete = 'cleanup-pending';
  const conflict = () => exists(venv) && !exists(marker(venv));
  const manual = { ok: false, manual: true, value: `${venv} · ${msg.conflict} — ${pythonFixLine}` };
  const root = managedPythonRoot(env, home);
  const requirements = join(REPO_ROOT, 'requirements-python.txt');

  function inspect(dir = venv): State {
    if (dir === venv && conflict()) return manual;
    // Partial removal can leave a runnable interpreter in a broken environment.
    if (dir === venv && exists(marker(dir))) {
      try {
        if (readFileSync(marker(dir), 'utf8') === incomplete) return { ok: false, value: msg.needs };
      } catch { return manual; }
    }
    const python = windowsVenvPython(dir);
    const version = exists(python) ? run(python, ['--version'], env) : null;
    const actual = version?.code === 0 ? /^Python (\d+\.\d+\.\d+)$/.exec(version.stdout.trim())?.[1] : undefined;
    if (pin && actual === pin) {
      // Check provenance as well as version. A system-based venv can have the same patch.
      const modules = parseRequirements(readFileSync(requirements, 'utf8')).map(r => r.module);
      const probe = [
        'import sys, pathlib, importlib.util as u',
        'if sys.prefix == sys.base_prefix: sys.exit(1)',
        'print(pathlib.Path(sys.base_prefix).parent)',
        'sys.exit(0 if all(u.find_spec(m) for m in sys.argv[1:]) else 1)',
      ].join('\n');
      const result = run(python, ['-I', '-X', 'utf8', '-c', probe, 'pip', ...modules], env);
      if (result?.stdout.trim() && win32.relative(root, result.stdout.trim()) === '') {
        const ok = result.code === 0;
        return { ok, managed: true, value: `Python ${pin} · elanous venv · ${ok ? msg.clean : msg.packages}` };
      }
    }
    return { ok: false, value: pin ? `${actual ? 'Python ' + actual : msg.missing} · ${msg.needs} (Python ${pin})` : msg.pin };
  }

  function repair(): State {
    const before = inspect();
    if (before.manual || before.ok || !pin) return before;
    const bin = path.join(root, '..', 'uv', asset.version);
    const uv = path.join(bin, 'uv.exe');
    const child = { ...env, UV_PYTHON_INSTALL_DIR: root };
    const failed = (step: string) => ({ ok: false, value: `${step} · ${msg.retry} — ${pythonFixLine}` });
    function validUv() {
      if (!exists(uv)) return false;
      const result = run(uv, ['--version'], child);
      return result?.code === 0 && /^uv\s+(\S+)/.exec(result.stdout.trim())?.[1] === asset.version;
    }
    if (!validUv()) {
      let temp: string | undefined;
      try {
        mkdirSync(bin, { recursive: true });
        rmSync(uv, { force: true });
        temp = mkdtempSync(path.join(bin, '.download-'));
        const zip = path.join(temp, 'uv.zip');
        if (run('curl.exe', ['-q', '-fsSL', '--proto', '=https', '-o', zip, asset.url], child)?.code !== 0) return failed('uv.zip');
        if (createHash('sha256').update(readFileSync(zip)).digest('hex') !== asset.sha256) return failed('uv.zip SHA-256');
        const extracted = expandUv(run, { ...child, UV_ZIP: zip }, temp);
        if (!extracted) return failed('uv.zip');
        renameSync(extracted, uv);
        if (!validUv()) {
          rmSync(uv, { force: true });
          return failed('uv.exe');
        }
      } catch { return failed('uv.exe'); }
      finally { if (temp) rmSync(temp, { recursive: true, force: true }); }
    }
    const invoke = (...args: string[]) => run(uv, [...args, '--no-config'], child)?.code === 0;
    let step = 'uv venv';
    const install = (): State => {
      const target = resolvePython({ env, home, exists, platform: 'win32', managedOnly: true, declared: pin });
      if (target?.path !== python || !inspect().managed) return failed(step);
      step = 'uv pip install';
      if (!invoke('pip', 'install', '--python', python, '-r', requirements, 'pip')) return failed(step);
      step = msg.verify;
      const result = inspect();
      return result.managed && result.ok ? result : { ok: false, value: step };
    };
    if (before.managed) return install();

    if (!invoke('python', 'install', pin, '--no-bin', '--no-registry')) return failed('uv python install');
    const parent = path.dirname(venv);
    const stage = mkdtempSync(path.join(parent, '.venv-staging-'));
    const backup = path.join(parent, '.venv-backup-' + randomUUID());
    try {
      if (!invoke('venv', '--relocatable', '--no-project', '--managed-python', '--python', pin, stage)) return failed('uv venv');
      if (!inspect(stage).managed) return failed('uv venv');
      writeFileSync(marker(stage), pin, { flag: 'wx' });
      const replace = exists(venv);
      if (replace && !exists(marker(venv))) return manual;
      if (replace) renameSync(venv, backup);
      let published = false;
      let result: State;
      try {
        renameSync(stage, venv);
        published = true;
        result = install();
      } catch {
        result = { ok: false, value: step };
      }
      if (result.ok) {
        if (replace) rmSync(backup, { recursive: true, force: true });
        return result;
      }
      try {
        if (published && !replace) writeFileSync(marker(venv), incomplete);
        if (published) (host.removeVenv ?? rmSync)(venv, { recursive: true, force: true });
        if (replace) renameSync(backup, venv);
      } catch {
        if (!replace) {
          // Recursive removal may have deleted the marker before hitting a locked file.
          try { writeFileSync(marker(venv), incomplete, { flag: 'wx' }); }
          catch { /* Marker survived or the folder is unwritable. Give the cleanup path either way. */ }
          return { ok: false, manual: true, value: `${step} · ${msg.cleanup(venv)}` };
        }
        return { ok: false, manual: true, value: `${step} · ${msg.recover} — ${path.basename(backup)}` };
      }
      return replace ? { ok: false, value: `${step} · ${msg.restored} — ${pythonFixLine}` } : result;
    } finally { rmSync(stage, { recursive: true, force: true }); }
  }
  return { inspect, repair, venv, pin, uvVersion: asset.version };
}
