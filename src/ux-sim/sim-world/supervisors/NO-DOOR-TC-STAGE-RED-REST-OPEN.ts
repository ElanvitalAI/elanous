// SCENE-AUTHOR-EEA72B1C8436F4B041954FB0 — Prove NO-DOOR-TC-STAGE-RED-REST-OPEN with synthetic events at the real entry point.
import { join } from 'node:path';
import { setElanousConfigDir } from '../../../elanous-config-dir.js';
import { liveOwnInboxPass } from '../../../loop-agent/own-inbox-pass.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { actOwner } from '../../../msg/order-doors.js';
import { loadOrderRoutes, sendOrder, type OrderDoor } from '../../../msg/order-routes.js';
import { gatePost } from '../../../msg/post-gate.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const EXPECTED_CAUSE_SEARCH_ROUTES: Readonly<Record<string, string>> = {
  supply: 'STAGE-RED-CAUSE-SUPPLY',
  hands: 'STAGE-RED-CAUSE-HANDS',
  impl: 'STAGE-RED-CAUSE-IMPL',
  pregate: 'STAGE-RED-CAUSE-PREGATE',
  review: 'STAGE-RED-CAUSE-REVIEW',
  judge: 'STAGE-RED-CAUSE-JUDGE',
  'cheap-check': 'STAGE-RED-CAUSE-CHEAP-CHECK',
  train: 'STAGE-RED-CAUSE-TRAIN',
  land: 'STAGE-RED-CAUSE-LAND',
  'rail-install': 'STAGE-RED-CAUSE-RAIL-INSTALL',
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'NO-DOOR-TC-STAGE-RED-REST-OPEN',
    title: 'Prove NO-DOOR-TC-STAGE-RED-REST-OPEN with synthetic events at the real entry point',
    async run(ctx) {
      const root = ctx.universeRoot;
      const now = new Date('2026-12-30T22:20:00Z');
      setElanousConfigDir(root);
      const orderRoutes = loadOrderRoutes();

      // E1: Existing NO-DOOR-TC-STAGE-RED / #64148 cause-search routes on main remain pinned.
      for (const [stage, cell] of Object.entries(EXPECTED_CAUSE_SEARCH_ROUTES)) {
        const route = orderRoutes.symptoms[`cause-search:${stage}`];
        if (route?.cell !== cell || route.find !== true || route.act !== undefined) {
          return simWorldFailure(
            JSON.stringify({ stage, route }),
            `pinned cause-search route changed for ${stage}`,
          );
        }
      }

      const store = new MsgStore(join(root, 'msg.db'));
      try {
        const openedCells: string[][] = [];
        const door: OrderDoor = (argv) => {
          if (argv[0] === 'release' && argv[1] === 'checklist' && argv[2] === 'add') {
            openedCells.push([...argv]);
            return { rc: 0, out: `added ${argv[3] ?? ''}` };
          }
          if (argv[0] !== 'msg' || argv[1] !== 'post') {
            return { rc: 1, out: `unexpected command: ${argv.join(' ')}` };
          }
          const at = (flag: string) => {
            const idx = argv.indexOf(flag);
            return idx >= 0 ? argv[idx + 1] ?? '' : '';
          };
          const refs = argv.flatMap((a, i) => (argv[i - 1] === '--ref' ? [a] : []));
          const envelope = {
            from: at('--from'),
            to: at('--to'),
            kind: at('--kind'),
            intent: 'request' as const,
            body: at('--body'),
            refs,
          };
          const gate = gatePost(
            { envelope, entrance: 'cli' },
            {
              divertedRoot: '/dev/null',
              isOrgan: () => true,
              pendingPassive: () => 0,
              turnsLastHour: () => 0,
              append: () => undefined,
              log: () => undefined,
            } as unknown as Parameters<typeof gatePost>[1],
          );
          if (gate.action === 'refuse') return { rc: 2, out: `msg: ${gate.error}` };
          store.post(envelope);
          return { rc: 0, out: 'posted' };
        };

        const orderArgv = [
          'msg',
          'post',
          '--from',
          'OP',
          '--to',
          'TC',
          '--kind',
          'request',
          '--body',
          'stage-red: stage stays below target',
        ];

        // E1: Pinned cause-search routing opens the stage cause cell and skips duplicate open cells.
        const causeSearch = sendOrder(door, orderArgv, 'cause-search:judge', { version: '0.4.34' });
        const causeSearchRepeat = sendOrder(door, orderArgv, 'cause-search:judge', {
          version: '0.4.34',
          openCells: new Set(['STAGE-RED-CAUSE-JUDGE']),
        });
        if (
          causeSearch.rc !== 0 ||
          causeSearch.routed?.cell !== 'STAGE-RED-CAUSE-JUDGE' ||
          causeSearchRepeat.rc !== 0 ||
          causeSearchRepeat.out !== 'cause-search:judge→cell STAGE-RED-CAUSE-JUDGE (open)' ||
          openedCells.length !== 1
        ) {
          return simWorldFailure(
            JSON.stringify({ causeSearch, causeSearchRepeat, openedCells }),
            'pinned cause-search routing changed',
          );
        }

        // Disabling mutation: removing the stage-red act route causes sendOrder to fall back to NO-DOOR-TC-STAGE-RED.
        openedCells.length = 0;
        const disabledSymptoms = { ...orderRoutes.symptoms };
        delete (disabledSymptoms as Record<string, unknown>)['stage-red'];
        const disabled = sendOrder(door, orderArgv, 'stage-red', {
          version: '0.4.34',
          routes: { default_owner: orderRoutes.default_owner, symptoms: disabledSymptoms },
        });
        const disabledRepeat = sendOrder(door, orderArgv, 'stage-red', {
          version: '0.4.34',
          routes: { default_owner: orderRoutes.default_owner, symptoms: disabledSymptoms },
          openCells: new Set(['NO-DOOR-TC-STAGE-RED']),
        });
        const doneIdx = openedCells[0]?.indexOf('--done') ?? -1;
        const doneText = doneIdx >= 0 ? openedCells[0]?.[doneIdx + 1] : undefined;
        ctx.recorder.event('stage-red.disabled', {
          rc: disabled.rc,
          routed: disabled.routed,
          openedCells: openedCells.map((c) => c[3]),
          doneText,
          repeatOut: disabledRepeat.out,
        });
        if (
          disabled.rc !== 0 ||
          disabled.routed?.act !== undefined ||
          disabled.routed?.cell !== 'NO-DOOR-TC-STAGE-RED' ||
          openedCells.length !== 1 ||
          openedCells[0]?.[3] !== 'NO-DOOR-TC-STAGE-RED' ||
          doneText !== 'An order for stage-red runs an act, and graphs/policies/order-routes.yaml names that act' ||
          disabledRepeat.rc !== 0 ||
          disabledRepeat.out !== 'stage-red→cell NO-DOOR-TC-STAGE-RED (open)'
        ) {
          return simWorldFailure(
            JSON.stringify({ disabled, disabledRepeat, openedCells }),
            'disabling stage-red act route did not fall back to NO-DOOR-TC-STAGE-RED',
          );
        }

        // C1 + U1: Shipped order-routes.yaml must name an act for stage-red, and sendOrder must run it.
        const stageRedRoute = orderRoutes.symptoms['stage-red'];
        const owner = stageRedRoute?.act ? actOwner(stageRedRoute.act) : null;
        if (!stageRedRoute?.act || !owner) {
          ctx.recorder.event('stage-red.missing-act', { route: stageRedRoute ?? null, owner });
          return simWorldFailure(
            JSON.stringify({ route: stageRedRoute ?? null, owner }),
            'order-routes.yaml has no act for stage-red; sendOrder opens NO-DOOR-TC-STAGE-RED instead of running an act',
          );
        }

        openedCells.length = 0;
        const sent = sendOrder(door, orderArgv, 'stage-red', { version: '0.4.34' });
        const inbox = await liveOwnInboxPass(owner.toLowerCase(), {
          stateRoot: root,
          now,
          fallback: { address: owner, l0: 'OP' },
          answerOnly: true,
          openStore: () => ({ store, close() {} }),
          voice: async () => {
            throw new Error('voice must not execute the act');
          },
        });
        ctx.recorder.event('stage-red.routed', {
          rc: sent.rc,
          routed: sent.routed,
          answered: inbox?.answered ?? 0,
          openedCells: openedCells.length,
        });
        if (
          sent.rc !== 0 ||
          sent.routed?.act !== stageRedRoute.act ||
          sent.routed?.to !== owner ||
          openedCells.length !== 0 ||
          inbox?.answered !== 1
        ) {
          return simWorldFailure(
            JSON.stringify({ sent, inbox, openedCells }),
            'stage-red order did not run its configured act',
          );
        }

        return { ok: true };
      } finally {
        store.close();
      }
    },
  },
];
