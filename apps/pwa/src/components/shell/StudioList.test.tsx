import { expect, test } from 'bun:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { StudioList } from './StudioList';

test('closed studios explain company and paid access in the screen language', () => {
  const studios = [
    { id: 'company', name: { en: 'Company' }, missingPacks: [], accessDecision: { allowed: false, reason: 'This studio opens in a company workspace.' } },
    { id: 'paid', name: { en: 'Paid' }, missingPacks: [], accessDecision: { allowed: false, reason: 'This needs the pro plan.' } },
  ];
  const ko = renderToStaticMarkup(<StudioList studios={studios} korean />);
  expect(ko).toContain('이 스튜디오는 회사 작업 공간에서 열립니다.');
  expect(ko).toContain('이 스튜디오에는 pro 요금제가 필요합니다.');
  const en = renderToStaticMarkup(<StudioList studios={studios} />);
  expect(en).toContain('This studio opens in a company workspace.');
  expect(en).toContain('This needs the pro plan.');
});
