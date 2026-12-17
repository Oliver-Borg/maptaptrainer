import type { Feature, Geometry } from "geojson";

export type LonLat = [number, number];

export type Mode = "world-cities" | "countries" | "country-cities" | "us-states";

export type Tier = 1 | 2 | 3 | 4 | 5;

export const TIER_LABELS: Record<Tier, string> = {
  1: "Very easy",
  2: "Easy",
  3: "Medium",
  4: "Hard",
  5: "Expert",
};

export type Difficulty =
  | { type: "fixed"; tier: Tier }
  | { type: "ramp" }
  | { type: "mix"; weights: [number, number, number, number, number] };

export interface Settings {
  mode: Mode;
  /** ADM0_A3 code, used by country-cities mode. */
  country: string;
  difficulty: Difficulty;
  borders: boolean;
  /** Satellite imagery base map instead of the simple vector map. */
  satellite: boolean;
  /** Tap places a pin, a second action confirms it. */
  confirm: boolean;
}

export type AreaFeature = Feature<Geometry, { name: string }>;

export interface Target {
  /** Stable id, unique across modes (e.g. "city:Osaka|JPN", "country:JPN", "state:CA"). */
  id: string;
  name: string;
  /** Extra context shown under the name, e.g. the country of a city. */
  subtitle?: string;
  /** Point targets score by distance to the point, area targets by distance to the polygon. */
  kind: "point" | "area";
  /** The point for point targets; a representative point for areas. */
  lonlat: LonLat;
  feature?: AreaFeature;
  /** Lower = more prominent / easier. Only the ordering matters. */
  prominence: number;
  tier: Tier;
}
