import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, win32, posix } from 'node:path';
import { parse } from 'yaml';
import { lockStage } from './windows-uv-lock.js';
import { loadShellProfilesPolicy } from './default-shell.js';
import { declaredPythonVersion, elanousVenvDir, managedPythonRoot, parseRequirements, REPO_ROOT, resolvePython, windowsVenvPython } from '../python/resolve-python.js';

export type WindowsPythonRun = (cmd: string, args: string[], env: NodeJS.ProcessEnv) => { code: number; stdout: string } | null;
type Host = { home: string; env: NodeJS.ProcessEnv; exists: (path: string) => boolean; run?: WindowsPythonRun; removeVenv?: typeof rmSync;
  /** Removes a `.venv-staging-*` (or a replaced `.venv-backup-*`) folder — injectable so a locked folder can be simulated. */
  removeStaging?: typeof rmSync;
  /** Moves a finished environment folder into place — injectable so a folder that is held for a moment can be simulated. */
  moveDir?: typeof renameSync };

const messages = {
  en: {
    cleanup: (dir: string) => `Delete the folder ${dir} and retry`,
    verify: 'Python environment verification failed',
    restored: 'Restored the previous environment',
    recover: 'Close Python, move any new venv aside, then rename this sibling folder to venv',
    stagingLeft: (names: string) => `could not remove this run's ${names} (a scanner or indexer may hold it) — delete it by hand later`,
    held: (dir: string, code: string) => `could not move ${dir} into place (${code}); another program may be holding it — wait a moment and retry`,
    backupLeft: (name: string) => `could not remove the replaced environment ${name} — delete it by hand when Python is closed`,
    downloadLeft: (name: string) => `could not remove the download folder ${name} — delete it by hand`,
    conflict: 'Move or remove the existing venv, then retry', missing: 'missing or unavailable', needs: 'managed venv required', packages: 'install required packages', clean: 'ready', retry: 'Check your connection and retry', pin: 'Restore .python-version' },
  ko: {
    cleanup: (dir: string) => `${dir} 폴더를 지우고 다시 실행`,
    verify: 'Python 환경 검증 실패',
    restored: '기존 환경을 복원했습니다',
    recover: 'Python을 종료하고 새 venv가 있으면 옮긴 뒤 같은 폴더의 다음 백업 이름을 venv로 변경하세요',
    stagingLeft: (names: string) => `이번 실행의 ${names} 를 지우지 못함(백신·인덱서가 잡고 있을 수 있음) — 나중에 직접 지우세요`,
    held: (dir: string, code: string) => `${dir} 를 제자리로 옮기지 못함 (${code}) · 다른 프로그램이 잡고 있을 수 있음 — 잠시 뒤 다시 실행`,
    backupLeft: (name: string) => `교체된 이전 환경 ${name} 를 지우지 못함 — Python 을 닫은 뒤 직접 지우세요`,
    downloadLeft: (name: string) => `다운로드 폴더 ${name} 를 지우지 못함 — 직접 지우세요`,
    conflict: '기존 venv를 옮기거나 지운 뒤 다시 실행', missing: '없거나 실행할 수 없음', needs: '관리형 venv 필요', packages: '필수 패키지 설치 필요', clean: '깨끗함', retry: '네트워크 확인 후 다시 실행', pin: '.python-version 복원 필요' },
};
export const pythonFixLine = 'eln doctor --fix --yes';

type Asset = { version: string; url: string; sha256: string };
/** `warning` = a leftover the repair could not remove (WIN-DOCTOR-FIX-ROW-ISOLATION) — never changes `ok`. */
type State = { ok: boolean; value: string; managed?: boolean; manual?: boolean; warning?: string };
type FreezeText = { extra: string; unknown?: string; failed: string; list: string };
type FreezePolicy = { log_prefix: string; en: FreezeText; ko: FreezeText };
const FALLBACK_FREEZE_POLICY: FreezePolicy = {
  log_prefix: 'venv-freeze-',
  en: {
    extra: 'extra packages {n} · list {path}',
    unknown: 'extra packages unknown ({reason}) · list {path}',
    failed: 'freeze failed · {reason}',
    list: 'list {path}',
  },
  ko: {
    extra: '추가 패키지 {n}개 · 목록 {path}',
    unknown: '추가 패키지 미상 ({reason}) · 목록 {path}',
    failed: 'freeze 실패 · {reason}',
    list: '기록 {path}',
  },
};
const PIP_OPTION_LINE = /^(?:-(?:i|f|c|r)|--(?:index-url|extra-index-url|find-links|trusted-host|no-index|no-binary|only-binary|prefer-binary|require-hashes|pre|constraint|requirement))(?:=|\s|$)/;

function freezePackageName(line: string): { kind: 'pkg'; name: string } | { kind: 'option' } | { kind: 'unknown' } {
  const direct = /^([A-Za-z0-9][A-Za-z0-9._-]*)/.exec(line);
  if (direct) return { kind: 'pkg', name: direct[1]! };
  const editableEgg = /^(?:-e|--editable)(?:=|\s+).*[#&]egg=([A-Za-z0-9][A-Za-z0-9._-]*)/i.exec(line);
  if (editableEgg) return { kind: 'pkg', name: editableEgg[1]! };
  if (PIP_OPTION_LINE.test(line)) return { kind: 'option' };
  return { kind: 'unknown' };
}
const STAGING_PREFIX = '.venv-staging-';
const STAGING_OWNER = '.elanous-staging-owner';
const STAGING_OWNER_CONTENT = 'elanous-windows-python-staging-v1';
// Windows Defender / the search indexer hold a fresh folder for a moment (EPERM · EBUSY): a few short retries, then give up and
// name it in the warning. Node retries only EBUSY/EMFILE/ENFILE/ENOTEMPTY/EPERM; total wait ≤ (1+2+3)·100 ms.
// Windows on ARM keeps python.exe held for a moment after it ran (x64 emulation), so moving the folder right after the check is
// refused: measured 24-57 ms after one run (3 of 5 tries, arm64 12-24, public 0.4.26), and the check runs it twice. x64: 0 of 5.
const MOVE_WAIT = { totalMs: 10_000, everyMs: 50 } as const; // 출처: 12-24 arm64 실기 — `doctor --fix` failed every time at this move
const CLEANUP_RETRY = { maxRetries: 3, retryDelay: 100 } as const; // 출처: #47716 arm64 실기 12-18 — staging rmSync EPERM 2회 재현
function policy(read = (file: string) => readFileSync(file, 'utf8')): { uv: Asset; install_timeout_ms: number; venv_freeze: FreezePolicy } {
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

const langOf = (env: NodeJS.ProcessEnv) => /^ko/i.test(env.LC_ALL || env.LANG || Intl.DateTimeFormat().resolvedOptions().locale) ? 'ko' : 'en';
const fill = (text: string, values: Record<string, string | number>) => text.replace(/\{(\w+)\}/g, (all, key: string) => key in values ? String(values[key]) : all);
const pipName = (name: string) => name.trim().toLowerCase().replace(/[-_.]+/g, '-');

/**
 * WIN-MANAGED-VENV-FREEZE-BEFORE-REPLACE — record the old venv's `pip freeze` before the venv is replaced.
 * Writes `<venv parent>/venv-freeze-<stamp>.txt` (a valid `pip install -r` file) and returns the one line for the person.
 * Fail-open: a failed freeze or log write never throws; the line (and the log when it can be written) carries the reason.
 */
export function freezeVenvBeforeReplace(opts: {
  venv: string; python: string; env: NodeJS.ProcessEnv; run?: WindowsPythonRun; now?: Date;
  readPolicy?: (file: string) => string; requirements?: string;
}): { line: string; log?: string; extra: string[]; ok: boolean } {
  const { venv, python, env, run = runWindows, now = new Date() } = opts;
  let conf: FreezePolicy = FALLBACK_FREEZE_POLICY;
  let reason: string | undefined;
  try {
    const parsed = policy(opts.readPolicy)?.venv_freeze;
    if (!parsed?.log_prefix || !parsed.en?.failed || !parsed.ko?.failed || !parsed.en?.extra || !parsed.ko?.extra || !parsed.en?.list || !parsed.ko?.list) {
      throw new Error('missing venv_freeze policy');
    }
    conf = parsed;
  } catch (error) {
    reason = `policy: ${(error instanceof Error ? error.message : String(error)).replace(/\s+/g, ' ').trim()}`;
  }
  const lang = langOf(env);
  const text = conf[lang];
  const path = venv.startsWith('/') ? posix : win32;
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const log = path.join(path.dirname(venv), `${conf.log_prefix}${stamp}.txt`);
  const head = [`# ${venv}`, `# ${python} -m pip freeze`, `# ${now.toISOString()}`];
  let lines: string[] = [];
  if (!reason) {
    try {
      const result = run(python, ['-m', 'pip', 'freeze'], env);
      if (!result) reason = `${python} not runnable`;
      else if (result.code !== 0) reason = `pip freeze exit ${result.code}`;
      else lines = result.stdout.split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith('#'));
    } catch (error) { reason = error instanceof Error ? error.message : String(error); }
  }
  let declared: Set<string> | undefined;
  let unknownReason: string | undefined;
  if (!reason) {
    try {
      declared = new Set(parseRequirements(readFileSync(opts.requirements ?? join(REPO_ROOT, 'requirements-python.txt'), 'utf8')).map(r => pipName(r.pip)));
      // pip itself is installed by the repair (`uv pip install … pip`), so it is not the person's package.
      declared.add('pip');
    } catch (error) {
      unknownReason = `requirements unreadable: ${error instanceof Error ? error.message : String(error)}`;
    }
  }
  const extra: string[] = [];
  let unparsed = 0;
  if (!reason && declared) {
    for (const line of lines) {
      const parsed = freezePackageName(line);
      if (parsed.kind === 'option') continue;
      if (parsed.kind === 'unknown') { unparsed++; continue; }
      if (!declared.has(pipName(parsed.name))) extra.push(parsed.name);
    }
    if (unparsed > 0) unknownReason = `${unparsed} unparsed freeze ${unparsed === 1 ? 'entry' : 'entries'}`;
  }
  const summaryComment = reason
    ? `# ${fill(conf.en.failed, { reason })}`
    : unknownReason
      ? `# extra (unknown: ${unknownReason}): ${extra.join(' ')}`
      : `# extra (${extra.length}): ${extra.join(' ')}`;
  const body = reason ? [...head, summaryComment] : [...head, ...lines, summaryComment];
  try {
    writeFileSync(log, body.join('\n') + '\n', { flag: 'wx' });
  } catch (error) {
    const why = `log ${log}: ${error instanceof Error ? error.message : String(error)}`;
    return { ok: false, extra, line: fill(text.failed, { reason: reason ? `${reason} · ${why}` : unknownReason ? `${unknownReason} · ${why}` : why }) };
  }
  const list = fill(text.list, { path: log });
  if (reason) return { ok: false, extra, log, line: `${fill(text.failed, { reason })} · ${list}` };
  if (unknownReason) {
    const tmpl = text.unknown ?? FALLBACK_FREEZE_POLICY[lang].unknown!;
    return { ok: false, extra: [], log, line: fill(tmpl, { reason: unknownReason, path: log }) };
  }
  return { ok: true, extra, log, line: fill(text.extra, { n: extra.length, path: log }) };
}

export function windowsPython(host: Host, readPolicy?: (file: string) => string) {
  const asset = policy(readPolicy).uv;
  const { home, env, exists, run = runWindows } = host;
  const lang = langOf(env);
  const msg = messages[lang];
  const pin = declaredPythonVersion();
  const venv = elanousVenvDir(env, home);
  const path = venv.startsWith('/') ? posix : win32;
  const python = windowsVenvPython(venv);
  const marker = (dir: string) => path.join(dir, '.elanous-managed');
  const stagingOwner = (dir: string) => path.join(path.dirname(dir), `${STAGING_OWNER}-${path.basename(dir)}`);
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

  const removeStaging = host.removeStaging ?? rmSync;
  /** Move a folder, waiting for a short hold to end. The last refusal is thrown as it is. */
  function moveDir(from: string, to: string) {
    const until = performance.now() + MOVE_WAIT.totalMs;
    for (;;) {
      try { (host.moveDir ?? renameSync)(from, to); return; }
      catch (e) {
        if (!/^(EPERM|EACCES|EBUSY)$/.test((e as NodeJS.ErrnoException)?.code ?? '') || performance.now() >= until) throw e;
        // Windows on ARM still holds the python.exe that just ran (24-57 ms measured); look again after a moment.
        Bun.sleepSync(MOVE_WAIT.everyMs);
      }
    }
  }
  /** Remove one leftover folder; a lock is a warning (its full path and cause), never an exception. */
  function cleanup(dir: string): string | undefined {
    try { removeStaging(dir, { recursive: true, force: true, ...CLEANUP_RETRY }); return undefined; }
    catch (e) { return `${dir} (${(e as NodeJS.ErrnoException)?.code ?? 'error'})`; }
  }
  function finishStage(stage: string, release: () => void, warnings: string[], hasOwner = true) {
    const kept = cleanup(stage);
    if (!kept && hasOwner) {
      try { unlinkSync(stagingOwner(stage)); }
      catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') warnings.push(stagingOwner(stage) + ' (' + (e as NodeJS.ErrnoException).code + ')'); }
    }
    release();
    if (kept) warnings.push(kept);
    else {
      try { unlinkSync(stage + '.lock'); }
      catch (e) { warnings.push(stage + '.lock (' + (e as NodeJS.ErrnoException).code + ')'); }
    }
  }

  function sweep(notes: string[]) {
    const parent = path.dirname(venv);
    try {
      for (const entry of readdirSync(parent, { withFileTypes: true })) {
        if (!entry.isDirectory() || !/^\.venv-staging-[a-zA-Z0-9_-]+$/.test(entry.name)) continue;
        const stage = path.join(parent, entry.name);
        try {
          if (!lstatSync(stage + '.lock').isFile()) continue;
          const release = lockStage(stage, false);
          if (release) {
            let owned = false;
            try {
              const owner = stagingOwner(stage);
              owned = lstatSync(owner).isFile() && readFileSync(owner, 'utf8') === STAGING_OWNER_CONTENT;
            } catch { /* Unknown ownership is not authority to delete. */ }
            if (!owned) { release(); notes.push(`Skipped staging with unverified ownership: ${stage}`); continue; }
            const kept: string[] = [];
            finishStage(stage, release, kept);
            if (kept.length) notes.push('Could not remove previous staging residue: ' + kept.join(', '));
          } else {
            notes.push(`Skipped locked previous staging residue: ${stage}`);
          }
        } catch { /* Another repair may have finished since enumeration. */ }
      }
    } catch { /* The parent may not exist yet. */ }
  }

  function repair(): State {
    const left: string[] = [];
    const notes: string[] = [];
    sweep(notes);
    const state = repairOnce(left, notes);
    const warning = [state.warning, ...notes, left.length ? msg.stagingLeft(left.join(', ')) : ''].filter(Boolean).join(' · ');
    return warning ? { ...state, warning } : state;
  }

  function repairOnce(left: string[], notes: string[]): State {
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
      // A locked download folder is left behind (a fresh one is made next time) — it must not turn into an exception.
      finally {
        const kept = temp ? cleanup(temp) : undefined;
        if (kept) notes.push(msg.downloadLeft(kept));
      }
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
    const stage = mkdtempSync(path.join(parent, STAGING_PREFIX));
    const release = lockStage(stage, true);
    if (!release) {
      const kept = cleanup(stage);
      if (kept) left.push(kept);
      return failed('uv staging lock');
    }
    const backup = path.join(parent, '.venv-backup-' + randomUUID());
    let hasOwner = false;
    try {
      try { writeFileSync(stagingOwner(stage), STAGING_OWNER_CONTENT, { flag: 'wx' }); hasOwner = true; }
      catch { return failed('uv staging ownership'); }
      if (!invoke('venv', '--relocatable', '--no-project', '--managed-python', '--python', pin, stage)) return failed('uv venv');
      if (!inspect(stage).managed) return failed('uv venv');
      writeFileSync(marker(stage), pin, { flag: 'wx' });
      const replace = exists(venv);
      if (replace && !exists(marker(venv))) return manual;
      // The old venv's packages are the person's to reinstall; record them before the folder goes away.
      const frozen = replace ? freezeVenvBeforeReplace({ venv, python, env, run, readPolicy, requirements }).line : undefined;
      const note = (state: State): State => frozen ? { ...state, value: `${state.value} · ${frozen}` } : state;
      if (replace) moveDir(venv, backup);
      let published = false;
      let result: State;
      try {
        moveDir(stage, venv);
        published = true;
        result = install();
      } catch (e) {
        const code = (e as NodeJS.ErrnoException)?.code ?? 'error';
        result = { ok: false, value: published ? step : `${step} · ${msg.held(stage, code)}` };
      }
      if (result.ok) {
        // The replaced environment is not swept later (a backup may be the person's way back) — say so instead of throwing.
        const kept = replace ? cleanup(backup) : undefined;
        return note(kept ? { ...result, warning: msg.backupLeft(kept) } : result);
      }
      try {
        if (published && !replace) writeFileSync(marker(venv), incomplete);
        if (published) (host.removeVenv ?? rmSync)(venv, { recursive: true, force: true });
        if (replace) moveDir(backup, venv);
      } catch {
        if (!replace) {
          // Recursive removal may have deleted the marker before hitting a locked file.
          try { writeFileSync(marker(venv), incomplete, { flag: 'wx' }); }
          catch { /* Marker survived or the folder is unwritable. Give the cleanup path either way. */ }
          return { ok: false, manual: true, value: `${step} · ${msg.cleanup(venv)}` };
        }
        return note({ ok: false, manual: true, value: `${step} · ${msg.recover} — ${backup}` });
      }
      return replace ? note({ ok: false, value: `${step} · ${msg.restored} — ${pythonFixLine}` }) : result;
    } finally {
      // A locked staging folder must not hide the result above (12-18 arm64: the EPERM thrown here stopped every later doctor line).
      finishStage(stage, release, left, hasOwner);
    }
  }
  return { inspect, repair, venv, pin, uvVersion: asset.version };
}
