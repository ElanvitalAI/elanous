import type { Talk } from './runner';

export type CheckState = 'ready' | 'not-ready' | 'not-measured';
export interface CheckResult { item: string; state: CheckState; why?: string }
export interface CheckPorts {
  backup(path: string): Promise<CheckResult>;
  live(source: string): Promise<CheckResult>;
  network(): Promise<CheckResult>;
  player?(): Promise<CheckResult>;
  subscriptions(): Promise<CheckResult[]>;
}
export async function checkTalk(talk: Talk, ports: CheckPorts): Promise<CheckResult[]> {
  const check = async (item: string, f: () => Promise<CheckResult>): Promise<CheckResult> => {
    try { const result = await f(); return { ...result, item }; }
    catch (e) { return { item, state: 'not-measured', why: e instanceof Error ? e.message : String(e) }; }
  };
  const results: CheckResult[] = [];
  for (const act of talk.acts) {
    results.push(await check(`${act.title}: backup`, () => ports.backup(act.backup)));
    results.push(await check(`${act.title}: live`, () => ports.live(act.live)));
  }
  results.push(await check('Network', () => ports.network()));
  if (ports.player) results.push(await check('Video player', () => ports.player!()));
  try {
    const subs = await ports.subscriptions();
    results.push(...(subs.length ? subs : [{ item: 'Subscriptions', state: 'not-measured' as const, why: 'No subscription measurements available' }]));
  } catch (e) { results.push({ item: 'Subscriptions', state: 'not-measured', why: e instanceof Error ? e.message : String(e) }); }
  return results;
}
