/** The fake hand starts with a complete verb baseline before accepting fault injections. */
export type HandTabFault = 'TAB-DEATH' | 'APPROVAL-WAIT' | 'FROZEN-SCREEN';

export type HandTabScene =
  | { readonly level: 'L1'; readonly verb: string }
  | { readonly level: 'L2'; readonly fault: HandTabFault };

export function handTabSceneId(scene: HandTabScene): string {
  const name = scene.level === 'L1' ? scene.verb.toUpperCase() : scene.fault;
  return `VERB-ON-HAND-TAB-${scene.level}-${name}`;
}
