import { expect, test } from 'bun:test';
import { planLines } from './plan-lines.js';

test('server usage and limits win per value while missing values use local facts', () => {
  const lines = planLines(
    { appSlotsUsed: 1, appSlotsMax: 3, storageBytes: 1024 ** 3, serverUnavailable: false },
    { appSlotsUsed: 2, appSlotsMax: 2, storageBytes: 0, monthlyDownloadBytes: 0 },
  );
  // source: #66973 (graphs/policies/member-app-plan.yaml)
  expect(lines.find(line => line.id === 'app-slots')).toMatchObject({ source: 'server', limit: 3 });
  // source: #66973 (graphs/policies/member-app-plan.yaml)
  expect(lines.find(line => line.id === 'storage')).toMatchObject({ source: 'server', limit: 1073741824 });
  // source: #66973 (graphs/policies/member-app-plan.yaml)
  expect(lines.find(line => line.id === 'monthly-downloads')).toMatchObject({ source: 'this computer', limit: 3221225472 });
});

test('a third-app publication shows both used slots and choices before confirmation', () => {
  const lines = planLines(null, { appSlotsUsed: 2 }, true);
  expect(lines.find(line => line.id === 'app-slots')?.text).toContain('공개 앱 2개 중 2개 사용');
  expect(lines.find(line => line.id === 'publication-choice')?.text).toContain('기존 앱을 비공개');
  expect(lines.find(line => line.id === 'publication-choice')?.text).toContain('링크로 게시');
  expect(lines.find(line => line.id === 'publication-choice')?.text).toContain('유료로 이어 쓰기');
  expect(lines.find(line => line.id === 'app-slots')?.text).toContain('서버 확인하지 못함');
});
