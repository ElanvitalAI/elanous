import { createHmac, timingSafeEqual } from 'node:crypto';
import type { RecipeHeader } from './recipe.js';

/** Browser recipe@1 envelope signing; the web domain and bytes stay unchanged. */
export function signRecipeBody(body: RecipeHeader, key: string): string {
  return createHmac('sha256', key).update(`${body.kind}-recipe/v1\0` + JSON.stringify(body)).digest('hex');
}
export function verifyRecipeBody(body: RecipeHeader, sig: unknown, key?: string): boolean {
  return !!key && typeof sig === 'string' && /^[a-f0-9]{64}$/.test(sig)
    && timingSafeEqual(Buffer.from(sig, 'hex'), Buffer.from(signRecipeBody(body, key), 'hex'));
}
