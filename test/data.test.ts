// Checks the generated data files and the pools built from them.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { feature, mesh } from "topojson-client";
import type { GeometryCollection, Topology } from "topojson-specification";
import type { CityRow, CountryFeature, GameData, StateFeature } from "../src/data/load";
import { buildPool, playableCountries } from "../src/game/pools";
import { Session } from "../src/game/session";
import type { Settings } from "../src/game/types";

const read = <T>(f: string): T => JSON.parse(readFileSync(new URL(`../public/data/${f}`, import.meta.url), "utf8"));

function loadTestData(): GameData {
  const ct = read<Topology>("countries.topo.json");
  const st = read<Topology>("us-states.topo.json");
  const cObj = ct.objects.countries as GeometryCollection;
  const sObj = st.objects.states as GeometryCollection;
  const countries = (feature(ct, cObj) as unknown as { features: CountryFeature[] }).features;
  return {
    countries,
    countryById: new Map(countries.map((c) => [c.id, c])),
    states: (feature(st, sObj) as unknown as { features: StateFeature[] }).features,
    cities: read<CityRow[]>("cities.json"),
    coastline: mesh(ct, cObj, (a, b) => a === b),
    countryBorders: mesh(ct, cObj, (a, b) => a !== b),
    stateBorders: mesh(st, sObj, (a, b) => a !== b),
  };
}

const data = loadTestData();
const base: Settings = { mode: "world-cities", country: "JPN", difficulty: { type: "ramp" }, borders: false, satellite: true, confirm: true };

describe("data + pools", () => {
  it("has the expected shapes", () => {
    expect(data.countries.length).toBeGreaterThan(200);
    expect(data.states).toHaveLength(51);
    expect(data.cities.length).toBeGreaterThan(5000);
  });

  it("famous cities are very easy in world mode", () => {
    const pool = buildPool(data, base);
    const tierOf = (name: string) => pool.targets.find((t) => t.name === name)?.tier;
    for (const name of ["Tokyo", "Paris", "London", "New York", "Cairo"]) expect(tierOf(name)).toBe(1);
  });

  it("countries mode: tapping inside a country scores 100", () => {
    const pool = buildPool(data, { ...base, mode: "countries" });
    const france = pool.targets.find((t) => t.name === "France")!;
    const s = new Session({ ...pool, targets: [france] }, { type: "fixed", tier: france.tier });
    const r = s.guess([2.35, 48.85]); // Paris
    expect(r.distanceKm).toBe(0);
    expect(r.points).toBe(100);
  });

  it("country-cities mode only has that country's cities", () => {
    const pool = buildPool(data, { ...base, mode: "country-cities", country: "JPN" });
    expect(pool.targets.length).toBeGreaterThan(30);
    expect(pool.label).toBe("Cities in Japan");
    expect(pool.targets.some((t) => t.name === "Ōsaka")).toBe(true);
    expect(pool.targets.some((t) => t.name === "Paris")).toBe(false);
    expect(pool.scale.k).toBeLessThan(750);
  });

  it("US states mode scores a tap in Texas for Texas", () => {
    const pool = buildPool(data, { ...base, mode: "us-states" });
    expect(pool.targets).toHaveLength(51);
    const tx = pool.targets.find((t) => t.name === "Texas")!;
    expect(tx.tier).toBeLessThanOrEqual(2);
    const s = new Session({ ...pool, targets: [tx] }, { type: "fixed", tier: tx.tier });
    expect(s.guess([-97.74, 30.27]).points).toBe(100); // Austin
  });

  it("offers well-known countries in the picker", () => {
    const names = playableCountries(data).map((c) => c.name);
    for (const n of ["Japan", "France", "Brazil", "United States of America", "Germany"]) expect(names).toContain(n);
  });
});
