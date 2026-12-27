// ELAN-ENVELOPE-JUDGE — the first real mission (lecture-prep · 12-06 17:24): the outline body wrote lecture-outline.md and its
// elan-artifact@1 envelope, but its last line did not say «elan-artifact@1» — the pack judge read the reply and failed the Elan
// twice («no heavier organ left»). The judge `envelopes: true` reads the envelopes from the run's bodies (the copilot's rule:
// checked on the files, never on the reply).
import { afterAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultDoneWhenJudge, parseAppliedLesson, runBodyDirs, runEnvelopeIds } from './elan-life';
import { parseElanPack } from './elan-pack';

const dir = mkdtempSync(join(tmpdir(), 'elan-envelope-judge-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test('the second Elan job record names the applied lesson and its first-job source', () => {
  const record = parseAppliedLesson('second job\nApplied lesson: {"text":"keep the receipt visible","sourceJob":"first-job/first-envelope"}');
  expect(record?.text).toBe('keep the receipt visible');
  expect(record?.sourceJob).toBe('first-job/first-envelope');
  expect(parseAppliedLesson('Applied lesson: {"text":"","sourceJob":"first-job/first-envelope"}')).toBeNull();
});

test('the envelope judge reads the bodies, not the reply — the outline body that said it differently passes', async () => {
  const runDir = join(dir, 'run'); const art = join(runDir, 'bodies', 'b1', 'artifacts');
  mkdirSync(art, { recursive: true });
  const pack = parseElanPack(readFileSync(join(import.meta.dir, '..', '..', '..', 'plugins', 'research-brief', 'graphs', 'loop-agents', '_templates', 'report-writer', 'pack.yaml'), 'utf8'), 'report-writer').pack!;
  expect(pack.judges.artifact).toMatchObject({ envelopes: true });
  // 출처: the run-2 body's last line (12-06 17:24 · verb-make-doc launch-ff14…) — no «elan-artifact@1» in it
  const result = { ok: true, summary: '강의안과 산출물 봉투를 작성했습니다. `probe:artifact`라는 별도 검증 도구는 제공되지 않아 실행하지 못했습니다.' };
  // an envelope an earlier attempt left behind is not this attempt's
  mkdirSync(join(runDir, 'bodies', 'b0', 'artifacts'), { recursive: true });
  writeFileSync(join(runDir, 'bodies', 'b0', 'artifacts', 'report.brief.artifact.json'), JSON.stringify({ apiVersion: 'elanous/elan-artifact@1', id: 'report.brief', kind: 'doc', title: 'old', path: 'old.md',
    producedBy: { elan: 'elan-old', template: 'report-writer', role: 'writer' }, version: 1, facts: {} }));
  const since = Date.now() + 1000;
  const ctx = { unit: 'outline', result, pack, world: {} as never, envelopes: () => runEnvelopeIds(runDir, since, ['b1']) };
  expect(await defaultDoneWhenJudge('probe:artifact', ctx)).toMatchObject({ ok: false, evidence: 'artifact: no envelope from this attempt in the bodies' });
  // a sibling unit's body (b1 is not this attempt's) never passes it, even when fresh
  const fresh = join(runDir, 'bodies', 'sib', 'artifacts'); mkdirSync(fresh, { recursive: true });
  const sib = join(fresh, 'lab.sheet.artifact.json');
  writeFileSync(sib, JSON.stringify({ apiVersion: 'elanous/elan-artifact@1', id: 'lab.sheet', kind: 'sheet', title: 'lab', path: 'lab-sheet.csv', producedBy: { elan: 'elan-lab', template: 'lab-sheet-maker', role: 'lab' }, version: 1, facts: {} }));
  utimesSync(sib, new Date(since + 1000), new Date(since + 1000));
  expect(runEnvelopeIds(runDir, since, ['b1'])).toEqual([]);
  expect(runEnvelopeIds(runDir, since, ['sib'])).toEqual(['lab.sheet']);
  expect(runEnvelopeIds(runDir, since, [])).toEqual([]); // no body of its own found = nothing counts (fail closed)
  expect(runBodyDirs(runDir).sort()).toEqual(['b0', 'b1', 'sib']);
  // the reply alone never passes an envelope judge, whatever it says
  expect((await defaultDoneWhenJudge('probe:artifact', { ...ctx, result: { ok: true, summary: 'elan-artifact@1 /tmp/x.artifact.json' } })).ok).toBe(false);
  const later = join(art, 'lecture.outline.artifact.json');
  writeFileSync(later, JSON.stringify({ apiVersion: 'elanous/elan-artifact@1', id: 'lecture.outline', kind: 'doc', title: '강의 개요', path: join(runDir, 'lecture-outline.md'),
    producedBy: { elan: 'elan-lecture-outliner-1', template: 'lecture-outliner', role: 'outline' }, version: 1, facts: { lecture_date: '2027-01-04', duration_min: 180, participants: 13 } }));
  utimesSync(later, new Date(since + 1000), new Date(since + 1000)); // written during this attempt
  expect(await defaultDoneWhenJudge('probe:artifact', ctx)).toMatchObject({ ok: true, evidence: 'artifact: envelopes lecture.outline' });
  // a failed body never passes on an envelope alone
  expect((await defaultDoneWhenJudge('probe:artifact', { ...ctx, result: { ok: false, summary: '' } })).ok).toBe(false);
});
