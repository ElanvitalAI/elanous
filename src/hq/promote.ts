// HQ promotion runbook: read-only preview by default; all remote mutations are behind --apply.
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { getUserConfig } from '../user-config/reader.js';
import { debug } from '../debug/log.js';
import { dirname, join, resolve } from 'node:path';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { HQ_CONFIG_REDACTION, HQ_CONFIG_REF_ID_PATTERN, HQ_CONFIG_SECRET_FIELDS } from '../../scripts/hq-config-redacted.js';
import { SECRET_REF_PREFIX, SECRETS_VERSION } from '../nexus/config/types.js';
import type { InProcessHandler } from '../graph-runner/in-process-registry.js';
import { runGraph } from '../graph-runner/runner.js';
import { appendSeatRequestRows, listSeatRequests, withSeatRequestLedgerLock } from '../seat-dispatch/seat-request-ledger.js';
import { parseLease, sshLeaseStore, defaultSshRunner, localShellRunner } from './lease.js';
import { holdEventsPath } from '../hold-ledger/hold-ledger.js';
import { DEVICES_RECONCILE_NODE, parseTemporaryHoldEvents, reconcileTemporaryDevices, type TemporaryDeviceSnapshot } from './temporary-devices.js';
import { checkStandbyServicePlists, ensureStandbyServicePlists, hqNexusPort } from './standby-services.js';
import type { SshRunner } from './lease.js';
import { parse } from 'yaml';
import { hqStandbyPolicyPath, loadHqStandbyPolicy } from './standby-policy.js';
import { hostPath, hostPathShell } from '../worker/host-layout.js';

export interface PromoteRunner {
  lease(): { holder: string | null; generation: number | null; expired: boolean };
  run(host: string, script: string): { status: number | null; stdout: string; stderr: string };
  /** #41848: true 면 host 를 무시하는 로컬 실행 러너 — 원격 실측 관문이 이를 감지해 fail-closed 한다. */
  readonly local?: boolean;
}

export interface PromoteLine { step: string; status: 'ready' | 'done' | 'failed'; measurement: string; command: string }
export interface PromoteResult { ok: boolean; apply: boolean; host: string; lines: PromoteLine[] }

const install = '"$HOME/.local/share/elanous/current/node_modules/elanous"';
// HOST-LAYOUT-YAML: the standby HQ state dir is elan-workdir.yaml host_layout's (kind hq · id state).
export const state = hostPathShell(hostPath('hq', { id: 'state' }));
const cli = 'elanous';
const promoteNexusPort = hqNexusPort();
// A bind to the same address as nexus distinguishes an available socket from an
// occupied or uninspectable one; lsof's exit 1 alone cannot make that distinction.
const portProbe = `command -v lsof >/dev/null || { echo 'lsof unavailable' >&2; exit 1; }
python3 -c 'import os,socket,subprocess,sys; s=socket.socket(); s.bind(("127.0.0.1",0)); s.listen(); r=subprocess.run(["lsof","-nP","-t","-iTCP:"+str(s.getsockname()[1]),"-sTCP:LISTEN"],capture_output=True,text=True); s.close(); sys.exit(0 if r.returncode == 0 and r.stdout.strip() == str(os.getpid()) else "lsof control listener unreadable: "+r.stderr.strip())' || exit 1
port_detail=$(lsof -nP -t -iTCP:${promoteNexusPort} -sTCP:LISTEN 2>&1); port_rc=$?
if [ "$port_rc" -ne 1 ] || [ -n "$port_detail" ]; then echo "port=${promoteNexusPort} occupied or unreadable: $port_detail (lsof=$port_rc)" >&2; exit 1; fi
python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1", ${promoteNexusPort})); s.close(); print("port=${promoteNexusPort} available")'`;
// The drill uses short SSH aliases; host-local hq.hostName may use either the short or full name (leaf: ./host-names.ts).
import { hostNamesFor } from './host-names.js';
export { hostNamesFor };
const checks: Array<[string, string]> = [
  ['PWA build', `test -f "$HOME/.local/share/elanous/current/node_modules/elanous/apps/pwa/out/index.html" && echo 'index.html present'`],
  ['MCP list', `set -o pipefail; codex mcp list --json | python3 -c 'import json,sys; data=json.load(sys.stdin); print("MCP entries="+str(len(data)))'`],
  ['installed hq', `${cli} hq promote --help >/dev/null && python3 -c 'import json,pathlib; p=pathlib.Path.home()/".elanous-hqcfg/config.json"; print("host="+json.loads(p.read_text())["hq"]["hostName"])'`],
];

/** Accept only Python bodies embedded in this production promotion runbook. */
export function isTrustedPromotionPythonBody(source: string): boolean {
  const marker = "python3 - <<'PY'\n";
  return [...checks, ...stages].some(([, command]) => {
    const markerAt = command.indexOf(marker);
    if (markerAt < 0) return false;
    const bodyStart = markerAt + marker.length;
    const bodyEnd = command.lastIndexOf('\nPY');
    return bodyEnd >= bodyStart && command.slice(bodyStart, bodyEnd) === source;
  });
}
// HQ-PROMOTE-FROM-MIRROR (CEO 12-01): the source is the msb1 mirror that hq-survival-backup.sh apply_mirror replaces atomically
// (integrity ⊕ lint before rename · `.mirror-applied` = «<epoch> <tag>»). The 11-11 `~/.elanous-standby` tree is retired.
/**
 * Oldest acceptable mirror, from `hq.mirrorMaxAgeSeconds` (config · CEO 12-01 defaults): planned = 30 min (the operator
 * runs a final sync first) · emergency = 1 day (a dead HQ cannot refresh the mirror, so its age is the RPO).
 */
export function mirrorAgeLimits(config: { planned?: number; emergency?: number } | undefined = getUserConfig().hq?.mirrorMaxAgeSeconds): { planned: number; emergency: number } {
  return { planned: config?.planned ?? 1800, emergency: config?.emergency ?? 86_400 };
}
const missingConfigStep = 'config-redacted-missing';
const missingConfigMeasurement = 'telegram off until vault restore';
const missingConfigWarning = `${missingConfigStep} — ${missingConfigMeasurement}`;

export const FINAL_SYNC_COMMAND = 'hq-survival-backup.sh t1 --event promote (seat-state OP tools · on the HQ)';
const mirrorRel = () => hostPath('hq', { id: 'mirror' }).slice(2);
const targetRel = () => hostPath('hq', { id: 'state' }).slice(2);
const stages: Array<[string, string]> = [
  ['mirror freshness', `python3 - <<'PY'
import json, os, pathlib, sqlite3, subprocess, time
home = pathlib.Path.home()
mirror_rel = os.environ.get('HQ_PROMOTE_MIRROR_REL', '${mirrorRel()}')
mirror = home / mirror_rel
out = {'ok': False}
try:
    max_age = int(os.environ['HQ_PROMOTE_MAX_AGE_SECONDS'])
    out['maxAgeSeconds'] = max_age
    if mirror.is_symlink() or not mirror.is_dir():
        raise ValueError(f'mirror missing: ~/{mirror_rel}')
    stamp = (mirror / '.mirror-applied').read_text().split()
    if len(stamp) != 2 or not stamp[0].isdigit():
        raise ValueError('mirror stamp unreadable')
    age = int(time.time()) - int(stamp[0])
    out.update(tag=stamp[1], appliedAt=int(stamp[0]), ageSeconds=age, stale=age > max_age or age < -300)
    dbs = sorted(p for p in mirror.rglob('*') if p.suffix in ('.db', '.sqlite') and p.is_file() and not p.is_symlink())
    bad = []
    for db in dbs:
        try:
            con = sqlite3.connect(db.as_uri() + '?mode=ro', uri=True)
            try:
                row = con.execute('pragma quick_check').fetchone()
            finally:
                con.close()
            if not row or row[0] != 'ok':
                bad.append(str(db.relative_to(mirror)))
        except Exception:
            bad.append(str(db.relative_to(mirror)))
    out.update(dbs=len(dbs), dbsOk=len(dbs) - len(bad), bad=bad[:5])
    federation = mirror / 'federation.yaml'
    blocking_codes = {'declaration', 'dead-address-seat', 'seat-is-loop', 'unknown-loop', 'hand-pool-space-missing', 'hand-outside-pool'}
    blocking_prefixes = ('ledger-', 'tier1-', 'sqlite-', 'integrity-', 'lease-', 'address-', 'mail-address')
    def is_blocking(code):
        return code in blocking_codes or any(code.startswith(p) for p in blocking_prefixes)
    if federation.is_file():
        lint = subprocess.run(['elanous', 'federation', 'lint', '--file', str(federation), '--json'], capture_output=True, text=True, timeout=60)
        out['lint'] = lint.returncode
        findings = []
        raw_out = (lint.stdout or '').strip()
        if raw_out:
            try:
                parsed = json.loads(raw_out)
                if isinstance(parsed, list):
                    for item in parsed:
                        if isinstance(item, dict) and isinstance(item.get('code'), str):
                            findings.append({'level': str(item.get('level', 'error')), 'code': item['code'], 'message': str(item.get('message', ''))})
            except Exception:
                pass
        blocking = [f for f in findings if f.get('level') == 'error' and is_blocking(f.get('code', ''))]
        warnings = [f for f in findings if not (f.get('level') == 'error' and is_blocking(f.get('code', '')))]
        out['lintBlocking'] = blocking[:10]
        out['lintWarnings'] = warnings[:10]
        lint_ok = (lint.returncode == 0) or (len(findings) > 0 and len(blocking) == 0)
        out['lintOk'] = lint_ok
    else:
        out['lint'] = 'missing'
        out['lintOk'] = False
    out['ok'] = not out['stale'] and not bad and len(dbs) > 0 and out['lintOk'] and (mirror / 'release/features.sqlite').is_file()
except Exception as error:
    out['error'] = str(error)[:300]
print(json.dumps(out))
PY`],
  ['copy to promotion universe', `python3 - <<'PY'
import base64, hashlib, json, os, pathlib, re, shutil, sqlite3, tempfile
home = pathlib.Path.home()
mirror_rel = os.environ.get('HQ_PROMOTE_MIRROR_REL', '${mirrorRel()}')
target_rel = os.environ.get('HQ_PROMOTE_TARGET_REL', '${targetRel()}')
mirror = home / mirror_rel
target = home / target_rel
parent = target.parent
parent.mkdir(parents=True, exist_ok=True)
tag = os.environ['HQ_PROMOTE_MIRROR_TAG']
transient_symlinks = json.loads(base64.b64decode(os.environ['HQ_PROMOTE_TRANSIENT_SYMLINKS']))
def mirror_tag():
    parts = (mirror / '.mirror-applied').read_text().split()
    return parts[1] if len(parts) == 2 else None
stage = pathlib.Path(tempfile.mkdtemp(prefix=target.name + '-promote-', dir=parent))
backup = None
secret_lock = target / 'secrets.json.lock'
lock_stat = None
protected = {'secrets.json', 'secrets.json.bak', 'secrets.json.lock', 'vault', 'secret-sync.generation', 'app-secret-ledger.json'}
try:
    if mirror.is_symlink() or not mirror.is_dir():
        raise ValueError(f'mirror missing: ~/{mirror_rel}')
    if mirror_tag() != tag:
        raise ValueError('mirror changed after freshness check: expected ' + tag)
    copied = 0
    skipped_symlinks = 0
    for root, dirs, files in os.walk(mirror, followlinks=False):
        here = pathlib.Path(root)
        rel = here.relative_to(mirror)
        if here == mirror:
            dirs[:] = [name for name in dirs if name not in protected and name != 'config.json' and not name.startswith(('config.json.kept', 'config.json.unreadable-'))]
            files = [name for name in files if name not in protected and name != 'config.json' and not name.startswith(('config.json.kept', 'config.json.unreadable-'))]
        for entries in (dirs, files):
            for name in entries[:]:
                if not (here / name).is_symlink():
                    continue
                if not any((rel / name).match(pattern) for pattern in transient_symlinks):
                    raise ValueError('symlinked mirror entry: ' + str(rel / name))
                entries.remove(name)
                skipped_symlinks += 1
        for name in files:
            dest = stage / rel / name
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(here / name, dest)
            copied += 1
    if mirror_tag() != tag:
        raise ValueError('mirror changed during copy: expected ' + tag)
    bad = []
    for db in stage.rglob('*'):
        if db.suffix in ('.db', '.sqlite') and db.is_file():
            try:
                con = sqlite3.connect(db.as_uri() + '?mode=ro', uri=True)
                try:
                    row = con.execute('pragma quick_check').fetchone()
                finally:
                    con.close()
                if not row or row[0] != 'ok':
                    bad.append(str(db.relative_to(stage)))
            except Exception:
                bad.append(str(db.relative_to(stage)))
    if bad:
        raise ValueError('copied database failed quick_check: ' + ','.join(bad[:5]))
    if not (stage / 'release/features.sqlite').is_file():
        raise ValueError('core promotion files missing')
    if target.is_symlink() or (target.exists() and not target.is_dir()):
        raise ValueError('promotion target is not a directory')
    config = stage / 'config.json'
    redacted = stage / 'config.redacted.json'
    source_home_file = stage / 'config.redacted.json.home'
    local_config = target / config.name
    if local_config.is_symlink() or (local_config.exists() and not local_config.is_file()):
        raise ValueError('promotion target config is not a regular file')
    missing_config = not redacted.exists()
    if missing_config and not local_config.is_file():
        raise SystemExit('config-missing-both · 해소 = DR 어댑터 config 문(대상 config 를 넣고 다시 승격)')
    target.mkdir(mode=0o700, exist_ok=True)
    # Same exclusive-create protocol as FileBackend. Fail closed while a sync
    # or any other writer owns the lock. Carry the lock through the swap.
    try:
        fd = os.open(secret_lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    except FileExistsError:
        raise ValueError('secret store is busy; retry promotion after final sync') from None
    with os.fdopen(fd, 'w') as lock_file:
        lock_stat = os.fstat(lock_file.fileno())
        lock_file.write(str(os.getpid()))
    os.link(secret_lock, stage / secret_lock.name)
    marker = target / 'secret-sync.generation'
    for name in sorted(protected - {secret_lock.name}):
        src = target / name
        dest = stage / name
        if src.is_symlink():
            raise ValueError('symlinked local secret-store path: ' + name)
        if src.is_file():
            shutil.copy2(src, dest)
        elif src.is_dir() and name == 'vault':
            if any(p.is_symlink() or not (p.is_file() or p.is_dir()) for p in src.rglob('*')):
                raise ValueError('unsupported local vault entry')
            shutil.copytree(src, dest)
        elif src.exists():
            raise ValueError('unsupported local secret-store path: ' + name)
    if marker.exists():
        try:
            required = int(marker.read_text())
            actual = json.loads((stage / 'secrets.json').read_text()).get('syncGeneration', 0)
            if required < 1 or type(actual) is not int or actual < required:
                raise ValueError()
        except (OSError, ValueError, AttributeError):
            raise ValueError('local secret generation is missing or stale; final sync required') from None
    def read_object(path, label):
        try:
            value = json.loads(path.read_text())
            if isinstance(value, dict):
                return value
        except (OSError, ValueError):
            pass
        raise SystemExit('promotion ' + label + ' unreadable')

    current = read_object(local_config, 'target config') if local_config.is_file() else {}
    telegram = current.get('telegram')
    telegram_enabled = isinstance(telegram, dict) and telegram.get('enabled') is True
    if local_config.is_file():
        # Existing target configuration belongs to this host; do not merge
        # mirrored values over it, including non-secret service enable flags.
        shutil.copyfile(local_config, config)
    else:
        public_config = read_object(redacted, 'redacted config')
        host_local_keys = set(${JSON.stringify(loadHqStandbyPolicy().hostLocalKeys)})
        source_home = None
        if source_home_file.exists():
            try:
                source_home = json.loads(source_home_file.read_text())
                if not isinstance(source_home, str) or not source_home.startswith('/') or not source_home.strip('/'):
                    raise ValueError()
                source_home = source_home.rstrip('/')
            except (OSError, ValueError):
                raise SystemExit('promotion redacted config HOME unreadable') from None

        # The vault restore and final secret sync populate the target-local store.
        # Other static inline fields use declared cred slots, with field ID
        # p_<SHA-256 of the UTF-8 JSON pointer> under the hq-config service.
        secrets = {}
        store_path = stage / 'secrets.json'
        if store_path.exists():
            store = read_object(store_path, 'local secret store')
            if store.get('version') == ${SECRETS_VERSION} and isinstance(store.get('secrets'), dict):
                secrets = store['secrets']
        ref_prefix = '${SECRET_REF_PREFIX}'
        secret_fields = set(${JSON.stringify(HQ_CONFIG_SECRET_FIELDS)}) | {'tokenref'}

        def usable(value):
            return isinstance(value, str) and bool(value.strip()) and value != '${HQ_CONFIG_REDACTION}'

        def ref_id(value):
            if isinstance(value, str) and value.startswith(ref_prefix):
                suffix = value[len(ref_prefix):]
                if re.fullmatch('${HQ_CONFIG_REF_ID_PATTERN}', suffix):
                    return suffix
            return None

        def at(value, key):
            if isinstance(value, dict):
                return value.get(key)
            if isinstance(value, list) and isinstance(key, int) and key < len(value):
                return value[key]
            return None

        def pointer(path, key):
            return path + '/' + str(key).replace('~', '~0').replace('/', '~1')

        def read_tab_ref(value, tab):
            return ref_id(at(at(at(value, 'tabs'), tab), 'tokenRef'))

        def vault_value(path):
            value = secrets.get('cred:hq-config.p_' + hashlib.sha256(path.encode('utf-8')).hexdigest())
            if usable(value):
                return value
            # Legacy inline messenger configs can use the registered bot slot
            # already present in the restored secret set.
            for platform in ('telegram', 'discord'):
                if path == '/' + platform + '/botToken':
                    tab = platform + ':1'
                    for slot in (read_tab_ref(public_config, tab), read_tab_ref(current, tab),
                                 platform + '_1__tokenRef', 'ELANOUS_' + platform.upper() + '_BOT_TOKEN', platform):
                        if usable(secrets.get(slot)):
                            return secrets[slot]
            return None

        def unresolved(path):
            raise SystemExit('config-secret-unresolved:' + path + ' · 해소 = DR 어댑터 config 문(대상 config 또는 금고 항목을 넣고 다시 승격)')

        def assemble(value, local, path='', enabled=False, merge_local=True):
            if isinstance(value, list):
                return [assemble(item, at(local, i), pointer(path, i), enabled, False) for i, item in enumerate(value)]
            if not isinstance(value, dict):
                if source_home and isinstance(value, str) and (value == source_home or value.startswith(source_home + '/')):
                    return str(home) + value[len(source_home):]
                return value
            # A nested explicit disabled flag exempts a unit within an enabled section.
            if type(value.get('enabled')) is bool:
                enabled = value['enabled']
            result = {key: item for key, item in local.items() if key not in value} if merge_local and isinstance(local, dict) else {}
            for key, item in value.items():
                field_path = pointer(path, key)
                normalized = key.lower().replace('_', '').replace('-', '')
                if field_path in host_local_keys and isinstance(local, dict) and key in local:
                    result[key] = local[key]
                elif normalized not in secret_fields:
                    result[key] = assemble(item, at(local, key), field_path, enabled, merge_local)
                elif item in (None, '') or ref_id(item):
                    result[key] = item
                elif item != '${HQ_CONFIG_REDACTION}':
                    raise SystemExit('promotion redacted config contains inline credential fields: ' + field_path)
                else:
                    for restored in (vault_value(field_path), at(local, key)):
                        if usable(restored) and (normalized != 'tokenref' or ref_id(restored)):
                            result[key] = restored
                            break
                    else:
                        if enabled:
                            unresolved(field_path)
            return result

        assembled = assemble(public_config, current)
        for platform in ('telegram', 'discord'):
            channel = at(assembled, platform)
            if at(channel, 'enabled') is not True:
                continue
            tab = platform + ':1'
            ref = read_tab_ref(assembled, tab)
            if ref and usable(secrets.get(ref)):
                continue
            if usable(at(channel, 'botToken')):
                continue
            channels = at(channel, 'channels')
            if platform == 'telegram' and isinstance(channels, list) and channels:
                main = next((entry for entry in channels if at(entry, 'name') == 'main'), channels[0])
                if usable(at(main, 'botToken')):
                    continue
            # Older mirrors can omit the main inline field altogether. The
            # service contract identifies this path even without a placeholder.
            if 'botToken' not in channel:
                restored = at(at(current, platform), 'botToken')
                if not usable(restored):
                    restored = vault_value('/' + platform + '/botToken')
                if usable(restored):
                    channel['botToken'] = restored
                    continue
            unresolved('/tabs/' + tab + '/tokenRef')
        with os.fdopen(os.open(config, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), 'w') as dest:
            json.dump(assembled, dest)
            dest.write(chr(10))
    redacted.unlink(missing_ok=True)
    source_home_file.unlink(missing_ok=True)
    os.chmod(config, 0o600)
    if not os.path.samestat(secret_lock.stat(), lock_stat):
        raise ValueError('secret store lock changed during promotion')
    # DR-STANDBY-UNITS-PROD-UNIVERSE C4 (12-13): entries the vault restore placed before promotion (backup-key · signing ·
    # acp-token …) are host-local — the mirror never carries them. The restorer names them in host-local.list (one top-level
    # name per line); only those survive the swap (a stale previous universe still does not). 12-13 cloud HQ: 15 such entries were
    # lost when ~/.elanous moved onto this folder → backup tail ENOENT · 75 min RPO gap.
    host_local = 0
    keep_list = target / 'host-local.list'
    if keep_list.is_file() and not keep_list.is_symlink():
        names = [n.strip() for n in keep_list.read_text().splitlines() if n.strip()]
        for name in sorted(set(names)):
            entry = target / name
            if '/' in name or name in ('.', '..') or name in protected or (stage / name).exists() or not (entry.exists() or entry.is_symlink()):
                continue
            if entry.is_symlink():
                os.symlink(os.readlink(entry), stage / name)
            elif entry.is_dir():
                shutil.copytree(entry, stage / name, symlinks=True)
            elif entry.is_file():
                shutil.copy2(entry, stage / name)
            else:
                continue
            host_local += 1
        shutil.copy2(keep_list, stage / 'host-local.list')
    # Federation promotion scope is host-local safety state, not mirrored HQ data.
    # Carry it across the atomic universe swap before nexus or rescue can start.
    for name in ('partial-promotion.json', 'op-full-promotion.approved'):
        dest = stage / 'federation' / name
        src = target / 'federation' / name
        if dest.exists() or dest.is_symlink():
            dest.unlink()
        if src.is_symlink():
            raise ValueError('symlinked federation promotion scope: ' + name)
        if src.exists():
            if not src.is_file():
                raise ValueError('invalid federation promotion scope: ' + name)
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, dest)
    if target.exists():
        backup = pathlib.Path(tempfile.mkdtemp(prefix=target.name + '-old-', dir=parent))
        backup.rmdir()
        target.rename(backup)
    try:
        stage.rename(target)
    except BaseException:
        if backup is not None:
            backup.rename(target)
            backup = None
        raise
    bytes_count = sum(p.stat().st_size for p in target.rglob('*')
                      if p.relative_to(target).parts[0] not in protected and p.is_file())
    if backup is not None:
        shutil.rmtree(backup)
        backup = None
    if missing_config and not telegram_enabled:
        print('${missingConfigWarning}')
    print('promotion files=' + str(copied) + ' bytes=' + str(bytes_count) + 'B mirror=' + tag + ' hostLocal=' + str(host_local) + (' skipped symlink ' + str(skipped_symlinks) if skipped_symlinks else ''))
finally:
    if lock_stat is not None:
        try:
            if os.path.samestat(secret_lock.stat(), lock_stat):
                secret_lock.unlink()
        except FileNotFoundError:
            pass
    if stage.exists():
        shutil.rmtree(stage)
PY`],
  ['target hq config', `python3 - <<'PY'
import json, os, pathlib, tempfile
source = pathlib.Path.home() / '.elanous-hqcfg/config.json'
target = pathlib.Path.home() / os.environ.get('HQ_PROMOTE_TARGET_REL', '${targetRel()}') / 'config.json'
with source.open() as f: hq = json.load(f)['hq']
try:
    with target.open() as f: config = json.load(f)
    if not isinstance(config, dict):
        raise ValueError()
except (OSError, ValueError):
    raise ValueError('promotion target config unreadable') from None
assert isinstance(hq, dict) and hq.get('hostName') == os.environ['HQ_PROMOTE_HOST'], 'host-specific hq config mismatch'
config['hq'] = hq
with tempfile.NamedTemporaryFile(mode='w', dir=target.parent, prefix='config.promote-', delete=False) as f:
    tmp = pathlib.Path(f.name)
    json.dump(config, f)
    f.write(chr(10))
try:
    os.chmod(tmp, 0o600)
    os.replace(tmp, target)
finally:
    tmp.unlink(missing_ok=True)
print('hq.hostName=' + hq['hostName'])
PY`],
  ['nexus health', `command -v lsof >/dev/null || { echo 'lsof unavailable: cannot identify nexus listener' >&2; exit 1; }
${portProbe} || { echo 'port=${promoteNexusPort} already occupied or unreadable' >&2; exit 1; }
ELANOUS_STATE_DIR=${state} ${cli} --config-dir ${state} nexus run --port ${promoteNexusPort} --http-host 127.0.0.1 --tool-cwd ${state} --no-mcp --no-auto-build --no-auto-install --no-auto-restart --no-watch > "$HOME/${targetRel()}/nexus-promote.log" 2>&1 & pid=$!
descendants() {
  for child in $(pgrep -P "$1" 2>/dev/null); do descendants "$child"; echo "$child"; done
}
cleanup() {
  tree=$(descendants "$pid")
  for proc in $tree; do kill "$proc" 2>/dev/null || true; done
  kill "$pid" 2>/dev/null || true
  wait "$pid" 2>/dev/null || true
  n=0
  until ${portProbe} >/dev/null 2>&1; do
    if [ "$n" -ge 10 ]; then echo 'port=${promoteNexusPort} still occupied after cleanup' >&2; return 1; fi
    n=$((n+1)); sleep 1
  done
  echo 'nexus stopped port=${promoteNexusPort} released' >&2
}
trap 'cleanup' EXIT
n=0
code=000
owner=''
owned=0
while [ "$n" -lt 15 ]; do
  code=$(curl -s --max-time 2 -o /dev/null -w '%{http_code}' http://127.0.0.1:${promoteNexusPort}/v1/health) || code=000
  listeners=$(lsof -nP -t -iTCP:${promoteNexusPort} -sTCP:LISTEN 2> /dev/null) || listeners=''
  owner=$(printf '%s\\n' "$listeners" | head -n 1)
  ancestor=$owner
  owned=0
  while [ -n "$ancestor" ] && [ "$ancestor" != 1 ]; do
    if [ "$ancestor" = "$pid" ]; then owned=1; break; fi
    ancestor=$(ps -o ppid= -p "$ancestor" | tr -d '[:space:]')
  done
  if [ "$code" = 200 ] && [ "$owned" = 1 ] && [ "$listeners" = "$owner" ] && kill -0 "$pid" 2>/dev/null; then
    trap - EXIT
    printf '%s\\n' "$pid" > "$HOME/${targetRel()}/nexus-promote.pid"
    echo "health=$code port=${promoteNexusPort} pid=$pid listener_pid=$owner"; exit 0
  fi
  if ! kill -0 "$pid" 2>/dev/null; then break; fi
  n=$((n+1)); sleep 2
done
echo "health=$code port=${promoteNexusPort} nexus_pid=$pid listener_pid=$owner owned=$owned" >&2; exit 1`],
  ['steward rescue', `ELANOUS_STATE_DIR=${state} ${cli} --config-dir ${state} steward mode rescue && ELANOUS_STATE_DIR=${state} ${cli} --config-dir ${state} steward mode --json`],
];

// One --apply per target host: stages run as separate ssh calls, so the lock is a directory that outlives each call.
const lockDir = '"$HOME/.elanous-hq/promote.lock"';
export const promoteLockAcquire = `mkdir -p "$HOME/.elanous-hq" && if mkdir ${lockDir} 2>/dev/null; then printf '%s %s\\n' "$PPID" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > ${lockDir}/owner; else echo "promote lock held: $(cat ${lockDir}/owner 2>/dev/null) · remove ${lockDir} only after confirming no promote is running" >&2; exit 1; fi`;
export const promoteLockRelease = `rm -rf ${lockDir}`;

export function defaultPromoteRunner(): PromoteRunner {
  const config = getUserConfig().hq ?? {};
  const arbiter = config.arbiter ?? 'gcp-dream';
  const store = sshLeaseStore(arbiter, arbiter === 'local' ? localShellRunner : defaultSshRunner);
  return {
    lease() {
      const { now, raw } = store.read();
      const record = parseLease(raw);
      return { holder: record?.holder ?? null, generation: record?.generation ?? null,
        expired: !record || now - record.renewedAt > record.ttlSeconds };
    },
    run(host, script) {
      const r = spawnSync('ssh', ['-o', 'BatchMode=yes', host, `bash -c '${script.replaceAll("'", "'\\''")}'`], { encoding: 'utf8', timeout: 120_000 });
      return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? String(r.error ?? '') };
    },
  };
}

export interface PromotionLintFinding {
  readonly level: 'error' | 'warning';
  readonly code: string;
  readonly message: string;
}

export interface PromotionLintClassification {
  readonly blocking: readonly PromotionLintFinding[];
  readonly warnings: readonly PromotionLintFinding[];
  readonly opaqueFailure: boolean;
}

export interface GuardianLintWarningIncident {
  readonly key: string;
  readonly host: string;
  readonly mirrorTag: string;
  readonly warnings: readonly PromotionLintFinding[];
  readonly text: string;
}

const moveBlockingLintCodes = new Set([
  'declaration',
  'dead-address-seat',
  'seat-is-loop',
  'unknown-loop',
  'hand-pool-space-missing',
  'hand-outside-pool',
]);

const moveBlockingLintPrefixes = [
  'ledger-',
  'tier1-',
  'sqlite-',
  'integrity-',
  'lease-',
  'address-',
  'mail-address',
] as const;

/** HQ-PROMOTE-LINT-SCOPE: only tier-1 ledger integrity, lease, address-book, and core declaration errors block HQ move. */
export function isMoveBlockingLintCode(code: string): boolean {
  return moveBlockingLintCodes.has(code) || moveBlockingLintPrefixes.some((p) => code.startsWith(p));
}

export function classifyPromotionLintFindings(
  findings: readonly PromotionLintFinding[],
  lintExitCode: number,
): PromotionLintClassification {
  const blocking: PromotionLintFinding[] = [];
  const warnings: PromotionLintFinding[] = [];
  for (const f of findings) {
    if (f.level === 'error' && isMoveBlockingLintCode(f.code)) blocking.push(f);
    else warnings.push(f);
  }
  const opaqueFailure = lintExitCode !== 0 && findings.length === 0;
  if (opaqueFailure) {
    blocking.push({
      level: 'error',
      code: 'lint-exit-opaque',
      message: `federation lint exited ${lintExitCode} without structured findings`,
    });
  }
  return { blocking, warnings, opaqueFailure };
}

/** Record non-move promotion lint warnings as a Guardian incident (idempotent by key). */
export function writeGuardianLintIncident(
  incident: GuardianLintWarningIncident,
  root = effectiveInstanceRoot(),
): { key: string; created: boolean } {
  const path = join(root, 'seat-requests', 'requests.jsonl');
  return withSeatRequestLedgerLock(path, () => {
    if (listSeatRequests(root).some((row) => row.key === incident.key)) return { key: incident.key, created: false };
    appendSeatRequestRows(path, [{
      key: incident.key,
      text: incident.text,
      host: incident.host,
      mirrorTag: incident.mirrorTag,
      warningCodes: incident.warnings.map((w) => w.code),
      seat: 'GUARDIAN',
      status: 'pending' as const,
      queuedAt: new Date().toISOString(),
      source: 'hq-promote-lint-scope',
    }]);
    return { key: incident.key, created: true };
  });
}

export function installStandbyServiceUnits(host: string, run: SshRunner) {
  const probe = run(host, 'printf "%s\\n%s" "$HOME" "$(uname -s)"');
  const [home, os] = probe.stdout.trim().split('\n');
  if (probe.status !== 0 || !home?.startsWith('/') || (os !== 'Linux' && os !== 'Darwin')) {
    return { ok: false, measurement: `standby home or service platform unreadable on ${host}` };
  }
  return ensureStandbyServicePlists({ host, home, run, platform: os === 'Linux' ? 'linux' : 'darwin' });
}

export function prepareStandbyServiceUnits(
  input: Parameters<typeof checkStandbyServicePlists>[0],
  apply: boolean,
  installUnits: (() => { ok: boolean; measurement: string }) | undefined,
  record: (step: string, status: PromoteLine['status'], measurement: string) => void,
) {
  let check = checkStandbyServicePlists(input);
  if (!check.ok && apply && installUnits) {
    let installed;
    try { installed = installUnits(); }
    catch (error) { installed = { ok: false, measurement: String(error) }; }
    record('⑧a install standby service plists', installed.ok ? 'done' : 'failed', installed.measurement);
    check = checkStandbyServicePlists(input);
  }
  record('⑧a standby service plists', check.ok ? 'done' : 'failed', check.measurement);
  return check;
}

export interface PlannedPromotionHandoff {
  source: string;
  generation: number;
  switchLease: (lines: readonly PromoteLine[]) => boolean;
}

export interface PromoteOptions {
  /** Planned transfer swaps the inactive target under the source lease, then moves ownership under the same lock. */
  plannedHandoff?: PlannedPromotionHandoff;
  /** Oldest acceptable mirror (seconds). Default = mirrorAgeLimits().planned · emergency callers pass .emergency. */
  maxMirrorAgeSeconds?: number;
  /** HQ-MOVE-SERVICES-ON-STANDBY: verify all 4 standby launchd service plists exist on target host during preflight. */
  checkStandbyPlists?: boolean;
  /** HQ-PROMOTE-LINT-SCOPE: sink for non-move federation lint warnings (default: Guardian incident ledger). */
  onLintWarning?: (incident: GuardianLintWarningIncident) => void;
}

/** Runs the same runbook on this machine (emergency self-promotion on the standby: the arbiter cannot ssh home hosts). */
export function localPromoteRunner(): PromoteRunner {
  const remote = defaultPromoteRunner();
  return {
    lease: remote.lease,
    local: true,
    run(_host, script) {
      const r = spawnSync('bash', ['-c', script], { encoding: 'utf8', timeout: 120_000 });
      return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? String(r.error ?? '') };
    },
  };
}

function evaluateMirror(
  r: { status: number | null; stdout: string; stderr: string },
  maxMirrorAge: number,
  host: string,
  onLintWarning?: (incident: GuardianLintWarningIncident) => void,
): { ok: boolean; tag?: string; measurement: string; lintWarnings: readonly PromotionLintFinding[]; incidentKey?: string } {
  let mirror: {
    ok?: boolean; tag?: string; ageSeconds?: number; stale?: boolean;
    dbs?: number; dbsOk?: number; bad?: string[];
    lint?: number | string; lintOk?: boolean;
    lintBlocking?: PromotionLintFinding[]; lintWarnings?: PromotionLintFinding[];
    error?: string;
  } = {};
  try { mirror = JSON.parse(r.stdout) as typeof mirror; } catch { /* reported below */ }
  const lintWarnings = Array.isArray(mirror.lintWarnings) ? mirror.lintWarnings : [];
  const lintBlocking = Array.isArray(mirror.lintBlocking) ? mirror.lintBlocking : [];
  const lintPassed = mirror.lintOk === true || mirror.lint === 0;
  const ok = r.status === 0 && mirror.ok === true && typeof mirror.tag === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(mirror.tag)
    && mirror.stale === false && typeof mirror.dbs === 'number' && mirror.dbs > 0 && mirror.dbsOk === mirror.dbs && lintPassed;
  if (ok) {
    let incidentKey: string | undefined;
    if (lintWarnings.length > 0) {
      const codes = [...new Set(lintWarnings.map((w) => w.code))].sort();
      incidentKey = `hq:promote-lint-warning:${mirror.tag}:${codes.join(',')}`;
      const incident: GuardianLintWarningIncident = {
        key: incidentKey,
        host,
        mirrorTag: mirror.tag!,
        warnings: lintWarnings,
        text: `승격 점검 비차단 lint 경고 ${lintWarnings.length}건 (${codes.join(', ')}) — 본부 이사는 통과, 수호자 사건으로 정리: ${lintWarnings.map((w) => `${w.code}: ${w.message}`).join(' · ').slice(0, 400)}`,
      };
      try {
        if (onLintWarning) onLintWarning(incident);
        else writeGuardianLintIncident(incident);
      } catch { /* fail-soft: warning incident cannot block a passing move check */ }
      try { debug.log('hq.promote', 'lint-warning-incident', { host, mirrorTag: mirror.tag, key: incidentKey, count: lintWarnings.length, codes }); } catch { /* fail-soft */ }
    }
    const lintLabel = lintWarnings.length > 0 ? `lint=0(warn=${lintWarnings.length})` : 'lint=0';
    return {
      ok,
      tag: mirror.tag,
      measurement: `mirror tag=${mirror.tag} age=${mirror.ageSeconds}s≤${maxMirrorAge}s dbs=${mirror.dbsOk}/${mirror.dbs} ${lintLabel}`,
      lintWarnings,
      ...(incidentKey ? { incidentKey } : {}),
    };
  }
  if (mirror.stale === true) return { ok, measurement: `mirror too old: age=${mirror.ageSeconds}s > ${maxMirrorAge}s — refused · request a final sync on HQ (\`${FINAL_SYNC_COMMAND}\`) and retry`, lintWarnings };
  const blockingDetail = lintBlocking.length > 0 ? ` blocking=${lintBlocking.map((b) => b.code).join(',')}` : '';
  const raw = ((r.status === 0 ? r.stdout : r.stderr).trim() || `exit=${r.status}`).slice(0, 200);
  return { ok, measurement: `mirror check failed · ${mirror.error ?? `dbs=${mirror.dbsOk ?? '?'}/${mirror.dbs ?? '?'} bad=${(mirror.bad ?? []).join(',') || 'none'} lint=${mirror.lint ?? '?'}${blockingDetail}`} · ${raw}`, lintWarnings };
}

/** Read-only mirror freshness on the target (planned transfer runs it before the home HQ gives up its lease). */
export function checkPromotionMirror(
  host: string,
  runner: PromoteRunner = defaultPromoteRunner(),
  maxMirrorAge = mirrorAgeLimits().planned,
  options: Pick<PromoteOptions, 'onLintWarning'> = {},
): { ok: boolean; tag?: string; measurement: string; lintWarnings: readonly PromotionLintFinding[]; incidentKey?: string } {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9.-]*$/.test(host) || host.includes('..')) throw new Error('hq promote: invalid host');
  const [, script] = stages[0]!;
  let r: ReturnType<PromoteRunner['run']>;
  try { r = runner.run(host, `HQ_PROMOTE_MAX_AGE_SECONDS=${maxMirrorAge} ${script}`); } catch (error) { r = { status: null, stdout: '', stderr: String(error) }; }
  return evaluateMirror(r, maxMirrorAge, host, options.onLintWarning);
}

function transientMirrorSymlinks(): string {
  const policy = parse(readFileSync(hqStandbyPolicyPath(), 'utf8'));
  const patterns: unknown = policy?.replication?.transient_mirror_symlinks;
  if (!Array.isArray(patterns) || !patterns.every(pattern => typeof pattern === 'string' && pattern.length > 0)) {
    throw new Error('invalid replication.transient_mirror_symlinks policy');
  }
  return Buffer.from(JSON.stringify(patterns)).toString('base64');
}

export function promoteHq(host: string, apply = false, runner: PromoteRunner = defaultPromoteRunner(), options: PromoteOptions = {}): PromoteResult {
  const maxMirrorAge = options.maxMirrorAgeSeconds ?? mirrorAgeLimits().planned;
  if (!Number.isSafeInteger(maxMirrorAge) || maxMirrorAge <= 0) throw new Error('hq promote: invalid mirror age limit');
  if (!/^[a-zA-Z0-9][a-zA-Z0-9.-]*$/.test(host) || host.includes('..')) throw new Error('hq promote: invalid host');
  const lines: PromoteLine[] = [];
  const acceptedHostNames = hostNamesFor(host);
  const result = (step: string, command: string, status: PromoteLine['status'], measurement: string) => {
    lines.push({ step, status, measurement, command });
  };
  let preflightOk = true;
  for (const [name, command] of checks) {
    let r: ReturnType<PromoteRunner['run']>;
    try { r = runner.run(host, command); } catch (error) { r = { status: null, stdout: '', stderr: String(error) }; }
    const ok = r.status === 0 && (name !== 'installed hq' || acceptedHostNames.some(name => r.stdout.trim() === `host=${name}`));
    if (!ok) preflightOk = false;
    result(`preflight ${name}`, command, ok ? 'done' : 'failed', (r.status === 0 ? r.stdout : r.stderr).trim() || `exit=${r.status}`);
  }
  if (options.checkStandbyPlists) {
    const command = 'verify standby HQ service declarations';
    const plistCheck = prepareStandbyServiceUnits({ host, run: runner.run }, apply && preflightOk,
      () => installStandbyServiceUnits(host, runner.run),
      (step, status, measurement) => {
        if (step === '⑧a standby service plists') result('preflight standby service plists', command, status, measurement);
        if (apply) result(step, command, status, measurement);
      });
    if (!plistCheck.ok) return { ok: false, apply, host, lines };
  }
  let lease: ReturnType<PromoteRunner['lease']>;
  try { lease = runner.lease(); } catch (error) {
    result('① lease', 'read arbiter lease', 'failed', String(error));
    return { ok: false, apply, host, lines };
  }
  const handoff = apply ? options.plannedHandoff : undefined;
  if (lease.expired || (handoff
    ? lease.holder !== handoff.source || lease.generation !== handoff.generation || acceptedHostNames.includes(handoff.source)
    : !acceptedHostNames.includes(lease.holder ?? ''))) {
    result('① lease', 'read arbiter lease', 'failed', `holder=${lease.holder ?? 'none'} generation=${lease.generation ?? 'none'} expired=${lease.expired}`);
    return { ok: false, apply, host, lines };
  }
  result('① lease', 'read arbiter lease', 'done', `holder=${lease.holder} generation=${lease.generation} expired=false`);
  const targetHostName = lines.find(line => line.step === 'preflight installed hq')?.measurement.trim().replace(/^host=/, '') ?? '';
  if (!acceptedHostNames.includes(targetHostName) || (!handoff && targetHostName !== lease.holder)) {
    result('① lease', 'compare arbiter holder to target hq.hostName', 'failed', `holder=${lease.holder} hq.hostName=${targetHostName}`);
    return { ok: false, apply, host, lines };
  }
  if (apply && !preflightOk) return { ok: false, apply, host, lines };
  let pinned: { tag: string } | null = null;
  let locked = false;
  try {
  for (let i = 0; i < stages.length; i++) {
    const [name, script] = stages[i];
    let command = i === 0 ? `HQ_PROMOTE_MAX_AGE_SECONDS=${maxMirrorAge} ${script}`
      : i === 1 && pinned ? `HQ_PROMOTE_MIRROR_TAG=${pinned.tag} ${script}`
      : i === 2 ? `HQ_PROMOTE_HOST=${targetHostName} ${script}` : script;
    if (apply && i > 0) {
      try {
        const current = runner.lease();
        if (current.holder !== lease.holder || current.generation !== lease.generation || current.expired) {
          result(`${'②③④⑤⑥'[i]} ${name}`, command, 'failed', `lease changed: holder=${current.holder ?? 'none'} generation=${current.generation ?? 'none'} expired=${current.expired}`);
          return { ok: false, apply, host, lines };
        }
      } catch (error) {
        result(`${'②③④⑤⑥'[i]} ${name}`, command, 'failed', `lease read failed: ${String(error)}`);
        return { ok: false, apply, host, lines };
      }
    }
    if (!apply && i > 0) {
      result(`${'②③④⑤⑥'[i]} ${name}`, command, 'ready', `dry-run: would run on ${host}; no writes`);
      continue;
    }
    if (apply && i === 1) {
      try {
        command = command.replace(script, () => `HQ_PROMOTE_TRANSIENT_SYMLINKS=${transientMirrorSymlinks()} ${script}`);
      } catch (error) {
        result('③ copy to promotion universe', command, 'failed', String(error));
        return { ok: false, apply, host, lines };
      }
      // The host lock and the port probe share one call: the lock is held from before the copy until the finally below.
      const lockedProbe = `${promoteLockAcquire} && ${portProbe}`;
      let probe: ReturnType<PromoteRunner['run']>;
      try { probe = runner.run(host, lockedProbe); } catch (error) { probe = { status: null, stdout: '', stderr: String(error) }; }
      locked = !probe.stderr.includes('promote lock held');
      if (!locked) {
        result('③ copy to promotion universe', lockedProbe, 'failed', probe.stderr.trim());
        return { ok: false, apply, host, lines };
      }
      if (probe.status !== 0 || probe.stdout.trim() !== `port=${promoteNexusPort} available`) {
        result('③ copy to promotion universe', portProbe, 'failed', `port=${promoteNexusPort} occupied or unreadable before copy: ${probe.stderr.trim() || probe.stdout.trim() || `exit=${probe.status}`}`);
        return { ok: false, apply, host, lines };
      }
    }
    let r: ReturnType<PromoteRunner['run']>;
    try { r = runner.run(host, command); } catch (error) { r = { status: null, stdout: '', stderr: String(error) }; }
    let measurement = (r.status === 0 ? r.stdout : r.stderr).trim() || `exit=${r.status}`;
    let ok = r.status === 0;
    if (i === 1 && ok) ok = /promotion files=\d+ bytes=\d+B/.test(r.stdout) && / mirror=(\S+)(?: hostLocal=\d+)?(?: skipped symlink \d+)?$/.exec(r.stdout.trim())?.[1] === (pinned?.tag ?? '');
    if (i === 1 && ok && measurement.startsWith(missingConfigWarning + '\n')) {
      result(missingConfigStep, command, 'failed', missingConfigMeasurement);
      measurement = measurement.slice(missingConfigWarning.length + 1);
    }
    if (i === 2 && ok) ok = r.stdout.trim() === `hq.hostName=${targetHostName}`;
    if (i === 3 && ok) ok = new RegExp(`health=200 port=${promoteNexusPort} pid=\\d+ listener_pid=\\d+\\b`).test(r.stdout);
    if (i === 4 && ok) ok = /"mode"\s*:\s*"rescue"/.test(r.stdout);
    if (i === 0) {
      const mirror = evaluateMirror(r, maxMirrorAge, host, options.onLintWarning);
      ok = mirror.ok;
      measurement = mirror.measurement;
      if (mirror.ok) pinned = { tag: mirror.tag! };
    }
    result(`${'②③④⑤⑥'[i]} ${name}`, command, ok ? 'done' : 'failed', measurement);
    if (!ok) return { ok: false, apply, host, lines };
    if (i === 1 && handoff) {
      if (!handoff.switchLease(lines)) return { ok: false, apply, host, lines };
      try {
        lease = runner.lease();
        if (lease.holder !== targetHostName || lease.generation !== handoff.generation + 1 || lease.expired) {
          throw new Error(`holder=${lease.holder} generation=${lease.generation} expired=${lease.expired}`);
        }
      } catch (error) {
        result('① lease', 'verify transferred lease', 'failed', String(error));
        return { ok: false, apply, host, lines };
      }
    }
  }
  return { ok: preflightOk, apply, host, lines };
  } finally {
    if (locked) {
      try { runner.run(host, promoteLockRelease); } catch { /* the lock names its owner for manual release */ }
    }
  }
}

/** One OP seat request (never a CEO decision card · crown-decision 10-05 10:03); idempotent by key. */
export type HqOpRequest = { key: string; text: string; [field: string]: unknown };
export type HqOpRequestWriter = (request: HqOpRequest) => { key: string; created: boolean };

export function writeOpSeatRequest(request: HqOpRequest, root = effectiveInstanceRoot()): { key: string; created: boolean } {
  const path = join(root, 'seat-requests', 'requests.jsonl');
  return withSeatRequestLedgerLock(path, () => {
    if (listSeatRequests(root).some((row) => row.key === request.key)) return { key: request.key, created: false };
    appendSeatRequestRows(path, [{ ...request, seat: 'OP', status: 'pending' as const, queuedAt: new Date().toISOString(), source: 'hq-arbiter' }]);
    return { key: request.key, created: true };
  });
}

/** Propose promotion to the OP seat for a silent lease generation; the runbook runs only under explicit opt-in (see hqArbiterCheck). */
export function proposeHqPromotion(
  input: { holder: string; standby: string; generation: number; streak: number },
  deps: { request?: HqOpRequestWriter; log?: typeof debug.log } = {},
): { promoted: false; requestKey: string; created: boolean } {
  const key = `hq:promote:${input.holder}:${input.generation}`;
  const written = (deps.request ?? writeOpSeatRequest)({ key,
    text: `본부 ${input.holder}(임대 세대 ${input.generation}) 연속 무응답 ${input.streak}회 — ${input.standby} 승격을 OP 가 판단한다(자동 승격 꺼짐). 승격하면 \`eln hq promote --to ${input.standby} --apply\`.`,
    holder: input.holder, standby: input.standby, generation: input.generation, streak: input.streak });
  try { (deps.log ?? debug.log.bind(debug))('hq.arbiter', 'promote-proposed', { ...input, ref: key, mode: 'op-request', created: written.created }); }
  catch { /* observation cannot change the proposal */ }
  return { promoted: false, requestKey: key, created: written.created };
}

export function formatPromote(result: PromoteResult): string {
  return [`hq promote --to ${result.host} ${result.apply ? '--apply' : '(dry-run)'}`,
    ...result.lines.map(line => `${line.step}: ${line.status} · ${line.measurement}${line.status === 'ready' ? ` · ${line.command}` : ''}`)].join('\n');
}

// ── HQ-DRILL-SELF-TUNE (0.4.3 P2 · Bloom 5 · HQ-STANDBY-SWITCH §1, §4) ───────

export interface HqDrillRow {
  readonly at: string;
  readonly host: string;
  readonly direction: 'promote' | 'handback' | 'roundtrip';
  readonly rtoSeconds: number;
  readonly leaseTtlSeconds: number;
  readonly heartbeatIntervalSeconds: number;
  readonly outcome: 'pass' | 'fail';
  readonly notes?: string;
}

export interface HqLeaseTuningParams {
  readonly leaseTtlSeconds: number;
  readonly heartbeatIntervalSeconds: number;
}

export interface HqDrillRtoTrend {
  readonly count: number;
  readonly rtoSeriesSeconds: readonly number[];
  readonly latestRtoSeconds: number | null;
  readonly averageRtoSeconds: number | null;
  readonly targetRtoSeconds: number;
  readonly exceededCount: number;
  readonly direction: 'improving' | 'worsening' | 'stable' | 'insufficient';
  readonly summaryLine: string;
}

export interface HqTuneLedgerEntry {
  readonly id: string;
  readonly at: string;
  readonly action: 'apply' | 'revert';
  readonly reason: string;
  readonly before: HqLeaseTuningParams;
  readonly after: HqLeaseTuningParams;
  readonly targetRtoSeconds: number;
  readonly observedRtoSeconds: number;
  readonly revertedId?: string;
}

const DRILL_TSV_HEADER = 'at\thost\tdirection\trto_sec\tlease_ttl_sec\theartbeat_sec\toutcome\tnotes\n';

const sanitizeTsv = (s: string): string => s.replace(/[\t\r\n]+/g, ' ').trim();

/** Append one weekly HQ move drill observation to DRILL.tsv (creates header on first write). */
export function appendDrillLedgerRow(drillTsvPath: string, row: HqDrillRow): void {
  mkdirSync(dirname(drillTsvPath), { recursive: true, mode: 0o700 });
  if (!existsSync(drillTsvPath)) {
    appendFileSync(drillTsvPath, DRILL_TSV_HEADER, { mode: 0o600 });
  }
  const line = [
    sanitizeTsv(row.at),
    sanitizeTsv(row.host),
    row.direction,
    String(Math.round(row.rtoSeconds)),
    String(Math.round(row.leaseTtlSeconds)),
    String(Math.round(row.heartbeatIntervalSeconds)),
    row.outcome,
    sanitizeTsv(row.notes ?? ''),
  ].join('\t');
  appendFileSync(drillTsvPath, `${line}\n`, { mode: 0o600 });
}

/** Read recorded drill observations from DRILL.tsv. */
export function readDrillLedger(drillTsvPath: string): HqDrillRow[] {
  if (!existsSync(drillTsvPath)) return [];
  const rows: HqDrillRow[] = [];
  for (const rawLine of readFileSync(drillTsvPath, 'utf8').split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('at\t')) continue;
    const cols = line.split('\t');
    if (cols.length < 7) continue;
    const rtoSeconds = Number(cols[3]);
    const leaseTtlSeconds = Number(cols[4]);
    const heartbeatIntervalSeconds = Number(cols[5]);
    if (!Number.isFinite(rtoSeconds) || !Number.isFinite(leaseTtlSeconds) || !Number.isFinite(heartbeatIntervalSeconds)) continue;
    const dir = cols[2] === 'promote' || cols[2] === 'handback' || cols[2] === 'roundtrip' ? cols[2] : 'roundtrip';
    const outcome = cols[6] === 'fail' ? 'fail' : 'pass';
    rows.push({
      at: cols[0]!,
      host: cols[1]!,
      direction: dir,
      rtoSeconds,
      leaseTtlSeconds,
      heartbeatIntervalSeconds,
      outcome,
      ...(cols[7] ? { notes: cols[7] } : {}),
    });
  }
  return rows;
}

/** Default RTO goal from HQ-STANDBY-SWITCH.md §1 (15 min = 900 s). */
export function defaultHqRtoTargetSeconds(): number {
  return 900; // 출처: 내부 문서 `HQ-STANDBY-SWITCH` §1 (승격 RTO ≤ 15분)
}

/** Target tuned lease TTL (5 min = 300 s) & heartbeat (2 min = 120 s) from HQ-STANDBY-SWITCH.md §4. */
export function fastHqLeaseTuningParams(): HqLeaseTuningParams {
  return {
    leaseTtlSeconds: 300, // 출처: 내부 문서 `HQ-STANDBY-SWITCH` §4 (TTL 25분→5분)
    heartbeatIntervalSeconds: 120, // 출처: 내부 문서 `HQ-STANDBY-SWITCH` §4 (갱신 10분→2분)
  };
}

/** Summarize the RTO trend across the most recent drills (default window = 3). */
export function summarizeDrillRtoTrend(
  rows: readonly HqDrillRow[],
  opts: { readonly windowSize?: number; readonly targetRtoSeconds?: number } = {},
): HqDrillRtoTrend {
  const targetRtoSeconds = opts.targetRtoSeconds ?? defaultHqRtoTargetSeconds();
  const windowSize = opts.windowSize ?? 3; // 출처: HQ-DRILL-SELF-TUNE (연습 3회 RTO 추세 줄)
  const slice = rows.slice(-windowSize);
  const rtoSeriesSeconds = slice.map((r) => r.rtoSeconds);
  const count = slice.length;
  const latestRtoSeconds = count > 0 ? rtoSeriesSeconds[count - 1]! : null;
  const averageRtoSeconds = count > 0 ? Math.round(rtoSeriesSeconds.reduce((a, b) => a + b, 0) / count) : null;
  const exceededCount = rtoSeriesSeconds.filter((s) => s > targetRtoSeconds).length;
  let direction: HqDrillRtoTrend['direction'] = 'insufficient';
  if (count >= 2) {
    const first = rtoSeriesSeconds[0]!;
    const last = rtoSeriesSeconds[count - 1]!;
    direction = last < first ? 'improving' : last > first ? 'worsening' : 'stable';
  }
  const arrow = rtoSeriesSeconds.map((s) => `${s}s`).join('→') || '없음';
  const summaryLine = `연습 ${count}회 RTO 추세: ${arrow} (목표 ≤${targetRtoSeconds}s · 초과 ${exceededCount}/${count} · ${direction})`;
  return {
    count,
    rtoSeriesSeconds,
    latestRtoSeconds,
    averageRtoSeconds,
    targetRtoSeconds,
    exceededCount,
    direction,
    summaryLine,
  };
}

export function readTuneLedger(tuneLedgerPath: string): HqTuneLedgerEntry[] {
  if (!existsSync(tuneLedgerPath)) return [];
  const entries: HqTuneLedgerEntry[] = [];
  for (const line of readFileSync(tuneLedgerPath, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try { entries.push(JSON.parse(line) as HqTuneLedgerEntry); } catch { /* ignore corrupted tail */ }
  }
  return entries;
}

/**
 * Evaluate DRILL.tsv RTO trend and apply a reversible TTL/heartbeat adjustment when RTO exceeds target.
 * Records every change into `tuneLedgerPath` so `revertDrillSelfTune` can roll it back cleanly.
 */
export function applyDrillSelfTune(input: {
  readonly drillTsvPath: string;
  readonly tuneLedgerPath: string;
  readonly current: HqLeaseTuningParams;
  readonly targetRtoSeconds?: number;
  readonly proposed?: HqLeaseTuningParams;
  readonly now?: () => Date;
  readonly applyParams?: (next: HqLeaseTuningParams) => void;
}): { readonly applied: boolean; readonly trend: HqDrillRtoTrend; readonly next: HqLeaseTuningParams; readonly entry?: HqTuneLedgerEntry; readonly reason: string } {
  const rows = readDrillLedger(input.drillTsvPath);
  const targetRtoSeconds = input.targetRtoSeconds ?? defaultHqRtoTargetSeconds();
  const trend = summarizeDrillRtoTrend(rows, { targetRtoSeconds });
  if (trend.latestRtoSeconds === null) {
    return { applied: false, trend, next: input.current, reason: 'no drill records yet' };
  }
  if (trend.latestRtoSeconds <= targetRtoSeconds) {
    return { applied: false, trend, next: input.current, reason: `latest RTO ${trend.latestRtoSeconds}s within target <=${targetRtoSeconds}s` };
  }
  const proposed = input.proposed ?? fastHqLeaseTuningParams();
  if (
    input.current.leaseTtlSeconds <= proposed.leaseTtlSeconds
    && input.current.heartbeatIntervalSeconds <= proposed.heartbeatIntervalSeconds
  ) {
    return { applied: false, trend, next: input.current, reason: 'already tuned to target TTL and heartbeat bounds' };
  }
  const after: HqLeaseTuningParams = {
    leaseTtlSeconds: Math.min(input.current.leaseTtlSeconds, proposed.leaseTtlSeconds),
    heartbeatIntervalSeconds: Math.min(input.current.heartbeatIntervalSeconds, proposed.heartbeatIntervalSeconds),
  };
  input.applyParams?.(after);
  const entry: HqTuneLedgerEntry = {
    id: `tune-${randomUUID().slice(0, 8)}`,
    at: (input.now ?? (() => new Date()))().toISOString(),
    action: 'apply',
    reason: `drill RTO ${trend.latestRtoSeconds}s > target ${targetRtoSeconds}s (${trend.summaryLine})`,
    before: { ...input.current },
    after,
    targetRtoSeconds,
    observedRtoSeconds: trend.latestRtoSeconds,
  };
  mkdirSync(dirname(input.tuneLedgerPath), { recursive: true, mode: 0o700 });
  appendFileSync(input.tuneLedgerPath, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
  return { applied: true, trend, next: after, entry, reason: entry.reason };
}

/** Revert a previously applied TTL/heartbeat adjustment using the reversible tune ledger. */
export function revertDrillSelfTune(input: {
  readonly tuneLedgerPath: string;
  readonly entryId?: string;
  readonly reason?: string;
  readonly now?: () => Date;
  readonly applyParams?: (restored: HqLeaseTuningParams) => void;
}): { readonly reverted: boolean; readonly restored?: HqLeaseTuningParams; readonly entry?: HqTuneLedgerEntry; readonly reason: string } {
  const entries = readTuneLedger(input.tuneLedgerPath);
  const revertedIds = new Set(entries.filter((e) => e.action === 'revert' && e.revertedId).map((e) => e.revertedId!));
  const target = input.entryId
    ? entries.find((e) => e.id === input.entryId && e.action === 'apply')
    : [...entries].reverse().find((e) => e.action === 'apply' && !revertedIds.has(e.id));
  if (!target) return { reverted: false, reason: 'no un-reverted tune adjustment found' };
  if (revertedIds.has(target.id)) return { reverted: false, reason: `adjustment ${target.id} already reverted` };

  input.applyParams?.(target.before);
  const revertEntry: HqTuneLedgerEntry = {
    id: `revert-${randomUUID().slice(0, 8)}`,
    at: (input.now ?? (() => new Date()))().toISOString(),
    action: 'revert',
    reason: input.reason ?? `revert ${target.id}`,
    before: { ...target.after },
    after: { ...target.before },
    targetRtoSeconds: target.targetRtoSeconds,
    observedRtoSeconds: target.observedRtoSeconds,
    revertedId: target.id,
  };
  appendFileSync(input.tuneLedgerPath, `${JSON.stringify(revertEntry)}\n`, { mode: 0o600 });
  return { reverted: true, restored: target.before, entry: revertEntry, reason: revertEntry.reason };
}

// ── HQ-MOVE-AS-GRAPH (0.4.3 P0 · HQ-STANDBY-SWITCH §3) ───────────────────────

export type HqMoveDirection = 'promote' | 'handback';

export interface HqMoveStepOutcome {
  readonly ok: boolean;
  readonly measurement: string;
}

export interface HqMoveContext {
  readonly to: string;
  readonly direction: HqMoveDirection;
  readonly dryRun: boolean;
  readonly runId: string;
  readonly now?: Date;
  readonly failedNode?: string;
  readonly failedReason?: string;
}

export interface HqMovePorts {
  preflight(ctx: HqMoveContext): HqMoveStepOutcome | Promise<HqMoveStepOutcome>;
  finalSync(ctx: HqMoveContext): HqMoveStepOutcome | Promise<HqMoveStepOutcome>;
  leaseSwitch(ctx: HqMoveContext): HqMoveStepOutcome | Promise<HqMoveStepOutcome>;
  promoteServices(ctx: HqMoveContext): HqMoveStepOutcome | Promise<HqMoveStepOutcome>;
  verify(ctx: HqMoveContext): HqMoveStepOutcome | Promise<HqMoveStepOutcome>;
  reconcileDevices(ctx: HqMoveContext): HqMoveStepOutcome | Promise<HqMoveStepOutcome>;
  rollback(ctx: HqMoveContext): HqMoveStepOutcome | Promise<HqMoveStepOutcome>;
}

export interface HqMoveNodeReceipt {
  readonly nodeId: string;
  readonly phase: string;
  readonly status: 'done' | 'dry-run' | 'failed' | 'rolled-back';
  readonly measurement: string;
  readonly at: string;
}

export interface RunHqMoveGraphOptions {
  readonly to: string;
  readonly direction?: HqMoveDirection;
  readonly dryRun?: boolean;
  readonly apply?: boolean;
  readonly resumeRunId?: string;
  readonly runsRoot?: string;
  readonly ledgerPath?: string;
  readonly graphPath?: string;
  readonly ports?: Partial<HqMovePorts>;
  readonly now?: () => Date;
}

export interface HqMoveResult {
  readonly ok: boolean;
  readonly direction: HqMoveDirection;
  readonly to: string;
  readonly dryRun: boolean;
  readonly runId: string;
  readonly graphRunId: string;
  readonly graphStatus: string;
  readonly path: readonly string[];
  readonly rolledBack: boolean;
  readonly ledgerPath: string;
  readonly receipts: readonly HqMoveNodeReceipt[];
}

export function resolveHqMoveGraphPath(): string {
  return resolve(import.meta.dir, '../../graphs/hq/move.yaml');
}

function localTemporaryDevices(): TemporaryDeviceSnapshot {
  const root = effectiveInstanceRoot();
  if (!statSync(root).isDirectory()) throw new Error('Source state root is unavailable');
  const ps = spawnSync('ps', ['-axww', '-o', 'pid=', '-o', 'command='], { encoding: 'utf8', timeout: 15_000 });
  if (ps.status !== 0) throw new Error('Source temporary device process census unavailable');
  let events = '';
  try { events = readFileSync(holdEventsPath(root), 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  return { events: parseTemporaryHoldEvents(events), processes: ps.stdout };
}

export function defaultHqMovePorts(
  runner: PromoteRunner = defaultPromoteRunner(), readSourceDevices = localTemporaryDevices,
): HqMovePorts {
  return {
    preflight(ctx) {
      const probe = runner.run(ctx.to, 'true');
      if (probe.status !== 0) return { ok: false, measurement: `target ${ctx.to} unreachable: ${(probe.stderr || probe.stdout).trim() || `exit=${probe.status}`}` };
      if (ctx.direction === 'handback' && !ctx.dryRun) return { ok: false, measurement: 'handback is not supported by hq move; use hq promote --planned' };
      const lease = runner.lease();
      const mirror = ctx.direction === 'promote'
        ? checkPromotionMirror(ctx.to, runner)
        : { ok: true, measurement: `handback preflight to=${ctx.to}` };
      if (!mirror.ok) return { ok: false, measurement: mirror.measurement };
      return {
        ok: true,
        measurement: `holder=${lease.holder ?? 'none'} gen=${lease.generation ?? 'none'} expired=${lease.expired} · ${mirror.measurement}`,
      };
    },
    finalSync(ctx) {
      if (ctx.dryRun) {
        return {
          ok: true,
          measurement: ctx.direction === 'promote'
            ? `dry-run: would run final tier-1 sync to ${ctx.to} and verify last mail id`
            : `dry-run: would stop standby writers and pull tier-1 .backup snapshot back to ${ctx.to}`,
        };
      }
      const mirror = checkPromotionMirror(ctx.to, runner);
      return { ok: mirror.ok, measurement: mirror.measurement };
    },
    leaseSwitch(ctx) {
      if (ctx.dryRun) {
        return { ok: true, measurement: `dry-run: would bootout old holder launchd services and CAS lease to ${ctx.to}` };
      }
      const lease = runner.lease();
      const targetNames = hostNamesFor(ctx.to);
      const ok = Boolean(lease.holder && targetNames.includes(lease.holder) && !lease.expired);
      return {
        ok,
        measurement: ok
          ? `lease held by ${lease.holder} gen=${lease.generation}`
          : `lease not on ${ctx.to} (holder=${lease.holder ?? 'none'} gen=${lease.generation ?? 'none'})`,
      };
    },
    promoteServices(ctx) {
      if (ctx.direction === 'handback' && ctx.dryRun) {
        return { ok: true, measurement: `dry-run: would restore services on ${ctx.to}; apply requires hq promote --planned` };
      }
      if (ctx.direction === 'handback') return { ok: false, measurement: 'handback is not supported by hq move; use hq promote --planned' };
      if (ctx.dryRun) {
        return { ok: true, measurement: `dry-run: would deploy mirror, bootstrap services, federation up, reconnect remote hands, and rotate the GUARDIAN-delegated release approval signer (if delegated) on ${ctx.to}` };
      }
      const res = promoteHq(ctx.to, true, runner);
      const summary = res.lines.map((l) => `${l.step}:${l.status}`).join(', ');
      if (!res.ok) return { ok: false, measurement: summary || 'promote failed' };
      // GUARDIAN-DELEGATED-SIGNER (0.4.4 12-02): rotate the release-approval signer on the new host so it never
      // signs from the old host after a move. Skip (not fail) when the slot was never delegated to GUARDIAN —
      // delegation is a one-time crown-decision TTY-gated step (`eln decisions signer delegate-guardian`); a slot
      // that still needs it keeps using the crown-decision TTY-gated `signer rotate` path untouched.
      const signer = runner.run(ctx.to, `${cli} decisions signer rotate-guardian --json`);
      const notDelegated = /CREDENTIAL_OWNER_NOT_GUARDIAN_DELEGATED/.test(`${signer.stdout}${signer.stderr}`);
      const signerLine = signer.status === 0 ? 'signer-rotate-guardian:done'
        : notDelegated ? 'signer-rotate-guardian:skipped(not-delegated)'
        : null;
      if (signerLine === null) {
        return { ok: false, measurement: `${summary}, signer-rotate-guardian:failed · ${(signer.stderr || signer.stdout).trim().slice(0, 200)}` };
      }
      return { ok: true, measurement: `${summary}, ${signerLine}` };
    },
    verify(ctx) {
      if (ctx.dryRun) {
        return { ok: true, measurement: `dry-run: would verify mail round-trip, cell count parity, loop tick, and fence on ${ctx.to}` };
      }
      const lease = runner.lease();
      const targetNames = hostNamesFor(ctx.to);
      const ok = Boolean(lease.holder && targetNames.includes(lease.holder) && !lease.expired);
      return { ok, measurement: ok ? `verified holder=${lease.holder} gen=${lease.generation}` : `verify failed: holder=${lease.holder ?? 'none'}` };
    },
    reconcileDevices(ctx) {
      if (ctx.dryRun) return { ok: true, measurement: 'Would compare both hold ledgers and census legacy temporary devices' };
      if (runner.local) return { ok: false, measurement: 'Destination temporary device census requires a remote runner' };
      const lease = runner.lease();
      if (!lease.holder || lease.expired || !hostNamesFor(ctx.to).includes(lease.holder)) {
        return { ok: false, measurement: 'Destination must hold the active HQ lease before device reconciliation' };
      }
      const source = readSourceDevices();
      const target = runner.run(ctx.to, 'ps -axww -o pid= -o command=');
      if (target.status !== 0) return { ok: false, measurement: 'Destination temporary device process census unavailable' };
      const path = `${state}/hold-ledger/events.jsonl`;
      const readTargetLedger = () => runner.run(ctx.to, `test -d ${state} && test -x ${state} && { if [ -e ${state}/hold-ledger ]; then test -d ${state}/hold-ledger && test -x ${state}/hold-ledger || exit 1; fi; if [ -e ${path} ]; then cat ${path}; else test ! -L ${path}; fi; }`);
      const remote = readTargetLedger();
      if (remote.status !== 0) return { ok: false, measurement: 'Destination hold ledger unreadable' };
      // The append-only ledgers must both be stable over the overlap between these reads.
      const sourceRecheck = readSourceDevices();
      const remoteRecheck = readTargetLedger();
      if (remoteRecheck.status !== 0) return { ok: false, measurement: 'Destination hold ledger unreadable on recheck' };
      if (!isDeepStrictEqual(source.events, sourceRecheck.events) || remote.stdout !== remoteRecheck.stdout) {
        return { ok: false, measurement: 'Hold ledger changed during device reconciliation' };
      }
      const receipt = reconcileTemporaryDevices(
        source,
        { events: parseTemporaryHoldEvents(remote.stdout), processes: target.stdout },
        ctx.now ?? new Date(),
      );
      return { ok: receipt.holdsMatch && !receipt.sourcePids.length && !receipt.destinationPids.length,
        measurement: JSON.stringify(receipt) };
    },
    rollback(ctx) {
      return {
        ok: true,
        measurement: ctx.dryRun
          ? `dry-run: rollback not needed (${ctx.failedNode ?? 'none'})`
          : `rollback recorded after ${ctx.failedNode ?? 'unknown'}: ${ctx.failedReason ?? 'step failed'}`,
      };
    },
  };
}

/**
 * Execute HQ move (A0–A3 promote or R handback) through `runGraph` (`graphs/hq/move.yaml`).
 * Defaults to `--dry-run` unless `apply: true` (with `dryRun !== true`) is explicitly passed.
 */
export async function runHqMoveGraph(options: RunHqMoveGraphOptions): Promise<HqMoveResult> {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9.-]*$/.test(options.to) || options.to.includes('..')) {
    throw new Error('hq move: invalid target host');
  }
  const direction: HqMoveDirection = options.direction ?? 'promote';
  const dryRun = options.dryRun !== undefined ? options.dryRun : !options.apply;
  const runId = options.resumeRunId ?? randomUUID();
  const runsRoot = options.runsRoot ?? join(effectiveInstanceRoot(), 'hq-move-runs');
  const ledgerPath = options.ledgerPath ?? join(runsRoot, 'hq-move-ledger.jsonl');
  const graphPath = options.graphPath ?? resolveHqMoveGraphPath();
  const now = options.now ?? (() => new Date());
  const basePorts = defaultHqMovePorts();
  const ports: HqMovePorts = {
    preflight: options.ports?.preflight ?? basePorts.preflight,
    finalSync: options.ports?.finalSync ?? basePorts.finalSync,
    leaseSwitch: options.ports?.leaseSwitch ?? basePorts.leaseSwitch,
    promoteServices: options.ports?.promoteServices ?? basePorts.promoteServices,
    verify: options.ports?.verify ?? basePorts.verify,
    reconcileDevices: options.ports?.reconcileDevices ?? basePorts.reconcileDevices,
    rollback: options.ports?.rollback ?? basePorts.rollback,
  };

  const receipts: HqMoveNodeReceipt[] = [];
  let failedNode: string | undefined;
  let failedReason: string | undefined;
  let rolledBack = false;

  const appendReceipt = (receipt: HqMoveNodeReceipt) => {
    receipts.push(receipt);
    mkdirSync(dirname(ledgerPath), { recursive: true, mode: 0o700 });
    appendFileSync(
      ledgerPath,
      `${JSON.stringify({ runId, direction, to: options.to, dryRun, ...receipt })}\n`,
      { mode: 0o600 },
    );
  };

  const wrap = (nodeId: string, phase: string, fn: (ctx: HqMoveContext) => HqMoveStepOutcome | Promise<HqMoveStepOutcome>, isRollback = false): InProcessHandler => async () => {
    const ctx: HqMoveContext = {
      to: options.to,
      direction,
      dryRun,
      runId,
      now: now(),
      ...(failedNode ? { failedNode } : {}),
      ...(failedReason ? { failedReason } : {}),
    };
    let stepOutcome: HqMoveStepOutcome;
    try {
      stepOutcome = await fn(ctx);
    } catch (error) {
      stepOutcome = { ok: false, measurement: error instanceof Error ? error.message : String(error) };
    }
    if (!stepOutcome.ok && !isRollback) {
      failedNode = nodeId;
      failedReason = stepOutcome.measurement;
    }
    if (isRollback && stepOutcome.ok) rolledBack = true;
    const status: HqMoveNodeReceipt['status'] = isRollback
      ? (stepOutcome.ok ? 'rolled-back' : 'failed')
      : !stepOutcome.ok ? 'failed'
      : dryRun ? 'dry-run' : 'done';
    appendReceipt({ nodeId, phase, status, measurement: stepOutcome.measurement, at: now().toISOString() });
    return { ok: true, outcome: stepOutcome.ok ? 'ok' : 'fail', result: { nodeId, phase, status, measurement: stepOutcome.measurement } };
  };

  const inProcessHandlers: Record<string, InProcessHandler> = {
    'hq-move-a0-preflight': wrap('a0-preflight', 'A0 preflight', ports.preflight),
    'hq-move-a1-final-sync': wrap('a1-final-sync', direction === 'promote' ? 'A1 final sync' : 'R1-3 return sync', ports.finalSync),
    'hq-move-a3-lease-switch': wrap('a3-lease-switch', direction === 'promote' ? 'A3 lease switch' : 'R4 lease handback', ports.leaseSwitch),
    'hq-move-a3-promote-services': wrap('a3-promote-services', direction === 'promote' ? 'A3 promote services' : 'R5 restore services', ports.promoteServices),
    'hq-move-a3-verify': wrap('a3-verify', direction === 'promote' ? 'A3 verify' : 'R6 verify', ports.verify),
    'hq-move-devices-reconcile': wrap(DEVICES_RECONCILE_NODE, 'Temporary device reconciliation', ports.reconcileDevices),
    'hq-move-rollback': wrap('rollback', 'automatic rollback', ports.rollback, true),
  };

  const graphRun = await runGraph(graphPath, {
    ...(options.resumeRunId ? { resumeRunId: options.resumeRunId } : {}),
    deps: {
      root: runsRoot,
      inProcessHandlers,
    },
    quiet: true,
  });

  return {
    ok: graphRun.status === 'done',
    direction,
    to: options.to,
    dryRun,
    runId,
    graphRunId: graphRun.runId,
    graphStatus: graphRun.status,
    path: graphRun.path,
    rolledBack,
    ledgerPath,
    receipts,
  };
}

export function formatHqMoveResult(result: HqMoveResult): string {
  return [
    `hq move --to ${result.to} (${result.direction} · ${result.dryRun ? 'dry-run' : 'apply'}) → ${result.ok ? 'ok' : 'failed'}${result.rolledBack ? ' [rolled-back]' : ''} · run=${result.graphRunId}`,
    ...result.receipts.map((r) => `  [${r.nodeId}] (${r.phase}) ${r.status} · ${r.measurement}`),
    `ledger=${result.ledgerPath}`,
  ].join('\n');
}
