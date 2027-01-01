import { expect, test } from 'bun:test';
import { getReceiverOffer, receiverOffers } from './export-receivers.js';
import { loadExportReceiver, saveExportReceiver } from '../../../../../src/design/docs/out/export-memory.js';

test('receiver offers state honestly which writers are unavailable', () => {
  expect(receiverOffers).toEqual([
    { receiver: 'pdf', available: false, status: '곧' },
    { receiver: 'docx', available: false, status: '곧' },
    { receiver: 'hwpx', available: false, status: '곧' },
    { receiver: 'workbook', available: true, status: 'Available' },
  ]);
  expect(getReceiverOffer('pdf')).toEqual({ receiver: 'pdf', available: false, status: '곧' });
});

test('receiver selection persists per project and rejects invalid input', () => {
  const values = new Map<string, string>();
  const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
  saveExportReceiver(storage, 'first', 'pdf');
  saveExportReceiver(storage, 'second', 'hwpx');
  saveExportReceiver(storage, 'first', 'docx');
  expect(loadExportReceiver(storage, 'first')).toBe('docx');
  expect(loadExportReceiver(storage, 'second')).toBe('hwpx');
  expect(loadExportReceiver(storage, 'other')).toBeNull();
  values.set('design.export.receiver:first', 'unknown');
  expect(loadExportReceiver(storage, 'first')).toBeNull();
  expect(() => saveExportReceiver(storage, '', 'pdf')).toThrow('Project is required');
  expect(() => loadExportReceiver({ ...storage, getItem: () => { throw new Error('read failed'); } }, 'first')).toThrow('read failed');
});
