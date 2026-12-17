import { describe, expect, it } from "vitest";
import type { Feature, Polygon } from "geojson";
import { assignTiers } from "../src/game/difficulty";
import { PromptGenerator, SET_SIZE, tiersForSet } from "../src/game/generator";
import { scaleForExtent, scoreFor, WORLD_SCALE } from "../src/game/scoring";
import type { Target, Tier } from "../src/game/types";
import { distanceToFeature, extentKm, haversineKm, largestPart } from "../src/geo/geo";

/** Deterministic PRNG for repeatable tests. */
function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeTargets(n: number): Target[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `t${i}`,
    name: `T${i}`,
    kind: "point" as const,
    lonlat: [0, 0] as [number, number],
    prominence: i,
    tier: 1 as Tier,
  }));
}

const square: Feature<Polygon> = {
  type: "Feature",
  properties: {},
  // Clockwise, as d3-geo expects for an exterior ring (otherwise it is the rest of the globe).
  geometry: {
    type: "Polygon",
    coordinates: [
      [
        [0, 0],
        [0, 10],
        [10, 10],
        [10, 0],
        [0, 0],
      ],
    ],
  },
};

describe("geo", () => {
  it("haversine matches known distances", () => {
    // London → Paris ≈ 344 km
    expect(haversineKm([-0.1276, 51.5072], [2.3522, 48.8566])).toBeGreaterThan(335);
    expect(haversineKm([-0.1276, 51.5072], [2.3522, 48.8566])).toBeLessThan(350);
    expect(haversineKm([10, 10], [10, 10])).toBe(0);
  });

  it("distanceToFeature is 0 inside and positive outside", () => {
    expect(distanceToFeature([5, 5], square).km).toBe(0);
    const out = distanceToFeature([12, 5], square);
    // 2° of longitude at 5°N ≈ 221 km, nearest point on the east edge.
    expect(out.km).toBeGreaterThan(210);
    expect(out.km).toBeLessThan(230);
    expect(out.nearest[0]).toBeCloseTo(10, 5);
    expect(out.nearest[1]).toBeCloseTo(5, 5);
  });

  it("measures to the middle of long edges, not just vertices", () => {
    // Directly north of the top edge's midpoint: vertices are ~5° away, the edge is 1° away.
    const d = distanceToFeature([5, 11], square).km;
    expect(d).toBeLessThan(120);
  });

  it("largestPart picks the biggest polygon", () => {
    const multi: Feature = {
      type: "Feature",
      properties: {},
      geometry: {
        type: "MultiPolygon",
        coordinates: [
          [[[0, 0], [0, 1], [1, 1], [1, 0], [0, 0]]],
          square.geometry.coordinates,
        ],
      },
    };
    expect(extentKm(largestPart(multi))).toBeCloseTo(extentKm(square), 0);
  });
});

describe("scoring", () => {
  it("is 100 within the full-score radius and decreases with distance", () => {
    expect(scoreFor(0, WORLD_SCALE)).toBe(100);
    expect(scoreFor(WORLD_SCALE.fullKm, WORLD_SCALE)).toBe(100);
    let prev = 101;
    for (const d of [50, 200, 500, 1000, 3000, 10000]) {
      const s = scoreFor(d, WORLD_SCALE);
      expect(s).toBeLessThanOrEqual(prev);
      expect(s).toBeGreaterThanOrEqual(0);
      prev = s;
    }
    expect(scoreFor(20000, WORLD_SCALE)).toBe(0);
    expect(scoreFor(Infinity, WORLD_SCALE)).toBe(0);
  });

  it("is stricter for small regions", () => {
    const japan = scaleForExtent(3000);
    expect(scoreFor(300, japan)).toBeLessThan(scoreFor(300, WORLD_SCALE));
  });
});

describe("difficulty tiers", () => {
  for (const n of [5, 12, 51, 69, 240, 7000]) {
    it(`covers every item with all 5 tiers in order (n=${n})`, () => {
      const tiered = assignTiers(makeTargets(n));
      expect(tiered).toHaveLength(n);
      const tiers = tiered.map((t) => t.tier);
      for (let i = 1; i < n; i++) expect(tiers[i]).toBeGreaterThanOrEqual(tiers[i - 1]);
      expect(new Set(tiers).size).toBe(Math.min(5, n));
      expect(tiers[0]).toBe(1);
    });
  }

  it("keeps the easiest world tier small", () => {
    const tiered = assignTiers(makeTargets(7000));
    expect(tiered.filter((t) => t.tier === 1).length).toBeLessThan(500);
  });
});

describe("generator", () => {
  const pool = assignTiers(makeTargets(100));

  it("ramp gives one prompt per tier, easiest first", () => {
    const gen = new PromptGenerator(pool, { type: "ramp" }, mulberry32(1));
    expect(gen.nextSet().map((t) => t.tier)).toEqual([1, 2, 3, 4, 5]);
  });

  it("fixed only uses the chosen tier", () => {
    const gen = new PromptGenerator(pool, { type: "fixed", tier: 3 }, mulberry32(2));
    for (let i = 0; i < 10; i++) for (const t of gen.nextSet()) expect(t.tier).toBe(3);
  });

  it("mix respects zero weights", () => {
    const rng = mulberry32(3);
    for (let i = 0; i < 50; i++) {
      const tiers = tiersForSet({ type: "mix", weights: [0, 1, 0, 1, 0] }, rng);
      expect(tiers).toHaveLength(SET_SIZE);
      for (const t of tiers) expect([2, 4]).toContain(t);
    }
  });

  it("does not repeat until a tier is exhausted", () => {
    const tier3 = pool.filter((t) => t.tier === 3);
    const gen = new PromptGenerator(pool, { type: "fixed", tier: 3 }, mulberry32(4));
    const seen: string[] = [];
    while (seen.length < tier3.length - (tier3.length % SET_SIZE)) seen.push(...gen.nextSet().map((t) => t.id));
    expect(new Set(seen).size).toBe(seen.length);
  });

  it("falls back to a neighbouring tier when one is empty", () => {
    const onlyEasy = pool.filter((t) => t.tier === 1);
    const gen = new PromptGenerator(onlyEasy, { type: "fixed", tier: 5 }, mulberry32(5));
    expect(gen.nextSet()).toHaveLength(SET_SIZE);
  });
});
