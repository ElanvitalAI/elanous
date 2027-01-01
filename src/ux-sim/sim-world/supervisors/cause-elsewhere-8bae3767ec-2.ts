// The reported phone scene is exercised through the real gate, with an independent list check.
import { join } from 'node:path';
import { scene, simWorldScenarios as phoneScenes } from '../nexus/PHONE-ACTIONS-ONE-LIST.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const listCheck = scene('PHONE-LIST-CHECK', 'The current actions reach the phone', async (phone) => {
  const response = await phone.get('/v1/actions');
  if (response.status !== 200 || !Array.isArray(response.body.actions)) throw new Error(`action list unavailable: ${response.status}`);
  const actual = response.body.actions
    .filter((action: { id: string }) => ['ask', 'decisions', 'keep', 'new-chat', 'next-meeting', 'status'].includes(action.id))
    .map((action: { id: string; title: { ko: string }; kind: string }) => [action.id, action.title.ko, action.kind]);
  const expected = [['ask', '물어보기', 'ask'], ['decisions', '결정', 'look'], ['keep', '갈무리', 'keep'], ['new-chat', '새 대화', 'own-device'], ['next-meeting', '다음 일정', 'look'], ['status', '상태', 'look']];
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`current action list: expected ${JSON.stringify(expected)}, saw ${JSON.stringify(actual)}`);
});

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-8BAE3767EC-2',
  title: 'Current phone action list passes the reported scene',
  brainPath: { door: 'real', network: 'scripted', provider: 'scripted' },
  async run(ctx) {
    const expectedIds = ['PHONE-ACTIONS-ONE-LIST', 'PHONE-ACTION-ASKS-IN-A-NEW-CHAT', 'PHONE-ACTION-KEEPS-ONCE', 'PHONE-ACTION-SAYS-THE-STATE', 'PHONE-ACTION-NEEDS-THE-FINGER'];
    const ids = phoneScenes.map((one) => one.id);
    if (JSON.stringify(ids) !== JSON.stringify(expectedIds)) return simWorldFailure(`sibling scenarios changed: ${JSON.stringify(ids)}`, 'E1');
    const target = phoneScenes.find((one) => one.id === 'PHONE-ACTIONS-ONE-LIST');
    if (!target) return simWorldFailure('reported phone scene missing', 'U1');
    const reported = await target.run(ctx);
    if (!reported.ok) return reported;
    const list = await listCheck.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'independent-list') });
    if (!list.ok) return list;
    ctx.recorder.event('phone-actions-current-list', { reported: target.id, siblings: ids });
    return { ok: true };
  },
}];
