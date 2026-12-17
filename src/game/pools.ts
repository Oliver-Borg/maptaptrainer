import { geoCentroid } from "d3-geo";
import type { GeoPermissibleObjects } from "d3-geo";
import type { GameData } from "../data/load";
import { extentKm, haversineKm, largestPart } from "../geo/geo";
import type { Feature } from "geojson";
import { assignTiers, cityProminence, countryProminence } from "./difficulty";
import { scaleForExtent, WORLD_SCALE, type ScoreScale } from "./scoring";
import type { LonLat, Settings, Target } from "./types";

export interface Pool {
  targets: Target[];
  /** What the view should frame at the start of each prompt; null = whole globe. */
  fit: GeoPermissibleObjects | null;
  scale: ScoreScale;
  /** Draw US state lines when borders are on. */
  stateLines: boolean;
  /** Short label for the run, e.g. "Cities in Japan". */
  label: string;
}

/** Countries need this many cities to be offered in single-country mode. */
export const MIN_COUNTRY_CITIES = 8;

const CONTIGUOUS_US: GeoPermissibleObjects = {
  type: "LineString",
  coordinates: [
    [-124.8, 24.5],
    [-66.9, 49.4],
  ],
};

export function countryCityCounts(data: GameData): Map<string, number> {
  const counts = new Map<string, number>();
  for (const c of data.cities) counts.set(c[3], (counts.get(c[3]) ?? 0) + 1);
  return counts;
}

/** Countries offered in single-country mode, alphabetical. */
export function playableCountries(data: GameData): { id: string; name: string; count: number }[] {
  const counts = countryCityCounts(data);
  return data.countries
    .filter((c) => (counts.get(c.id) ?? 0) >= MIN_COUNTRY_CITIES)
    .map((c) => ({ id: c.id, name: c.properties.name, count: counts.get(c.id)! }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The area to frame for a country: its cities, minus far-away outliers
 * (overseas regions like French Guiana), so the view isn't zoomed out to half the globe.
 */
function homeRegion(main: Feature, targets: Target[]): GeoPermissibleObjects {
  const center = geoCentroid(main) as LonLat;
  const reach = Math.max(1500, 1.5 * extentKm(main));
  const near = targets.map((t) => t.lonlat).filter((p) => haversineKm(p, center) <= reach);
  return near.length >= 2 ? { type: "MultiPoint", coordinates: near } : main;
}

function cityTargets(data: GameData, filterCountry?: string): Target[] {
  const rows = filterCountry ? data.cities.filter((c) => c[3] === filterCountry) : data.cities;
  // Disambiguate repeated names (e.g. several Springfields) with the region.
  const nameCount = new Map<string, number>();
  for (const r of rows) nameCount.set(r[0], (nameCount.get(r[0]) ?? 0) + 1);
  return rows.map(([name, lat, lon, adm0, scalerank, pop, capital, adm1]) => {
    const country = data.countryById.get(adm0)?.properties.name ?? adm0;
    const parts: string[] = [];
    if (nameCount.get(name)! > 1 && adm1) parts.push(adm1);
    if (!filterCountry) parts.push(country);
    return {
      id: `city:${name}|${adm0}|${lat},${lon}`,
      name,
      subtitle: parts.join(", ") || undefined,
      kind: "point" as const,
      lonlat: [lon, lat] as LonLat,
      prominence: cityProminence(scalerank, pop, capital === 1),
      tier: 1 as const,
    };
  });
}

export function buildPool(data: GameData, settings: Settings): Pool {
  switch (settings.mode) {
    case "world-cities":
      return {
        targets: assignTiers(cityTargets(data)),
        fit: null,
        scale: WORLD_SCALE,
        stateLines: false,
        label: "World cities",
      };

    case "countries": {
      const targets = data.countries
        .filter((c) => !c.properties.noPrompt)
        .map((c) => ({
          id: `country:${c.id}`,
          name: c.properties.name,
          kind: "area" as const,
          lonlat: geoCentroid(largestPart(c)) as LonLat,
          feature: c,
          prominence: countryProminence(c.properties.labelrank, c.properties.pop),
          tier: 1 as const,
        }));
      return {
        targets: assignTiers(targets),
        fit: null,
        // Tapping inside the country is 100; misses decay a bit faster than for cities.
        scale: { k: 500, fullKm: 0 },
        stateLines: false,
        label: "Countries",
      };
    }

    case "country-cities": {
      const country = data.countryById.get(settings.country);
      if (!country) throw new Error(`Unknown country ${settings.country}`);
      const targets = assignTiers(cityTargets(data, settings.country));
      const fit = settings.country === "USA" ? CONTIGUOUS_US : homeRegion(largestPart(country), targets);
      return {
        targets,
        fit,
        scale: scaleForExtent(extentKm(fit)),
        stateLines: settings.country === "USA",
        label: `Cities in ${country.properties.name}`,
      };
    }

    case "us-states": {
      const targets = data.states.map((s) => {
        const part = largestPart(s);
        return {
          id: `state:${s.id}`,
          name: s.properties.name,
          kind: "area" as const,
          lonlat: geoCentroid(part) as LonLat,
          feature: s,
          // Bigger states are easier to find; DC is the hardest.
          prominence: -extentKm(part),
          tier: 1 as const,
        };
      });
      return {
        targets: assignTiers(targets),
        fit: CONTIGUOUS_US,
        scale: { k: 250, fullKm: 0 },
        stateLines: true,
        label: "US states",
      };
    }
  }
}
