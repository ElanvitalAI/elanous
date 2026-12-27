import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as config from '../../../elanous-config-dir.js';
import { add } from '../../../release-loop/feature-store.js';
import { createHqGate } from '../../../kit/hq-query-gate/index.js';
import { createViews } from '../../../kit/hq-query-gate/views.js';
import { remoteHandWrapper } from '../../../kit/remote-hand/index.js';
import { refreshHandWrapper } from '../../../kit/remote-hand/wrapper-refresh.js';
import { handReadFacts } from '../../../kit/remote-hand/read-facts.js';

test('HAND-HQ-READ-VIA-HUB | claim, parked, mail and work pull, outage and recovery', async () => {
  const home = mkdtempSync(join('/tmp', 'hand-hub-')), root = join(home, 'hq');
  const prev = config.getElanousConfigDirOverride(), source = config.getElanousConfigDirOverrideSource();
  const seat = 'HAND-81', version = '0.0.1', file = join(home, 'eln');
  const views = createViews();
  const gate = createHqGate({
    stateRoot: () => root,
    run: async q => {
      if (q.query === 'checklist-status') return views.read(q);
      if (q.query === 'work-next') return { kind: 'answered', code: 4, stdout: q.seat, stderr: 'WIP', source: 'cache', ageMs: 0 };
      if (q.query === 'hq-tool') return { kind: 'answered', code: 0, stdout: q.runtime, stderr: '', source: 'door', ageMs: 0 };
      throw Error('Unexpected query');
    },
  });
  let down = false;
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch(req) {
    return down ? new Response('busy', { status: 503 }) : gate.handle(req);
  } });
  try {
    config.setElanousConfigDir(root, 'flag');
    for (const owner of [seat, 'HAND-82'])
      add(version, { id: owner, owner, title: owner, updatedBy: 'sim', updatedAt: new Date().toISOString(), status: 'yellow' });
    writeFileSync(file, remoteHandWrapper('fixture', seat, home), { mode: 0o700 });
    expect(refreshHandWrapper(file, { domain: () => 'sim.invalid' }).changed).toBeTrue();
    expect(readFileSync(file, 'utf8')).toContain('GATE_DOMAIN=sim.invalid');
    writeFileSync(join(home, 'ssh'), '#!/bin/sh\necho ssh >> "$HOME/hops"\necho fallback\n', { mode: 0o700 });
    // Route only the expected tailnet URL to the isolated listener. Keep curl and the gate protocol real.
    writeFileSync(join(home, 'curl'), `#!/bin/bash
url="${'$'}{!#}"
[[ "$url" == https://fixture.sim.invalid:*/hq/q ]] || exit 1
shift_count=$(( $# - 1 ))
exec /usr/bin/curl "${'$'}{@:1:shift_count}" "${server.url.origin}/hq/q"
`, { mode: 0o700 });
    const run = async (...args: string[]) => {
      const p = Bun.spawn([file, ...args], { env: { HOME: home, PATH: home + ':/usr/bin:/bin',
        ELANOUS_HQ_HOLDER: 'fixture' }, stdout: 'pipe', stderr: 'pipe' });
      return Promise.all([p.exited, new Response(p.stdout).text(), new Response(p.stderr).text()]);
    };
    const board = ['release', 'checklist', 'status', '--version', version, '--json'];
    const [code, out] = await run(...board, '--owner', seat);
    expect([code, out.includes('fallback')]).toEqual([0, false]);
    expect(JSON.parse(out).items.map((i: { id: string }) => i.id)).toEqual([seat]);
    expect(JSON.parse((await run(...board))[1]).items).toHaveLength(2);
    for (const tool of ['work-cells', 'seat-mail-read'])
      expect(await run('work', 'hq-tool', tool, '--args-b64', 'e30=')).toEqual([0, tool, '']);
    expect(await run('work', 'next')).toEqual([4, seat, 'WIP']);
    expect(existsSync(join(home, 'hops'))).toBeFalse();
    const audit = () => readFileSync(join(home, '.elanous/hq-binding/forward.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
    expect(audit().map(r => r.transport)).toEqual(Array(5).fill('gate'));
    down = true;
    expect(await run(...board)).toEqual([0, 'fallback\n', '']);
    expect(readFileSync(join(home, 'hops'), 'utf8')).toBe('ssh\n');
    expect(audit().at(-1)).toMatchObject({ seat, read: 'checklist-status', transport: 'ssh', gateStatus: '503', sshFallback: 1 });
    down = false;
    for (let i = 0; i < 2; i++) expect(await run('work', 'next')).toEqual([4, seat, 'WIP']);
    expect(handReadFacts(root)).toEqual([expect.stringMatching(/^HQ reads HAND-81@\S+ sshFallbacks=1 /)]);
  } finally {
    server.stop(true);
    views.close();
    if (prev) config.setElanousConfigDir(prev, source); else config.resetElanousConfigDir();
    rmSync(home, { recursive: true, force: true });
  }
});
