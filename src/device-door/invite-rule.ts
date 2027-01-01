import type { MakeDoorRule } from './door-rules.js';

/** On a day with guests a screen says what they may ask for, instead of its own name. */
export const invite: MakeDoorRule = ({ sources }) => ({ welcome: () => { const can = sources.invite?.(); return can ? { invite: can, guests: true } : undefined; } });
