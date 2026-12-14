// Shared implementation used by desktop, PWA, and SimKit.
export {
  type DesignStoreOptions,
  type DesignBoardSummary,
  type DesignBoardFlowMutation,
  type DesignBoardFlowRequestedEvent,
  type DesignBoardFlowResult,
  type DesignStore,
  createDesignStore,
  handleDesignBoardEvent,
} from '../../../../src/design/design-store.js';
