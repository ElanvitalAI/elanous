import { describe, expect, test } from 'bun:test';
import { stepCaption } from './browser-step-caption.js';

describe('stepCaption', () => {
  test('uses the action and target', () => {
    expect(stepCaption({ action: 'click', target: 'Add to cart' })).toBe('Click "Add to cart"');
    expect(stepCaption({ action: 'scroll' })).toBe('Scroll');
  });
  test('waits for irreversible steps', () => {
    expect(stepCaption({ action: 'click', target: 'Buy', irreversible: true })).toBe('Waiting for you');
  });
  test('never renders a secret target', () => {
    expect(stepCaption({ action: 'type', target: '123456', secret: true })).toBe('Type');
  });
});
