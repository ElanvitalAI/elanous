import policy from '../../../../graphs/policies/atelier-product.yaml';
import { parseAtelierProduct } from '../../../../src/atelier-product.js';
export { parseAtelierProduct } from '../../../../src/atelier-product.js';
export type { AtelierLocale, AtelierProduct } from '../../../../src/atelier-product.js';

export const atelierProduct = parseAtelierProduct(policy);
export const { appName, packName, displayName, appId, artifactBase, feedKey, saveFolder } = atelierProduct;
