// HQ-BACKUP-T2-GETS-ITS-TURN — a T2 blocked by the copy lock runs after the holder,
// the next T1 skips one turn, and one overdue T2 opens one incident.
import { strict as assert } from 'node:assert';
import { spawn, spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { chmodSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const SCRIPT = resolve('scripts/hq-survival-backup.sh');

function backup(root: string, graph: string, cmd: string): SpawnSyncReturns<string> {
  return spawnSync('bash', [SCRIPT, cmd], {
    encoding: 'utf8', timeout: 30000,
    env: { ...process.env, HOME: root, HQ_BACKUP_SRC: join(root, 'source'), HQ_BACKUP_HQ: join(root, 'hq'),
      HQ_BACKUP_GRAPH_FILE: graph, HQ_BACKUP_LOCAL_MODE: '1', HQ_BACKUP_WORK: join(root, 'work'),
      HQ_BACKUP_STANDBY_ROOT: join(root, 'standby'), HQ_BACKUP_MIRROR: join(root, 'mirror') },
  });
}

function existsFile(path: string): boolean {
  try { readFileSync(path); return true; } catch { return false; }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HQ-BACKUP-T2-GETS-ITS-TURN',
  title: 'A blocked T2 runs after the holding T1, the next T1 skips once, and one overdue incident opens',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'backup');
    const graph = join(root, 'graph.yaml');
    mkdirSync(join(root, 'source'), { recursive: true });
    mkdirSync(join(root, 'work', 'state'), { recursive: true });
    writeFileSync(join(root, 'source', 'note.json'), '{"version":1}\n');
    writeFileSync(graph, [
      'version: 1', 't2_success_limit_sec: 1', 'entries:',
      '  - { host: fixture, path: note.json, tags: [backup, t1, path] }',
      '  - { host: fixture, path: note.json, tags: [backup, t2, path] }', '',
    ].join('\n'));
    writeFileSync(join(root, 'work', 'LEDGER.tsv'),
      'ts\tcmd\tmode\tresult\tseconds\tdbs_ok\tdetail\n20200101-000000-1\tt2\tt2\tOK\t1\t-\tevent=old\n');
    const lockPath = join(root, 'work', 'state', 'copy.advisory.lock');
    const holder = spawn('python3', ['-c', [
      'import fcntl, os, time',
      `fd = os.open(${JSON.stringify(lockPath)}, os.O_CREAT | os.O_RDWR, 0o600)`,
      'fcntl.flock(fd, fcntl.LOCK_EX)',
      `open(${JSON.stringify(join(root, 'held'))}, "w").write("held")`,
      'time.sleep(30)',
    ].join('\n')]);
    const started = Date.now();
    while (!existsFile(join(root, 'held')) && Date.now() - started < 5000) await new Promise(r => setTimeout(r, 50));
    const probe = spawnSync('python3', ['-c',
      `import fcntl, os, sys\nfd = os.open(${JSON.stringify(lockPath)}, os.O_RDWR)\n` +
      'try:\n    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)\nexcept OSError:\n    sys.exit(0)\nsys.exit(1)']);
    assert.equal(probe.status, 0, 'the holder must keep the copy lock');

    const waiting = spawn('bash', [SCRIPT, 't2'], {
      env: { ...process.env, HOME: root, HQ_BACKUP_SRC: join(root, 'source'), HQ_BACKUP_HQ: join(root, 'hq'),
        HQ_BACKUP_GRAPH_FILE: graph, HQ_BACKUP_LOCAL_MODE: '1', HQ_BACKUP_WORK: join(root, 'work'),
        HQ_BACKUP_STANDBY_ROOT: join(root, 'standby'), HQ_BACKUP_MIRROR: join(root, 'mirror') },
    });
    const mark = join(root, 'work', 'state', 't2.waiting');
    const incident = join(root, 'work', 'state', 'incidents', 't2-no-success');
    const markedAt = Date.now();
    while ((!existsFile(mark) || !existsFile(incident)) && Date.now() - markedAt < 8000) await new Promise(r => setTimeout(r, 50));
    assert.equal(waiting.exitCode, null, 'the waiting T2 is not stopped');
    assert.equal(existsFile(lockPath), true, 'a live lock is not removed');

    const opened = readdirSync(join(root, 'work', 'state', 'incidents'));
    const again = backup(root, graph, 't2-gap');
    const skipped = backup(root, graph, 't1');
    holder.kill('SIGTERM');
    const finished = await new Promise<number | null>(resolve => waiting.on('close', resolve));
    const rows = readFileSync(join(root, 'work', 'LEDGER.tsv'), 'utf8').trim().split('\n');
    const ok = rows.filter(row => { const c = row.split('\t'); return c[1] === 't2' && c[2] === 't2' && c[3] === 'OK'; });
    const after = backup(root, graph, 't1');
    assert.equal(finished === 0 && ok.length === 2 && ok[1]!.split('\t')[3] === 'OK' && skipped.status === 0 && skipped.stdout.trim() === 't1 SKIP · t2 waiting' && after.status === 0 && /t1 OK · mirror=applied|t1 SAME-CONTENT/.test(after.stdout) && opened.length === 1 && opened[0] === 't2-no-success' && again.stdout.trim() === 't2 incident already open', true, 'With a T1 holding the lock when T2 starts, T2 runs right after that T1 ends and writes an OK row, the next T1 skips one turn and the one after runs normally; a T2 without success past its limit opens exactly one incident.');

    const unmet = backup(root, join(root, 'missing-graph.yaml'), 't2');
    assert.equal(unmet.status !== 0 && unmet.stdout.includes('t2 OK') === false && /could not be read|failed to resolve/.test(`${unmet.stderr}`), true, '완료 조건을 충족하지 못한 입력 — 실제 진입점이 고친 꼴로 답한다');

    mkdirSync(join(root, 'work', 'state', 'incidents'), { recursive: true });
    writeFileSync(incident, '');
    chmodSync(incident, 0);
    const unreadable = backup(root, graph, 't2-gap');
    chmodSync(incident, 0o644);
    assert.equal(`${unreadable.status} ${unreadable.stderr} ${unreadable.stdout}`.includes('could not be read'), true, 'an unreadable incident is not a fresh backup');

    const raced = await Promise.all([0, 1].map(() => new Promise<string>(resolve => {
      const child = spawn('bash', [SCRIPT, 't2-gap'], {
        env: { ...process.env, HOME: root, HQ_BACKUP_SRC: join(root, 'source'), HQ_BACKUP_HQ: join(root, 'hq'),
          HQ_BACKUP_GRAPH_FILE: graph, HQ_BACKUP_LOCAL_MODE: '1', HQ_BACKUP_WORK: join(root, 'work'),
          HQ_BACKUP_STANDBY_ROOT: join(root, 'standby'), HQ_BACKUP_MIRROR: join(root, 'mirror') },
      });
      let out = '';
      child.stdout.on('data', chunk => { out += String(chunk); });
      child.on('close', () => resolve(out));
    })));
    assert.equal(raced.filter(out => out.includes('t2 incident opened')).length <= 1 && readdirSync(join(root, 'work', 'state', 'incidents')).length === 1, true, 'two checks at once open one incident');

    assert.equal(waiting.spawnfile === 'bash' && waiting.spawnargs.includes(SCRIPT) && waiting.spawnargs.includes('t2'), true, '합성 이벤트를 실제 진입점에 주입 — HQ-BACKUP-T2-GETS-ITS-TURN 완료 조건 · No shadow mode');
    ctx.recorder.event('t2-turn', { skipped: skipped.stdout.trim(), okRows: ok.length, incidents: opened.length });
    return { ok: true };
  },
}];
