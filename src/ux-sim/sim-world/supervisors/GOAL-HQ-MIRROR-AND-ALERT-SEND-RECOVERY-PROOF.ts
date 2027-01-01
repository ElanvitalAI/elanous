import { chmodSync, readdirSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { boundedCopy, recoverMirror, recoveryPolicy } from '../../../../scripts/hq-mirror-recovery.js';
import { mirrorAgeMin } from '../../../../scripts/hq-backup-chain.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const raw = Bun.YAML.parse(readFileSync(join(repo, 'graphs/policies/hq-backup-chain.yaml'), 'utf8')) as any;
const policy = recoveryPolicy(raw);
const id = 'GOAL-HQ-MIRROR-AND-ALERT-SEND-RECOVERY-PROOF';
export async function scene(kind: 'overrun' | 'killed' | 'overload' | 'send-failed' | 'push-cut' | 'apply-cut' | 'stage-then-hash' | 'long-step') {
  const root = mkdtempSync(join(tmpdir(), 'mirror-recovery-'));
  const put = (path: string, text: string) => { mkdirSync(resolve(path, '..'), { recursive: true }); writeFileSync(path, text); };
  let now = Date.now(); let age: number | null = raw.rpo.mirror_min + 1;
  const host = (name: string, load1 = 0): HostFact => ({ host: name, roles: [], tags: ['lifecycle:standby'], source: 'ledger',
    paid: false, paidApproved: false, hq: false, preemptible: false, health: 'healthy', registryHealth: 'standby',
    priority: 0, ncpu: 1, load1, loadAt: new Date(now).toISOString(), note: null });
  let hosts = [host('standby-a'), host('standby-b')];
  const calls: string[][] = []; const copies: string[] = []; let failed = kind === 'send-failed';
  const src = join(root, 'source'); const ledger = join(root, 'LEDGER.tsv');
  const mirror = (name: string) => join(root, name, 'mirror');
  const longDbRel = `payload/${'a'.repeat(120)}/${'b'.repeat(120)}/${'c'.repeat(120)}/${'d'.repeat(120)}/${'e'.repeat(120)}/corrupt.db`;
  put(join(src, 'payload/a'), 'new-a'); put(join(src, 'payload/b'), 'new-b');
  if (kind === 'long-step') put(join(src, longDbRel), 'not-a-sqlite-db');
  put(join(mirror('standby-a'), 'last-good'), 'keep');
  put(join(root, 'graph.json'), JSON.stringify([
    { host: 'standby', path: 'payload', tags: ['backup', 't1', 'path'] },
    ...(kind === 'long-step' ? [{ host: 'standby', path: longDbRel, tags: ['backup', 't1', 'sqlite'] }] : []),
  ]));
  const bin = join(root, 'bin'); mkdirSync(bin);
  // Synthetic copier death at the real rsync boundary: only the first file reaches the unpublished mirror.
  const realRsync = Bun.which('rsync');
  if (!realRsync) throw new Error('rsync required for mirror scene');
  put(join(bin, 'rsync'), `#!/bin/bash
if [ "\${@: -1}" = "$HQ_BACKUP_MIRROR.incoming/" ] && [ ! -f '${root}/killed' ] && [ '${kind}' = killed ]; then
  mkdir -p "$HQ_BACKUP_MIRROR.incoming/payload"
  cp '${src}/payload/a' "$HQ_BACKUP_MIRROR.incoming/payload/a"
  touch '${root}/killed'
  kill -KILL $$
fi
# 12-22: the push to a loaded standby went quiet and rsync gave up. Its message went with the stage folder.
case "\${@: -1}" in *:*/t1/.incoming/*) if [ '${kind}' = push-cut ] && [ ! -f '${root}/cut' ]; then
  touch '${root}/cut'; echo 'rsync error: timeout in data send/receive (code 30)' >&2; exit 30; fi;; esac
# the step's own words must win over those of an earlier step, and the first failed step over a later one
if [ '${kind}' = apply-cut ] && [ "\${@: -1}" = "$HQ_BACKUP_MIRROR.incoming/" ] && [ ! -f '${root}/cut' ]; then
  touch '${root}/cut'; echo 'rsync: write failed on the mirror: No space left on device (28)' >&2; exit 11; fi
case "\${@: -1}" in */t1-*/elanous/)
  if [ '${kind}' = apply-cut ] && [ ! -f '${root}/noted' ]; then touch '${root}/noted'; '${realRsync}' "$@"; echo 'file has vanished: payload/lock' >&2; exit 24; fi
  if [ '${kind}' = stage-then-hash ] && [ ! -f '${root}/cut' ]; then touch '${root}/cut' '${root}/nohash'; echo 'rsync: read errors mapping payload/a: Input/output error (5)' >&2; exit 23; fi;;
esac
exec '${realRsync}' "$@"
`);
  for (const name of ['shasum', 'sha1sum']) {
    const real = Bun.which(name);
    if (!real) continue;
    put(join(bin, name), `#!/bin/bash\nif [ -f '${root}/nohash' ]; then rm -f '${root}/nohash'; printf 'checksum tool stopped: %02400d\\n' 0 >&2; exit 1; fi\nexec '${real}' "$@"\n`);
    chmodSync(join(bin, name), 0o755);
  }
  chmodSync(join(bin, 'rsync'), 0o755);
  // Execute the actual remote branch through an isolated local SSH transport.
  put(join(bin, 'ssh'), '#!/bin/bash\nwhile [ "$1" = -o ]; do shift 2; done\nshift\nexec /bin/bash -c "$*"\n');
  chmodSync(join(bin, 'ssh'), 0o755);
  const deps = {
    now: () => now, age: () => age, target: () => 'standby-a', hosts: () => hosts,
    send: (args: string[]) => { calls.push(args); return { code: failed && args[0] !== 'fed' ? 1 : 0, out: JSON.stringify({ mailId: failed ? null : 1 }), err: failed ? 'synthetic transport unavailable' : '' }; },
    copy: async (name: string, timeoutMs: number) => {
      copies.push(name);
      const r = await boundedCopy(join(repo, 'scripts/hq-survival-backup.sh'), { ...process.env, HOME: root, PATH: `${bin}:${process.env.PATH}`,
        HQ_BACKUP_SRC: src, HQ_BACKUP_HQ: root, HQ_BACKUP_WORK: join(root, 'work'), HQ_BACKUP_LEDGER: ledger,
        HQ_BACKUP_GRAPH_FILE: join(root, 'graph.json'), HQ_BACKUP_LOCAL_MODE: kind === 'overload' || kind === 'push-cut' ? '0' : '1', HQ_BACKUP_PEER: name,
        HQ_BACKUP_STANDBY_ROOT: join(root, name, 'tiers'), HQ_BACKUP_MIRROR: mirror(name), HQ_FORCE_APPLY_MIRROR: '1',
      }, timeoutMs);
      age = existsSync(ledger) ? mirrorAgeMin(readFileSync(ledger, 'utf8'), now) : null;
      if (kind === 'long-step' && copies.length === 1) rmSync(join(src, longDbRel), { force: true });
      return r;
    },
  };
  const tick = () => recoverMirror(join(root, 'recovery'), raw.rpo.mirror_min, policy, deps);
  try {
    if (kind === 'overload') hosts[0] = host('standby-a', policy.loadRatio * 2);
    await tick();
    const firstIncident = JSON.parse(readFileSync(join(root, 'recovery/incident.json'), 'utf8'));
    const preserved = readdirSync(join(root, 'standby-a')).some(name => existsSync(join(root, 'standby-a', name, 'last-good')));
    const unpublished = !existsSync(join(mirror('standby-a'), 'payload/b'));
    const partialKept = existsSync(join(mirror('standby-a') + '.incoming', 'payload/a'));
    const firstCalls = calls.length;
    await tick(); // no immediate copy retry or notification retry
    const backoff = calls.length === firstCalls;
    failed = false; now += policy.backoffMs;
    hosts = hosts.map(h => ({ ...h, loadAt: new Date(now).toISOString() }));
    await tick(); await tick();
    const events = readFileSync(join(root, 'recovery/events.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
    const state = JSON.parse(readFileSync(join(root, 'recovery/incident.json'), 'utf8'));
    const target = kind === 'overload' ? 'standby-b' : 'standby-a';
    // The first row that copied: a run also writes a row about old work folders, and every copy row ends with the time of its steps.
    const copyRow = (readFileSync(ledger, 'utf8').split('\n').find(l => l.split('\t')[2] === 't1') ?? '').replace(/ timings=\S*$/u, '');
    // the event, the ledger and the mail all say the same first failure
    const said = (first: RegExp, never: RegExp) => copies.length === 2 && [events.find(e => e.event === 'copy').data.reason, copyRow, calls[0]!.join(' ')]
      .every((text, i) => first.test(text) && (i === 0 || !never.test(text)));
    const fullStep = copyRow.includes('step=') ? copyRow.slice(copyRow.indexOf('step=')) : '';
    const checks = {
      recovered: state.closed === true && age !== null && age <= raw.rpo.mirror_min,
      complete: readFileSync(join(mirror(target), 'payload/b'), 'utf8') === 'new-b',
      retained: kind === 'overload' ? existsSync(join(mirror('standby-a'), 'last-good')) : preserved,
      edge: kind === 'overrun' ? copies.length === 1 : kind === 'killed' ? unpublished && partialKept && copies.length === 2
        : kind === 'push-cut' ? copies.length === 2 && [events.find(e => e.event === 'copy').data.reason, readFileSync(ledger, 'utf8'), calls[0]!.join(' ')]
          .every(said => /step=push after \d+s: .*timeout in data send\/receive \(code 30\).* · peer /u.test(said)) && calls[0]!.join(' ').includes('recovery copy 1 of')
        : kind === 'apply-cut' ? said(/step=apply after \d+s: .*No space left on device \(28\)/u, /vanished/u)
        : kind === 'stage-then-hash' ? said(/step=stage after \d+s: .*Input\/output error \(5\)/u, /step=hash/u)
        : kind === 'long-step' ? copies.length === 2 && fullStep.startsWith('step=snapshot:') && fullStep.length > 600
          && events.find(e => e.event === 'copy').data.reason.split('\n').includes(fullStep)
          && String(firstIncident.lastCopy ?? '').includes(fullStep) && calls[0]!.join(' ').includes(fullStep)
        : kind === 'overload' ? copies.join(',') === 'standby-b' && events.some(e => e.event === 'retargeted')
        : backoff && events.some(e => e.data.reason === 'missing OP mail receipt') && events.some(e => e.event === 'send-failed' && e.data.reason === 'synthetic transport unavailable'),
      oneAlert: events.filter(e => e.event === 'sent').length === 1 && !calls.some(c => c[0] === 'notify'),
    };
    return { ok: Object.values(checks).every(Boolean), checks };
  } finally { rmSync(root, { recursive: true, force: true }); }
}
export const simWorldScenarios: readonly SimWorldScenario[] = (['overrun', 'killed', 'overload', 'send-failed', 'push-cut', 'apply-cut', 'stage-then-hash', 'long-step'] as const).map(kind => ({
  id: kind === 'overrun' ? id : `${id}-${kind}`, title: `Mirror recovery: ${kind}`,
  async run(ctx) { const r = await scene(kind); ctx.recorder.event('mirror-recovery', r.checks); return r.ok ? { ok: true } : { ok: false, diff: JSON.stringify(r.checks) }; },
}));
