import { readRx } from '../../../kit/elan-ledger/index.js';
import { prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { intakeOrganMail } from '../../../kit/elan-organ/coordinator-observe.js';
import { convenerOf, loadOrgans } from '../../../kit/elan-organ/spec.js';
import { loadSimEvidencePolicy, passingSimSeed } from '../../../kit/requirement-judge/sim-evidence.js';
import { sceneRunArgv } from '../../../kit/requirement-judge/sim-run.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-482217', title: 'Mail intake preserves the requested simulation boundary',
  async run(ctx) {
    const organ = loadOrgans().find(e => e.spec?.id === 'tc')?.spec;
    if (!organ) return { ok: false, diff: 'TC organ missing' };
    const body = '[판정 집사 · 시뮬/E4 영수] TC-MAIL-425266: 시뮬 영수 미충족 — 장면 TC-MAIL-425266 영수 없음(같은 PR head 의 sim world summary). 판정 집사가 접수처에 장면 의뢰: 의뢰 sim-scene-ac8a31c69f880639 접수 — 남은 실행: eln --test sim world run supervisors --seed 1..5 --engine both --only TC-MAIL-425266 --run-id 48110-96fcb8cd521e-s1..5-TC-MAIL-425266 · 영수가 붙으면 다음 틱에 자동 서명.';
    const mail = { id: 482217, from: 'OP', kind: 'request', at: '2026-12-18T00:30:00Z', body };
    const goals: { id: string; body: string }[] = [];
    let acked = false; let replies = 0;
    const port = ctx.recorder.wrapSeams({ unread: () => acked ? [] : [mail], ack: () => { acked = true; }, reply: () => { replies++; },
      fileGoal: (id: string, _title: string, _owner: string, _mail: number | string, text: string) => { goals.push({ id, body: text }); return id; } });
    const tick = () => intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, new Date(mail.at), port);
    tick(); tick();
    const mailRows = readRx(prescriptionsPath(ctx.universeRoot, organ.id)).filter(r => r.id === 'tc:mail#482217');
    if (acked || replies || goals.length || mailRows.length !== 1 || mailRows[0]?.status !== 'open' || !mailRows[0]?.why?.includes('cause not known'))
      return { ok: false, diff: 'Expected unread mail and one open row without a cell or reply' };
    const policy = loadSimEvidencePolicy();
    const argv = sceneRunArgv(policy, 'supervisors', 'TC-MAIL-425266', 48110, '96fcb8cd521e' + 'a'.repeat(28));
    const ids = argv.map(row => row[row.indexOf('--run-id') + 1]);
    if (ids.join(',') !== '48110-96fcb8cd521e-s1-TC-MAIL-425266,48110-96fcb8cd521e-s2-TC-MAIL-425266,48110-96fcb8cd521e-s3-TC-MAIL-425266,48110-96fcb8cd521e-s4-TC-MAIL-425266,48110-96fcb8cd521e-s5-TC-MAIL-425266' ||
        argv.some(row => row[row.indexOf('--engine') + 1] !== 'both'))
      return { ok: false, diff: 'requested runs must bind five seeds and both engines' };
    const expected = { runId: '48110-96fcb8cd521e-s1-TC-MAIL-425266', head: '96fcb8cd521e' + 'a'.repeat(28), scene: 'TC-MAIL-425266', world: 'supervisors', seed: 1 };
    if (passingSimSeed('', expected, policy) || passingSimSeed('broken', expected, policy) || passingSimSeed('{}', expected, policy))
      return { ok: false, diff: 'missing or broken summaries must not pass' };
    return { ok: true };
  },
}];
