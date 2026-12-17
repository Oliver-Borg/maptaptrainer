import { feature, mesh } from "topojson-client";
import type { Topology, GeometryCollection } from "topojson-specification";
import type { MultiLineString } from "geojson";
import type { AreaFeature } from "../game/types";

/** [name, lat, lon, adm0_a3, scalerank, pop_max, isCapital (0/1), adm1 name] */
export type CityRow = [string, number, number, string, number, number, number, string];

export interface CountryProps {
  name: string;
  labelrank: number;
  pop: number;
  noPrompt?: boolean;
}

export type CountryFeature = AreaFeature & { id: string; properties: CountryProps };
export type StateFeature = AreaFeature & { id: string };

export interface GameData {
  countries: CountryFeature[];
  countryById: Map<string, CountryFeature>;
  states: StateFeature[];
  cities: CityRow[];
  coastline: MultiLineString;
  countryBorders: MultiLineString;
  stateBorders: MultiLineString;
}

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(`${import.meta.env.BASE_URL}data/${path}`);
  if (!res.ok) throw new Error(`Failed to load ${path}: HTTP ${res.status}`);
  return res.json() as Promise<T>;
}

let cached: Promise<GameData> | null = null;

export function loadData(): Promise<GameData> {
  cached ??= (async () => {
    const [ct, st, cities] = await Promise.all([
      getJson<Topology>("countries.topo.json"),
      getJson<Topology>("us-states.topo.json"),
      getJson<CityRow[]>("cities.json"),
    ]);
    const cObj = ct.objects.countries as GeometryCollection;
    const sObj = st.objects.states as GeometryCollection;
    const countries = (feature(ct, cObj) as unknown as { features: CountryFeature[] }).features;
    const states = (feature(st, sObj) as unknown as { features: StateFeature[] }).features;
    return {
      countries,
      countryById: new Map(countries.map((c) => [c.id, c])),
      states,
      cities,
      coastline: mesh(ct, cObj, (a, b) => a === b),
      countryBorders: mesh(ct, cObj, (a, b) => a !== b),
      stateBorders: mesh(st, sObj, (a, b) => a !== b),
    };
  })();
  return cached;
}
