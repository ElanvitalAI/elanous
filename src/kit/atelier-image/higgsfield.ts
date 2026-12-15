import type { ImageEngine } from './contract.js';

/** Inject the connected client here once its image methods are available. */
export function createHiggsfieldImageEngine(client?: ImageEngine): ImageEngine {
  return {
    async generateImage(prompt, size, signal) {
      return client ? client.generateImage(prompt, size, signal) : { status: 'unavailable', need: 'connect' };
    },
    async editImage(image, instruction, signal) {
      return client ? client.editImage(image, instruction, signal) : { status: 'unavailable', need: 'connect' };
    },
  };
}
