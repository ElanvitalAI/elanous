// RES-PATROL-CRON-PORT sim — 12-06: the guardian pulse tried to register graphs/ops/res-patrol.yaml every tick (refused: no done-when ·
// ~5 s a pulse) though the crontab port already runs it as `cron-res-patrol-8dbd` every 5 minutes. Registering it would run the
// patrol twice. The ported row IS the graph's registry row.
import { describe, expect, test } from 'bun:test';
import { cronPortStage, supervisedGraphs } from './index.js';

const sup = [{ graph: 'res-patrol', file: 'ops/res-patrol.yaml', kpis: ['unnormalized_cases'] }, { graph: 'brain-supply', file: 'ops/brain-supply.yaml', kpis: [] }];

describe('a crontab-ported row counts as the supervised graph\'s registration', () => {
  test('cron-res-patrol-8dbd live → res-patrol registered (no register attempt) · brain-supply still unregistered', () => {
    const rows = supervisedGraphs(sup, () => true, new Map([['cron-res-patrol-8dbd', 'live']]));
    expect(rows.map(r => [r.graph, r.status])).toEqual([['res-patrol', 'registered'], ['brain-supply', 'unregistered']]);
  });
  test('a retired ported row reads retired · a direct row wins over a ported one', () => {
    expect(supervisedGraphs(sup, () => true, new Map([['cron-res-patrol-8dbd', 'retired']]))[0]!.status).toBe('retired');
    expect(cronPortStage('res-patrol', new Map([['cron-res-patrol-8dbd', 'retired'], ['res-patrol', 'live']]))).toBe('retired');
    expect(supervisedGraphs(sup, () => true, new Map([['cron-res-patrol-8dbd', 'retired'], ['res-patrol', 'live']]))[0]!.status).toBe('registered');
  });
  test('only the exact port name: another graph\'s port, a longer slug or a non-hex tail is not this graph', () => {
    const m = new Map([['cron-res-patrol-extra-8dbd', 'live'], ['cron-res-patrol-zzzz', 'live'], ['cron-res-8dbd', 'live']]);
    expect(cronPortStage('res-patrol', m)).toBeUndefined();
    expect(cronPortStage('a.b', new Map([['cron-axb-1234', 'live']]))).toBeUndefined();   // regex chars in a name are literal
  });
});
