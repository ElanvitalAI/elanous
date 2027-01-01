// While guests are here, three seconds in the corner of a tablet ask a person instead of opening the set-up of that tablet (PAD-SETUP-NEEDS-THE-HOST).
import { randomBytes } from 'node:crypto';
import type { Device } from './device-list.js';
import type { MakeDoorRule } from './door-rules.js';
import { HostSetupGate } from './host-opens.js';
import type { WorkItem } from './wire.js';

const PRE = 'setup:';
/** Its own device, in somebody's hand: neither a shared screen nor the tablet that asks. */
const decides = (d: Device, asking: string): boolean => d.id !== asking && !d.shared && d.titles && d.may.includes('decide') && d.may.includes('see');

export const padSetup: MakeDoorRule = (house) => {
  const open = new Map<string, { readonly gate: HostSetupGate; stamp: string }>(); // by the tablet that asked
  const question = (tablet: Device, stamp: string): WorkItem => ({ i: PRE + tablet.id, name: '태블릿 설정', s: 'ask', ask: `«${tablet.name}» 의 설정을 열까요?`, stamp, can: ['yes', 'no'] });
  return {
    acts: {
      setup: {
        needs: 'see',
        do(_m, device) {
          if (!['ipad', 'phone'].includes(device.kind)) return { why: 'right', text: '엘라누스 앱에서 확인하세요' };
          if (!house.here().some((d) => decides(d, device.id))) return { why: 'nobody', text: '설정을 열어 줄 기기가 지금 이어져 있지 않습니다.' };
          const gate = open.get(device.id)?.gate ?? new HostSetupGate();
          if (!gate.request(house.now())) return { why: 'wait', text: '진행자에게 이미 물었습니다. 잠시 뒤에 다시 해 주세요.' };
          open.set(device.id, { gate, stamp: randomBytes(8).toString('hex') });
          return { ok: true };
        },
      },
    },
    decision(m, device) {
      if (typeof m.i !== 'string' || !m.i.startsWith(PRE)) return undefined;
      const tablet = m.i.slice(PRE.length), asked = open.get(tablet);
      asked?.gate.expire(house.now());
      if (asked?.gate.snapshot.kind !== 'waiting') return { why: 'gone', text: '이미 끝난 결정입니다.' };
      if (!decides(device, tablet)) return { why: 'right', text: '엘라누스 앱에서 확인하세요' };
      if (m.stamp !== asked.stamp || (m.a !== 'yes' && m.a !== 'no')) return { why: 'changed', text: '내용이 바뀌었습니다. 다시 보고 정해 주세요.' };
      // The yes opens once, on that tablet only, and only while it is here to hear it.
      if (asked.gate.decide(m.a, house.now()) && asked.gate.consumeApproval() && !house.tell(tablet, { k: 'setup' })) return { why: 'gone', text: '그 태블릿이 지금 이어져 있지 않습니다.' };
      return { ok: true };
    },
    sees(list, device) {
      const asks = [...open].flatMap(([id, { gate, stamp }]) => {
        gate.expire(house.now()); const tablet = house.here().find((d) => d.id === id);
        return gate.snapshot.kind === 'waiting' && tablet && decides(device, id) ? [question(tablet, stamp)] : [];
      });
      return asks.length ? [...asks, ...list] : list;
    },
  };
};
