import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { intakeOrganMail, prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { convenerOf, loadOrgans } from '../../../kit/elan-organ/spec.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import { remoteHandWrapper } from '../../../kit/remote-hand/index.js';
import { hostPath, hostPathAbsolute } from '../../../worker/host-layout.js';
import type { SimWorldScenario } from '../types.js';

const body = '[OP · 오더 · 기한 30분 · 다음 틱 검증] 원격 손 ssh 문 우회 1.2코어(bun 4개 · sshd-session 자식) — 넥서스 원격 문(403) 수리가 주범 · 칸 HQ-REMOTE-HANDS-403-SSH-FALLBACK · 손 TUI 정리 아님 · 승격 아님 · HQ load/cpu 2.94 · causes worktrees@OP=114 · ssh-fallback=1.2';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-424293', title: 'TC checks the actual gate outcome before attributing SSH load to Nexus',
  async run(ctx) {
    const organ = loadOrgans().find(e => e.spec?.id === 'tc')?.spec;
    if (!organ) return { ok: false, diff: 'TC organ missing' };
    const mail = { id: 424293, from: 'OP', kind: 'request', at: '2026-12-18T20:00:00Z', body };
    const goals: string[] = [];
    let seen = false;
    const port = ctx.recorder.wrapSeams({
      unread: () => [mail], reply: () => {}, ack: (_address: string, id: number) => { seen ||= id === mail.id; },
      fileGoal: (id: string, _title: string, owner: string, source: number | string, text: string) => {
        goals.push(text);
        return id;
      },
    });
    for (const at of ['2026-12-18T20:05:00Z', '2026-12-18T20:15:00Z'])
      intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, new Date(at), port);
    const row = readRx(prescriptionsPath(ctx.universeRoot, organ.id)).find(r => r.id === 'tc:mail#424293');
    if (row?.due !== '2026-12-18T20:30:00.000Z' || row.status !== 'open' || row.door !== 'fleet-goal' || row.actor !== 'DSP' || row.symptom !== `mail #424293 from OP: ${body.slice(0, 160)}` || !row.why?.includes('cause not known') || goals.length || seen)
      return { ok: false, diff: 'lost order, duplicate delegation or deadline drift' };

    // Only the transports are doubles. A concurrent lease lookup publishes a new holder during curl.
    const home = ctx.universeRoot;
    const cache = hostPathAbsolute(hostPath('hq', { id: 'holder' }), home);
    mkdirSync(dirname(cache), { recursive: true });
    const wrapper = join(home, 'wrapper');
    writeFileSync(wrapper, remoteHandWrapper('old', 'HAND-TEST', home, { gateDomain: 'example.test' }));
    writeFileSync(join(home, 'ssh'), '#!/bin/sh\necho ssh >> "$HOME/hops"\necho fallback\n', { mode: 0o700 });
    writeFileSync(join(home, 'curl'), `#!/bin/sh
while [ "$#" -gt 1 ]; do
  case "$1" in -D) headers=$2 ;; -o) output=$2 ;; esac
  shift
done
: > "$headers"
case "$1" in
  https://old.example.test:*/hq/q)
    echo old >> "$HOME/hops"
    echo "$NEXT" > "$LEASE"
    echo "$STATUS" ;;
  https://new.example.test:*/hq/q)
    echo new >> "$HOME/hops"
    echo 'x-eln-exit: 0' > "$headers"
    echo recovered > "$output"
    echo 200 ;;
esac
`, { mode: 0o700 });
    const run = (next: string, args: string[], status = '403', pinned = false) => {
      writeFileSync(cache, 'old\n');
      writeFileSync(join(home, 'hops'), '');
      const p = Bun.spawnSync(['bash', wrapper, ...args], {
        env: { HOME: home, TMPDIR: home, PATH: home + ':' + process.env.PATH, NEXT: next, LEASE: cache, STATUS: status,
          ...(pinned ? { ELANOUS_HQ_HOLDER: 'old' } : {}) },
      });
      const hops = readFileSync(join(home, 'hops'), 'utf8').trim().split('\n').join(',');
      return [p.exitCode, p.stdout.toString().trim(), hops].join('/');
    };
    const query = ['work', 'next'];
    const cases = [
      [run('new', query), '0/recovered/old,new'],
      [run('old', query), '0/fallback/old,ssh'],
      [run('new', query, '403', true), '0/fallback/old,ssh'],
      [run('new', query, '503'), '0/fallback/old,ssh'],
      [run('old', ['msg', 'post']), '0/fallback/ssh'],
    ];
    if (cases.some(([actual, expected]) => actual !== expected))
      return { ok: false, diff: JSON.stringify(cases) };
    const audit = readFileSync(join(home, '.elanous', 'hq-binding', 'forward.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    if (audit.map(r => r.transport + ':' + r.gateStatus).join('|') !== 'gate:403,200|ssh:403|ssh:403|ssh:503|ssh:none')
      return { ok: false, diff: 'missing gate attempt history' };
    if (!['gateStatus', 'forward.jsonl', '/hq/mail/stream', '다음 틱', '승격 금지'].every(s => row.why?.includes(s)))
      return { ok: false, diff: 'TC missing next-tick audit checks' };
    return { ok: true };
  },
}];
