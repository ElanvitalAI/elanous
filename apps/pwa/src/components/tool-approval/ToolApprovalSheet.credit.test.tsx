import { test, expect } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { BrowserCreditPriceDetails } from './ToolApprovalSheet';
import { screenWords } from '@/lib/screen-words';

for (const korean of [false, true]) test(`credit card quotes the exact page price and balance (${korean ? 'Korean' : 'English'})`, () => {
  const words = (text: string, values = {}) => screenWords(text, korean, values);
  const html = renderToStaticMarkup(createElement(BrowserCreditPriceDetails, {
    credit: { price: '1,250 credits', remaining: '2,500 credits', previouslyPressed: true }, words,
  }));
  expect(html).toContain('1,250 credits'); expect(html).toContain('2,500 credits');
  expect(html).toContain(korean ? '사용할까요?' : 'Spend');
  expect(html).toContain(korean ? '전에 누른 버튼' : 'pressed before');
  const unknown = renderToStaticMarkup(createElement(BrowserCreditPriceDetails, { credit: { previouslyPressed: false }, words }));
  expect(unknown).toContain(korean ? '가격이 표시되지 않았습니다' : 'The price is not shown');
  expect(unknown).not.toContain('Spend 0');
});
