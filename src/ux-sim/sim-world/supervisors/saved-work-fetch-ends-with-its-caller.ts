import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { liveFetchCheckpointsAsync } from '../../../kit/fleet-conductor/spot-checkpoint-hq.js';
import { loadSpotCheckpointPolicy, spotCheckpointPolicyPath } from '../../../worker/spot-checkpoint.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SAVED-WORK-FETCH-ENDS-WITH-ITS-CALLER',
  title: 'An interrupted slow checkpoint fetch leaves saved work intact and can be retried',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'caller-checkpoint'), remote = join(root, 'remote'), store = join(root, 'store');
    const bin = join(root, 'bin'), marker = join(root, 'git-pid'), escaped = join(root, 'escaped-pid'), grandchild = join(root, 'grandchild-pid'), portFile = join(root, 'port'), progress = join(root, 'progress');
    const repo = resolve(import.meta.dir, '../../../..');
    mkdirSync(remote, { recursive: true }); mkdirSync(bin, { recursive: true });
    for (const file of [marker, escaped, grandchild, portFile, progress]) rmSync(file, { force: true });
    const policy = loadSpotCheckpointPolicy(spotCheckpointPolicyPath(repo));
    const git = (cwd: string, ...args: string[]) => {
      const r = spawnSync('/usr/bin/git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.test', ...args], { encoding: 'utf8' });
      if (r.status !== 0) throw new Error(`git ${args[0]} failed: ${r.stderr}`);
      return r.stdout.trim();
    };
    git(remote, 'init', '-q');
    writeFileSync(join(remote, 'work.txt'), 'saved before interruption\n');
    git(remote, 'add', 'work.txt'); git(remote, 'commit', '-qm', 'first');
    git(remote, 'update-ref', `${policy.capsule.refPrefix}SAVED`, 'HEAD');
    writeFileSync(join(remote, 'other.txt'), 'another saved checkpoint\n');
    git(remote, 'add', 'other.txt'); git(remote, 'commit', '-qm', 'other');
    git(remote, 'update-ref', `${policy.capsule.refPrefix}KEPT`, 'HEAD');
    const input = { policy, storeAbs: store, objectsFromAbs: repo, remoteRepo: '', url: () => remote };
    const first = await liveFetchCheckpointsAsync('slow', input);
    if (!first.ok || first.refs.length !== 2) return simWorldFailure('the first saved work is fetched', JSON.stringify(first));
    const oldHead = first.refs.find(ref => ref.goal === 'SAVED')?.head, keptHead = first.refs.find(ref => ref.goal === 'KEPT')?.head;
    if (!oldHead || !keptHead) return simWorldFailure('both original checkpoints are present', JSON.stringify(first));
    writeFileSync(join(remote, 'work.txt'), 'saved after interruption\n');
    // source: 내부 문서 `SIMKIT`; incompressible data makes the real pack transfer observable before it completes.
    const large = randomBytes(2 * 1024 * 1024);
    writeFileSync(join(remote, 'large.bin'), large);
    git(remote, 'add', 'work.txt', 'large.bin'); git(remote, 'commit', '-qm', 'second');
    git(remote, 'update-ref', `${policy.capsule.refPrefix}SAVED`, 'HEAD');
    const newHead = git(remote, 'rev-parse', 'HEAD'), blob = git(remote, 'rev-parse', 'HEAD:large.bin');
    // A real git daemon serves the repository; this device relays its response slowly enough to interrupt a live pack transfer.
    const proxy = `import os,socket,subprocess,sys,threading,time\nroot,portfile,progress=sys.argv[1:]\ns=socket.socket(); s.bind(('127.0.0.1',0)); s.listen(8)\nopen(portfile,'w').write(str(s.getsockname()[1]))\ndef serve(c):\n p=subprocess.Popen(['/usr/bin/git','daemon','--inetd','--export-all','--base-path='+root],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL)\n def request():\n  try:\n   while True:\n    b=c.recv(65536)\n    if not b: break\n    p.stdin.write(b); p.stdin.flush()\n  except (OSError,BrokenPipeError): pass\n  finally: p.stdin.close()\n threading.Thread(target=request,daemon=True).start()\n sent=0\n try:\n  while True:\n   b=os.read(p.stdout.fileno(),4096)\n   if not b: break\n   c.sendall(b); sent+=len(b)\n   if sent>=131072 and not os.path.exists(progress):\n    open(progress+'.tmp','w').write(str(sent)); os.replace(progress+'.tmp',progress)\n   time.sleep(0.02) # wait so the caller can interrupt a partially received pack\n except (OSError,BrokenPipeError): pass\n finally:\n  c.close(); p.terminate(); p.wait()\nwhile True:\n c,_=s.accept(); threading.Thread(target=serve,args=(c,),daemon=True).start()\n`;
    writeFileSync(join(root, 'proxy.py'), proxy);
    const server = Bun.spawn(['/usr/bin/python3', join(root, 'proxy.py'), root, portFile, progress], { detached: true, stdout: 'ignore', stderr: 'ignore' });
    let caller: ReturnType<typeof Bun.spawn> | undefined, pids: number[] = [];
    const running = (pid: number) => {
      try {
        process.kill(pid, 0);
        // A killed orphan can remain a zombie until init reaps it; it is no longer executing.
        const stat = `/proc/${pid}/stat`;
        return !existsSync(stat) || !/^\d+ \(.*\) Z /.test(readFileSync(stat, 'utf8'));
      } catch { return false; }
    };
    const partialPack = () => {
      const dir = join(store, 'objects', 'pack');
      return existsSync(dir) && readdirSync(dir).some(name => name.startsWith('tmp_pack_') && statSync(join(dir, name)).size > 0);
    };
    try {
      // source: 내부 문서 `SIMKIT`; wait for the server to bind, rather than guessing a startup delay.
      const bindDeadline = Date.now() + 4000;
      while (!existsSync(portFile) && Date.now() < bindDeadline) await Bun.sleep(20); // wait for server startup
      if (!existsSync(portFile)) return simWorldFailure('the slow server starts', 'missing port');
      const url = `git://127.0.0.1:${readFileSync(portFile, 'utf8').trim()}/remote`;
      // source: 내부 문서 `SIMKIT`; the fake transport adds a long-lived descendant outside Git's process group.
      // The sleep holds that descendant open until the caller is cut; the wrapper then execs the real Git command.
      writeFileSync(join(bin, 'git'), `#!/bin/sh\ncase " $* " in *" fetch "*) /usr/bin/setsid /bin/sh -c '/bin/sleep 30 & echo $! > "$1"; wait' _ '${grandchild}' >/dev/null 2>&1 & echo $! > '${escaped}'; echo $$ > '${marker}';; esac\nexec /usr/bin/git "$@"\n`);
      chmodSync(join(bin, 'git'), 0o755);
      const module = join(repo, 'src/kit/fleet-conductor/spot-checkpoint-hq.ts');
      const policyModule = join(repo, 'src/worker/spot-checkpoint.ts');
      const script = `import {liveFetchCheckpointsAsync} from ${JSON.stringify(module)}; import {loadSpotCheckpointPolicy,spotCheckpointPolicyPath} from ${JSON.stringify(policyModule)}; const policy=loadSpotCheckpointPolicy(spotCheckpointPolicyPath(${JSON.stringify(repo)})); await liveFetchCheckpointsAsync('slow',{policy,storeAbs:${JSON.stringify(store)},objectsFromAbs:${JSON.stringify(repo)},remoteRepo:'',url:()=>${JSON.stringify(url)}});`;
      // Force Git to keep incoming objects in a pack, making the in-progress write observable.
      caller = Bun.spawn([process.execPath, '-e', script], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'fetch.unpackLimit', GIT_CONFIG_VALUE_0: '1' }, stdout: 'ignore', stderr: 'ignore' });
      // source: 내부 문서 `SIMKIT`; wait for both real server bytes and a partially written object pack.
      const transferDeadline = Date.now() + 12000;
      while ((!existsSync(marker) || !existsSync(grandchild) || !existsSync(progress) || !partialPack()) && Date.now() < transferDeadline) await Bun.sleep(20); // wait for the descendant and an observable partial pack
      if (!existsSync(progress) || Number(readFileSync(progress, 'utf8')) < 131072) return simWorldFailure('A server that sends its saved work so slowly that the caller stops waiting', 'no slow server transfer observed');
      const partialObjectsWritten = partialPack();
      if (!existsSync(marker) || !partialObjectsWritten) return simWorldFailure('the fetch has already written objects', 'no partial pack observed');
      const gitPid = Number(readFileSync(marker, 'utf8'));
      const ps = spawnSync('ps', ['-eo', 'pid=,ppid=,pgid='], { encoding: 'utf8' });
      if (ps.status !== 0) return simWorldFailure('the fetch process tree is observable', ps.stderr);
      const rows = ps.stdout.trim().split('\n').map(line => line.trim().split(/\s+/).map(Number));
      const group = rows.find(row => row[0] === gitPid)?.[2];
      if (!group || !existsSync(escaped) || !existsSync(grandchild)) return simWorldFailure('the git process and its detached descendants are running', String(gitPid));
      const escapedPid = Number(readFileSync(escaped, 'utf8')), grandchildPid = Number(readFileSync(grandchild, 'utf8'));
      const detached = rows.find(row => row[0] === escapedPid), deeper = rows.find(row => row[0] === grandchildPid);
      if (!detached || detached[1] !== gitPid || detached[2] === group || !deeper || deeper[1] !== escapedPid || deeper[2] === group) return simWorldFailure('a git child and grandchild run outside its process group', JSON.stringify({ detached, deeper }));
      const descendants = new Set([gitPid]);
      let changed = true;
      while (changed) {
        changed = false;
        for (const [pid, parent] of rows) if (pid && parent && descendants.has(parent) && !descendants.has(pid)) { descendants.add(pid); changed = true; }
      }
      pids = [...new Set([...rows.filter(row => row[2] === group).map(row => row[0]!), ...descendants])];
      if (!descendants.has(escapedPid) || !descendants.has(grandchildPid)) return simWorldFailure('the detached processes are git descendants', JSON.stringify([escapedPid, grandchildPid]));
      const stoppedAt = Date.now(); caller.kill('SIGKILL'); await caller.exited;
      // source: 내부 문서 `SIMKIT`; follow new children of the observed tree until every recorded process exits, within five seconds.
      while (Date.now() - stoppedAt < 5000) {
        const observed = spawnSync('ps', ['-eo', 'pid=,ppid='], { encoding: 'utf8' });
        if (observed.status !== 0) return simWorldFailure('the descendants remain observable during shutdown', observed.stderr);
        const liveRows = observed.stdout.trim().split('\n').map(line => line.trim().split(/\s+/).map(Number));
        let added = true;
        while (added) {
          added = false;
          for (const [pid, parent] of liveRows) if (pid && parent && pids.includes(parent) && !pids.includes(pid)) { pids.push(pid); added = true; }
        }
        if (!pids.some(running)) break;
        await Bun.sleep(20); // wait for all observed descendants, including those outside the original group
      }
      const stoppedWithinFiveSeconds = !pids.some(running) && Date.now() - stoppedAt < 5000;
      if (!stoppedWithinFiveSeconds) return simWorldFailure('every observed git descendant, including detached child and grandchild, is gone within 5 seconds', JSON.stringify(pids.filter(running)));
      if (!partialObjectsWritten || git(store, 'rev-parse', `${policy.hq.fetchRefPrefix}slow/SAVED`) !== oldHead || git(store, 'show', `${oldHead}:work.txt`) !== 'saved before interruption' || git(store, 'rev-parse', `${policy.hq.fetchRefPrefix}slow/KEPT`) !== keptHead || git(store, 'show', `${keptHead}:other.txt`) !== 'another saved checkpoint') return simWorldFailure('The fetch had already written objects: nothing that was saved before is lost or changed', 'old work differs');
      const again = await liveFetchCheckpointsAsync('slow', input);
      // source: 내부 문서 `SIMKIT`; allow the entire 2 MiB blob to be read for byte-for-byte verification.
      const restored = spawnSync('/usr/bin/git', ['-C', store, 'cat-file', 'blob', blob], { maxBuffer: 3 * 1024 * 1024 });
      if (!stoppedWithinFiveSeconds || !again.ok || again.refs.length !== 2 || again.refs.find(ref => ref.goal === 'SAVED')?.head !== newHead || again.refs.find(ref => ref.goal === 'KEPT')?.head !== keptHead || git(store, 'show', `${newHead}:work.txt`) !== 'saved after interruption' || git(store, 'rev-parse', `${newHead}:large.bin`) !== blob || restored.status !== 0 || !restored.stdout.equals(large)) return simWorldFailure("The caller stops waiting: its git child and that child's children are gone within 5 seconds, and the next round fetches the same work completely; every observed git descendant, including detached child and grandchild, is gone within 5 seconds", JSON.stringify(again));
      ctx.recorder.event('caller-ended-checkpoint', { stopped: true, partialPack: true, retried: true });
      return { ok: true };
    } finally {
      caller?.kill('SIGKILL');
      for (const file of [escaped, grandchild]) if (existsSync(file)) pids.push(Number(readFileSync(file, 'utf8')));
      for (const pid of pids) if (pid > 0 && running(pid)) try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
      try { process.kill(-server.pid, 'SIGKILL'); } catch { /* server already stopped */ }
    }
  },
}];
