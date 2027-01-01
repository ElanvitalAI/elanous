"""Run the real train CLI with isolated queue, integration, and SSH devices."""
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys

source, root_arg = sys.argv[1:]
root = Path(root_arg)
home = root / 'home'
bin_dir = root / 'bin'
home.joinpath('source/elanous-agent').mkdir(parents=True, exist_ok=True)
bin_dir.mkdir(parents=True, exist_ok=True)
os.environ['HOME'] = str(home)
os.environ['PATH'] = str(bin_dir) + ':/usr/bin:/bin'
os.environ['ELANOUS_REVIEW_WORK_ITEM'] = "owner's branch; literal"
os.environ['SIM_ROOT'] = str(root)

def device(name, body):
    path = bin_dir / name
    path.write_text('#!/bin/sh\nset -eu\n' + body + '\n')
    path.chmod(0o755)

device('ssh', 'unset ELANOUS_REVIEW_WORK_ITEM\nfor arg do last="$arg"; done\nexec /bin/bash -c "$last"')
device('scp', 'exit 0')
device('git', '''
if [ "$1" = worktree ] && [ "$2" = add ]; then
  eval "tree=\\${$(($#-1))}"
  mkdir -p "$tree/apps/pwa" "$tree/node_modules/typescript" "$tree/scripts"
  : > "$tree/node_modules/typescript/package.json"
  printf '#!/bin/sh\\nprintf "%%s" "$1" > "$SIM_ROOT/typecheck-base"\\nexit 0\\n' > "$tree/scripts/ci-typecheck-main-delta.sh"
elif [ "$1" = rev-parse ]; then
  printf '%s\\n' bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
fi
exit 0''')
device('bun', '''
if [ "${1-}" = bin/elanous.mjs ] && [ "${2-}" = self ] && [ "${3-}" = gate ]; then
  printf '%s' "${ELANOUS_REVIEW_WORK_ITEM-<missing>}" > "$SIM_ROOT/observed"
  printf '%s\\n' "$@" > "$SIM_ROOT/gate-argv"
elif [ "${1-}" = run ] && [ "${2-}" = test:deterministic ]; then
  printf '%s' "${ELANOUS_REVIEW_WORK_ITEM-<missing>}" > "$SIM_ROOT/ratchet-review"
  printf '%s\\n' "$@" > "$SIM_ROOT/ratchet-argv"
fi
exit 0''')

spec = importlib.util.spec_from_file_location('train_batch_live', source)
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
base = 'a' * 40
head = 'b' * 40
host = next(iter(m.RUN_ID_HOST_CODES))
queue = root / 'queue.tsv'
queue.write_text(f'12\t{head}\t{root}/tree\t{root}/evidence\n')
land = root / 'land-single'
land.touch()
# Fake boundaries: no live hosts, PR metadata, integration, claims, or cleanup.
m.live_gate_hosts = lambda: [host]
m.resolve_retry_host = lambda host, retry: host
m.acquire = lambda path, host: (str(root / 'lock'), None)
m.acquire_claim_selection_lock = lambda queue: None
m.reserve_claims_for_live_batch = lambda *args, **kw: (set(), None)
m.release_claim_selection_lock = lambda lock: None
m.release_acquired_lock = lambda lock: None
m.release_direct_claim = lambda *args: None
m.memory_skip_set = lambda *args: set()
m.merge_conflicts = lambda *args: set()
m.remote_merge_conflicts = lambda *args: {'conflicts': set(), 'head_mismatches': {}}
m.changed_files_by_pr = lambda *args: {'12': ['src/example.ts']}
m.integrate_rows_remote = lambda *args: {'head': head, 'host': host, 'bundle': str(root / 'bundle')}
m.regenerate_integrated_tree_once = lambda args, queue, repo, rows, files, artifact, *rest: (artifact, head, rows, files, False)
m.classify_batch_gate = lambda *args: ('T1', [])
m.pr_head_branch = lambda *args: 'other-branch'
m.remote_path_for_host = lambda host: str(bin_dir) + ':/usr/bin:/bin'
m.run_detached_cleanups = lambda *args: None
original_command = m.command
def command(argv, cwd=None, timeout=None):
    if argv[:3] == ['git', 'status', '--porcelain']:
        return subprocess.CompletedProcess(argv, 0, '', '')
    if argv[0] == 'ssh' and argv[-1] == 'printf %s "$HOME"':
        return subprocess.CompletedProcess(argv, 0, str(home), '')
    return original_command(argv, cwd, timeout)
m.command = command
# Stop only after the actual SSH process ran the entire generated remote payload.
def stop_after_remote(*args):
    raise RuntimeError('simulated artifact collection unavailable')
m.preserve_remote_artifacts = stop_after_remote
argv = ['--live', '--queue', str(queue), '--repo', str(root), '--base', base,
        '--side-main', base, '--limit', '1', '--express', '--host', host,
        '--artifacts', str(root / 'artifacts'), '--authorize', '12', '--op-watching',
        '--land-single', str(land), '--run-id', '1']
error = ''
try:
    m.main(argv)
except Exception as exc:
    error = str(exc)
observed = (root / 'observed').read_text() if (root / 'observed').exists() else '<not-launched>'
args = (root / 'gate-argv').read_text().splitlines() if (root / 'gate-argv').exists() else []
ratchet_review = (root / 'ratchet-review').read_text() if (root / 'ratchet-review').exists() else '<not-launched>'
ratchet_args = (root / 'ratchet-argv').read_text().splitlines() if (root / 'ratchet-argv').exists() else []
typecheck_base = (root / 'typecheck-base').read_text() if (root / 'typecheck-base').exists() else '<not-launched>'
print(json.dumps({'observed': observed, 'gate_argv': args, 'stopped': error,
                  'ratchet_review': ratchet_review, 'ratchet_argv': ratchet_args,
                  'typecheck_base': typecheck_base}))
