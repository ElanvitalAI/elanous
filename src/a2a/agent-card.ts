import { packageVersion } from '../version/code-revision.js';

/** The public A2A discovery document. The bearer scheme describes the protected RPC endpoint; discovery itself is public. */
export function createAgentCard(serverUrl: string) {
  return {
    protocolVersion: '0.3.0',
    name: 'elanous',
    description: 'An agent that looks things up: on the web and in the folder its owner shared.',
    url: serverUrl,
    version: packageVersion(),
    capabilities: {
      streaming: false,
      pushNotifications: false,
      stateTransitionHistory: false,
    },
    defaultInputModes: ['text/plain'],
    defaultOutputModes: ['text/plain'],
    skills: [{
      id: 'delegate',
      name: 'Delegate to elanous',
      description: 'Ask elanous to find something out. It reads and searches; it changes nothing and starts nothing on its computer.',
      tags: ['delegate', 'research'],
    }],
    securitySchemes: {
      bearerAuth: { type: 'http', scheme: 'bearer' },
    },
    security: [{ bearerAuth: [] }],
  };
}
