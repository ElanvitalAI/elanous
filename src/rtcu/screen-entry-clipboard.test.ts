import { expect, test } from 'bun:test';
import { createScreenEntryService } from './screen-entry.js';

test('a cross-system clipboard request does not become an unrelated table', async () => {
  let workers = 0;
  const service = createScreenEntryService({
    platform: () => 'darwin',
    askModel: async () => JSON.stringify({ rows: [['picture']] }),
    guest: { worker: { start: async () => {
      workers++;
      return { ok: true, value: { ok: true, vm: 'vm', name: 'Work PC' } };
    } } as never },
  });
  for (const say of [
    'on the virtual PC, copy the picture and paste it into the Mac document',
    '가상 PC에서 문단을 복사해서 맥 문서에 붙여넣기',
  ]) {
    const result = await service.prepare(
      { sessionId: 'test', isLocalDesktop: true, isOperator: true },
      { app: 'Excel', say },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toBe('Copying between the virtual PC and Mac is not available yet. Nothing was copied.');
  }
  expect(workers).toBe(0);
});
