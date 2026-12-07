import {
  exportPublicKey,
  generateKeyPair,
  openClientSecureChannel,
  openDaemonSecureChannel,
  type Transport,
} from '@getpaseo/relay/e2ee';
import type { SimWorldScenario } from '../types.js';
import type { ExercisePhonePair, PhonePairQr } from './phone-pair-contract.js';

function relayTransport() {
  const wire: (string | ArrayBuffer)[] = [];
  let closed = false;

  function endpoint(peer: () => Transport): Transport {
    return {
      onmessage: null,
      onclose: null,
      onerror: null,
      send(data) {
        if (closed) throw new Error('Relay transport is closed');
        const frame = typeof data === 'string' ? data : data.slice(0);
        wire.push(frame);
        queueMicrotask(() => {
          if (!closed) peer().onmessage?.({ data: frame, isBinary: typeof frame !== 'string' });
        });
      },
      close(code = 1000, reason = '') {
        if (closed) return;
        closed = true;
        this.onclose?.(code, reason);
        peer().onclose?.(code, reason);
      },
    };
  }

  const phone: Transport = endpoint(() => desktop);
  const desktop: Transport = endpoint(() => phone);
  return { phone, desktop, wire };
}

function scanQr(payload: string): PhonePairQr {
  const scanned: Partial<PhonePairQr> | null = JSON.parse(payload);
  if (scanned?.version !== 1 || typeof scanned.daemonPublicKey !== 'string') {
    throw new Error('Invalid phone pairing QR payload');
  }
  return { version: 1, daemonPublicKey: scanned.daemonPublicKey };
}

async function rejectsWrongKey(daemonKeyPair: ReturnType<typeof generateKeyPair>) {
  const relay = relayTransport();
  const daemon = openDaemonSecureChannel(relay.desktop, { daemonKeyPair, minimumMode: 'protected' });
  const qr = scanQr(JSON.stringify({
    version: 1,
    daemonPublicKey: exportPublicKey(generateKeyPair().publicKey),
  } satisfies PhonePairQr));
  try {
    const phone = await openClientSecureChannel(relay.phone, {
      daemonPublicKeyB64: qr.daemonPublicKey,
      minimumMode: 'protected',
    });
    return await daemon.then(
      () => false,
      () => !phone.isOpen() && relay.wire.length === 1,
    );
  } finally {
    relay.phone.close();
    await daemon.catch(() => {});
  }
}

export const exercisePhonePair: ExercisePhonePair = async ({ phoneMessage, desktopMessage }) => {
  const daemonKeyPair = generateKeyPair();
  const qr = scanQr(JSON.stringify({
    version: 1,
    daemonPublicKey: exportPublicKey(daemonKeyPair.publicKey),
  } satisfies PhonePairQr));
  const relay = relayTransport();
  let desktopReceived: string | ArrayBuffer | undefined;
  let phoneReceived: string | ArrayBuffer | undefined;
  const daemon = openDaemonSecureChannel(relay.desktop, {
    daemonKeyPair,
    minimumMode: 'protected',
    events: { onmessage: data => { desktopReceived = data; } },
  });
  try {
    const [desktop, phone] = await Promise.all([
      daemon,
      openClientSecureChannel(relay.phone, {
        daemonPublicKeyB64: qr.daemonPublicKey,
        minimumMode: 'protected',
        events: { onmessage: data => { phoneReceived = data; } },
      }),
    ]);

    if (desktop.securityMode() !== 'protected' || phone.securityMode() !== 'protected') {
      throw new Error('Both endpoints must use protected mode');
    }
    const handshakeFrames = relay.wire.length;
    await phone.send(phoneMessage);
    await desktop.send(desktopMessage);
    const records = relay.wire.slice(handshakeFrames);
    if (records.length !== 2) {
      throw new Error('Relay must forward two protected records');
    }
    if (typeof desktopReceived !== 'string' || typeof phoneReceived !== 'string') {
      throw new Error('Both endpoints must receive authenticated text');
    }

    return {
      mode: 'protected',
      desktopReceived,
      phoneReceived,
      relaySawPlaintext: records.some(record => {
        const bytes = typeof record === 'string' ? Buffer.from(record, 'base64') : Buffer.from(record);
        return (typeof record === 'string' && (record.includes(phoneMessage) || record.includes(desktopMessage)))
          || bytes.includes(phoneMessage) || bytes.includes(desktopMessage);
      }),
      wrongDesktopKeyRejected: await rejectsWrongKey(daemonKeyPair),
    };
  } finally {
    relay.phone.close();
  }
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'phone-pair-e2e-relay',
  title: 'A phone QR scan pins the desktop key for a protected relay channel',
  async run(ctx) {
    const phoneMessage = 'Show waiting tasks';
    const desktopMessage = 'One task is waiting';
    ctx.recorder.event('phone-pair-qr-scan');
    const observation = await exercisePhonePair({ phoneMessage, desktopMessage });
    ctx.recorder.event('phone-pair-relay-outcome', {
      mode: observation.mode,
      desktopReceived: observation.desktopReceived === phoneMessage,
      phoneReceived: observation.phoneReceived === desktopMessage,
      relaySawPlaintext: observation.relaySawPlaintext,
      wrongDesktopKeyRejected: observation.wrongDesktopKeyRejected,
    });
    if (observation.desktopReceived !== phoneMessage || observation.phoneReceived !== desktopMessage
      || observation.relaySawPlaintext || !observation.wrongDesktopKeyRejected) {
      return { ok: false, diff: 'Expected authenticated two-way traffic and rejection of a mismatched QR key' };
    }
    return { ok: true };
  },
}];
