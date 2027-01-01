// MAP-DARK-AND-QUIET — the chat map's palette belongs to the app, not the tile supplier.
import style from '../../../../graphs/policies/chat-map-style.json';

export type MapStyleMode = 'light' | 'dark';
export type MapStyleLayer = 'ground' | 'water' | 'green' | 'buildings' | 'streets' | 'stations' | 'names';

export interface ChatMapStyle {
  readonly layers: readonly MapStyleLayer[];
  readonly colors: Readonly<Record<MapStyleLayer, string>>;
  readonly tileFilter: string;
  readonly tileOpacity: number;
}

const layers: readonly MapStyleLayer[] = ['ground', 'water', 'green', 'buildings', 'streets', 'stations', 'names'];

export function chatMapStyle(mode: MapStyleMode): ChatMapStyle {
  const source = style[mode];
  return {
    layers,
    colors: {
      ground: source.ground,
      water: source.water,
      green: source.green,
      buildings: source.buildings,
      streets: source.streets,
      stations: source.stations,
      names: source.names,
    },
    tileFilter: source.tileFilter,
    tileOpacity: source.tileOpacity,
  };
}

export function placeName(place: { readonly name: string; readonly koreanName?: string | null }): string {
  return place.koreanName?.trim() || place.name;
}
