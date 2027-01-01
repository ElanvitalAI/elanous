import { expect, test } from 'bun:test';
import { createPreviewData } from './preview-data.js';

test('preview reads live data but writes only to its own overlay', () => {
  const storage = new Map([['booking.reservations', '["Ada"]']]);
  const live = { getItem: (key: string) => storage.get(key) ?? null };
  const preview = createPreviewData(live);
  expect(preview.kept('booking.reservations')).toEqual(['Ada']);
  expect(preview.keep('booking.reservations', ['Grace'])).toBe(true);
  expect(preview.kept('booking.reservations')).toEqual(['Grace']);
  expect(storage.get('booking.reservations')).toBe('["Ada"]');
  expect(createPreviewData(live).kept('booking.reservations')).toEqual(['Ada']);
  expect(preview.kept('missing')).toBeNull();
});
