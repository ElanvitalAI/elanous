import type { MakeDoorRule } from './door-rules.js';

/** A greeting is transient and never enters the work queue. */
export const greet: MakeDoorRule = (house) => {
  let last: number | undefined;
  return { acts: { greet: { needs: 'say', do: () => {
    const now = house.now();
    if (last === undefined || now < last || now - last >= 10_000) { // not-policy: host greeting cooldown
      last = now;
      house.tellAll({ k: 'near', text: '어서 오세요' });
    }
    return { ok: true };
  } } } };
};
