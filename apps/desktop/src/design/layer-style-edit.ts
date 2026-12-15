// Shared implementation used by desktop, PWA, and SimKit.
export {
  type LayerStyleProp,
  type LayerStyleEdit,
  type LayerStyleRefusalCode,
  type LayerStyleResult,
  parseLayerStyleInput,
  applyLayerStyleEdit,
  findDesignLayer,
  type LayerVisual,
  parseFontShorthand,
  resolveLayerVisual,
  layerStyleFieldText,
  layerDisplayText,
  type LatestWinsSaver,
  createLatestWinsSaver,
} from '../../../../src/design/layer-style-edit.js';
