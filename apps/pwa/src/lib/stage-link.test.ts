// DESKTOP-ELAN-STAGE ⇄ Work — the link's pure helpers. Literal expectations (rule 11).
import { describe, expect, test } from 'bun:test';
import { cardsOfElan, isStageEmbed, onStageLink, parseStageEmbedQuery, parseStageLink, parseStageLinkLine, postStageLink, shelfIdOfRef, stageLinkLine, stageWorkUrl } from './stage-link';

describe('stage ⇄ Work link', () => {
  test('only whole links pass', () => {
    expect(parseStageLink({ kind: 'live', organ: 'kd-event-prep' })).toEqual({ kind: 'live', organ: 'kd-event-prep' });
    expect(parseStageLink({ kind: 'focus', organ: 'kd-event-prep', elan: 'elan-design', from: 'work' })).toEqual({ kind: 'focus', organ: 'kd-event-prep', elan: 'elan-design', node: null, from: 'work' });
    expect(parseStageLink({ kind: 'artifact', organ: 'kd-event-prep' })).toBeNull();
    expect(parseStageLink({ kind: 'live' })).toBeNull();
    expect(parseStageLink('live')).toBeNull();
    expect(stageLinkLine({ kind: 'live', organ: 'kd' })).toBe('elanous-stage-link {"kind":"live","organ":"kd"}');
    expect(parseStageLinkLine('elanous-stage-link {"kind":"artifact","organ":"kd","ref":"poster"}')).toEqual({ kind: 'artifact', organ: 'kd', ref: 'poster' });
    expect(parseStageLinkLine('elanous-work-badge 3')).toBeNull();
  });

  test('the embed query comes from the stage pack, and the Work URL carries it', () => {
    expect(parseStageEmbedQuery('link:\n  embedQuery: { embed: stage }\n')).toEqual({ embed: 'stage' });
    expect(() => parseStageEmbedQuery('link: {}\n')).toThrow('link.embedQuery');
    expect(isStageEmbed('?organ=kd&embed=stage', { embed: 'stage' })).toBe(true);
    expect(isStageEmbed('?embed=desktop', { embed: 'stage' })).toBe(false);
    expect(stageWorkUrl('kd event', { embed: 'stage' })).toBe('/app/work/?organ=kd+event&embed=stage');
  });

  test("an Elan's cards and an artifact's shelf card (head or an earlier version)", () => {
    const cards = [{ id: 'u1', owner: { id: 'elan-design' } }, { id: 'u2', owner: { id: 'elan-mice' } }, { id: 'u3', owner: { id: 'elan-design' } }];
    expect(cardsOfElan(cards, 'elan-design')).toEqual(['u1', 'u3']);
    expect(cardsOfElan(cards, null)).toEqual([]);
    const shelf = [
      { id: 'a1', ref: 'booth-v2.png', organ: 'kd', chain: [{ ref: 'booth.png' }, { ref: 'booth-v2.png' }] },
      { id: 'a2', ref: 'poster', organ: 'other', chain: [{ ref: 'poster' }] },
    ];
    expect(shelfIdOfRef(shelf, 'kd', 'booth.png')).toBe('a1');
    expect(shelfIdOfRef(shelf, 'kd', 'poster')).toBeNull();
    expect(shelfIdOfRef(shelf, 'kd', null)).toBeNull();
  });

  test('post goes to the frame, the embedding page and (desktop) the console; listen reads messages and the desktop event', () => {
    const sent: unknown[] = [];
    const parentSent: unknown[] = [];
    const lines: string[] = [];
    const log = console.log;
    console.log = (line: string) => { lines.push(line); };
    const listeners = new Map<string, (e: Event) => void>();
    const win = {
      location: { origin: 'http://127.0.0.1:31877' },
      parent: { postMessage: (m: unknown) => parentSent.push(m) },
      postMessage: () => {},
      addEventListener: (t: string, f: (e: Event) => void) => listeners.set(t, f),
      removeEventListener: (t: string) => listeners.delete(t),
    };
    try {
      postStageLink({ kind: 'live', organ: 'kd' }, { to: { postMessage: (m) => sent.push(m) }, desktop: true, win: win as never });
    } finally { console.log = log; }
    expect(sent).toEqual([{ elanousStageLink: { kind: 'live', organ: 'kd' } }]);
    expect(parentSent).toEqual([{ elanousStageLink: { kind: 'live', organ: 'kd' } }]);
    expect(lines).toEqual(['elanous-stage-link {"kind":"live","organ":"kd"}']);

    const got: unknown[] = [];
    const off = onStageLink((l) => got.push(l), win as never);
    listeners.get('message')!({ origin: 'http://127.0.0.1:31877', data: { elanousStageLink: { kind: 'live', organ: 'kd' } } } as unknown as Event);
    listeners.get('message')!({ origin: 'http://elsewhere', data: { elanousStageLink: { kind: 'live', organ: 'kd' } } } as unknown as Event);
    listeners.get('elanous:stage-link')!({ detail: { kind: 'artifact', organ: 'kd', ref: 'poster' } } as unknown as Event);
    expect(got).toEqual([{ kind: 'live', organ: 'kd' }, { kind: 'artifact', organ: 'kd', ref: 'poster' }]);
    off();
    expect(listeners.size).toBe(0);
  });
});

describe('dissolved link (DESKTOP-SIDE-PANEL-WORK)', () => {
  test('a dissolved organ is a whole link; without an organ it is not', () => {
    expect(parseStageLink({ kind: 'dissolved', organ: 'kd' })).toEqual({ kind: 'dissolved', organ: 'kd' });
    expect(parseStageLink({ kind: 'dissolved' })).toBeNull();
    expect(parseStageLinkLine(stageLinkLine({ kind: 'dissolved', organ: 'kd' }))).toEqual({ kind: 'dissolved', organ: 'kd' });
  });
});
