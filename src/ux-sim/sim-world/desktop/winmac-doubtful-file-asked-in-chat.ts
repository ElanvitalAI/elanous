// WINMAC-DOUBTFUL-FILE-ASKED-IN-CHAT — shipped screen entry, fake clone outside.
import { strict as assert } from 'node:assert';
import { createScreenEntryService } from '../../../rtcu/screen-entry.js';
import { runOpenThereChat } from '../../../rtcu/multi-os/open-there-chat.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ctxCall = { sessionId: 'chat-sim', isLocalDesktop: true, isOperator: true } as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WINMAC-DOUBTFUL-FILE-ASKED-IN-CHAT',
  title: 'Attachment opens only in an offline disposable Windows clone',
  async run(ctx) {
    let networkRead = false;
    let copied = false;
    let macOpened = false;
    let restored = false;
    const service = createScreenEntryService({
      platform: () => 'darwin', stateRoot: () => ctx.universeRoot,
      openThereChat: {
        prepare: async () => ({ clone: 'win11-arm-hq', name: 'Windows without a network, put back afterwards' }),
        run: async (file, clone) => {
          assert.equal(clone, 'win11-arm-hq');
          assert.equal(file.filename, 'invoice.pdf');
          const card = await runOpenThereChat(file, {
            clone: async () => ({ id: clone, name: 'Windows without a network, put back afterwards' }),
            networkOff: async () => { networkRead = true; return true; },
            copyIn: async () => { copied = true; },
            read: async () => ({
              text: 'invoice text https://example.test/pay', picture: null,
              detectedType: 'program', nameAgrees: false, links: ['https://example.test/pay'],
            }),
            restore: async () => { restored = true; return true; },
          });
          return card;
        },
      },
    });
    const attachment = { path: '/synthetic/invoice.pdf', filename: 'invoice.pdf', bytes: 12 };
    const card = await service.prepare(ctxCall, { app: 'Chat', say: '거기서 열어 봐', attachment });
    if (!card.ok || card.status !== 'confirmation' || !card.message.includes('invoice.pdf') || !card.message.includes('offline'))
      return simWorldFailure(`expected confirmation naming invoice.pdf and offline clone, observed ${JSON.stringify(card)}`, 'confirmation card mismatch');
    const result = await service.run(ctxCall, { approvalId: card.approvalId, planHash: card.planHash, app: 'Chat', say: '거기서 열어 봐' });
    if (!result.ok || result.card.status !== 'done') return simWorldFailure(`expected one approved clone read, observed ${JSON.stringify(result)}`, 'approved read failed');
    const out = result.card;
    if (out.result?.detectedType !== 'program' || out.result.nameAgrees !== false || out.result.links[0] !== 'https://example.test/pay')
      return simWorldFailure(`expected content type program, name mismatch and plain link, observed ${JSON.stringify(out)}`, 'content facts mismatch');
    if (macOpened || !networkRead || !copied || !restored || out.result.text.includes('safe') || out.message.includes('safe'))
      return simWorldFailure(`expected offline clone-only read and restore without safe claim, observed ${JSON.stringify({ macOpened, networkRead, copied, restored, out })}`, 'isolation or wording mismatch');

    const unsupported = await service.prepare(ctxCall, { app: 'Chat', say: 'open it over there', attachment: { ...attachment, filename: 'macro.docm' } });
    if (unsupported.ok || unsupported.status !== 'not-opened' || !unsupported.message.includes('unsupported'))
      return simWorldFailure(`expected Office refusal, observed ${JSON.stringify(unsupported)}`, 'unsupported type was opened');
    ctx.recorder.event('winmac.open-there', { filename: 'invoice.pdf', networkRead, restored, mismatch: true, macOpened });
    return { ok: true, summary: 'Chat confirmation, offline clone read, content mismatch, plain links and snapshot restore verified' };
  },
}];
