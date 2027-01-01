import { readdirSync } from 'node:fs';
import { getReceiverOffer, receiverOffers } from '../../../../apps/pwa/src/lib/design/export-receivers.js';
import { loadExportReceiver, saveExportReceiver } from '../../../design/docs/out/export-memory.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCS-RECEIVER-OFFERS-MEMORY',
  title: 'Receiver offers and project selection memory',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('design.docs.receiver', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, saw ${JSON.stringify(actual)}`);
    };
    const beforeFiles = readdirSync(ctx.universeRoot);
    check('unbuilt receivers', receiverOffers, [
      { receiver: 'pdf', available: false, status: '곧' },
      { receiver: 'docx', available: false, status: '곧' },
      { receiver: 'hwpx', available: false, status: '곧' },
      { receiver: 'workbook', available: true, status: 'Available' },
    ]);
    check('pdf offer is unavailable', getReceiverOffer('pdf'), { receiver: 'pdf', available: false, status: '곧' });
    const data = new Map<string, string>();
    const storage = { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value); } };
    saveExportReceiver(storage, 'project A', 'pdf');
    saveExportReceiver(storage, 'project B', 'hwpx');
    saveExportReceiver(storage, 'project A', 'docx');
    check('unavailable offers and last selection by project', { offers: receiverOffers, selections: [loadExportReceiver(storage, 'project A'), loadExportReceiver(storage, 'project B'), loadExportReceiver(storage, 'project C')] }, { offers: [{ receiver: 'pdf', available: false, status: '곧' }, { receiver: 'docx', available: false, status: '곧' }, { receiver: 'hwpx', available: false, status: '곧' }, { receiver: 'workbook', available: true, status: 'Available' }], selections: ['docx', 'hwpx', null] });
    const reloadedStorage = { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value); } };
    const restoredA = loadExportReceiver(reloadedStorage, 'project A');
    const restoredB = loadExportReceiver(reloadedStorage, 'project B');
    check('DOCS-RECEIVER-OFFERS-MEMORY entry-point run', { scenario: ctx.scenarioId, unavailable: receiverOffers.filter(o => !o.available).map(o => [o.receiver, o.status]), restoredOffers: [restoredA ? getReceiverOffer(restoredA) : null, restoredB ? getReceiverOffer(restoredB) : null], filesCreated: readdirSync(ctx.universeRoot).length - beforeFiles.length }, { scenario: 'DOCS-RECEIVER-OFFERS-MEMORY', unavailable: [['pdf', '곧'], ['docx', '곧'], ['hwpx', '곧']], restoredOffers: [{ receiver: 'docx', available: false, status: '곧' }, { receiver: 'hwpx', available: false, status: '곧' }], filesCreated: 0 });
    check('no export file created', readdirSync(ctx.universeRoot), beforeFiles);
    return failures.length ? simWorldFailure(failures.join('\n'), failures[0]) : { ok: true };
  },
}];
