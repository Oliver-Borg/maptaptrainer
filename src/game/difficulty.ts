import type { Tier } from "./types";

/**
 * Cumulative share of the pool (most prominent first) that ends each tier.
 * Skewed so "Very easy" is genuinely well known in big pools (the world has ~7k cities).
 */
const TIER_CUTS = [0.06, 0.16, 0.35, 0.6, 1];

/**
 * Sorts items by prominence (ascending) and assigns tiers 1–5.
 * Every tier gets at least min(8, n/5) items so small pools (one country) still vary.
 */
export function assignTiers<T extends { prominence: number; tier: Tier }>(items: T[]): T[] {
  const sorted = [...items].sort((a, b) => a.prominence - b.prominence);
  const n = sorted.length;
  if (n === 0) return sorted;
  const minPerTier = Math.max(1, Math.min(8, Math.floor(n / 5)));
  let start = 0;
  for (let t = 0; t < 5; t++) {
    const remainingTiers = 4 - t;
    let end = t === 4 ? n : Math.max(Math.round(TIER_CUTS[t] * n), start + minPerTier);
    // Leave enough items for the tiers after this one.
    end = Math.min(end, n - remainingTiers * minPerTier);
    end = Math.max(end, Math.min(n, start + 1));
    for (let i = start; i < end; i++) sorted[i].tier = (t + 1) as Tier;
    start = end;
  }
  return sorted;
}

/**
 * City prominence: a blend of Natural Earth scalerank and population, capitals first.
 * scalerank alone undervalues big cities next to bigger ones (Yokohama ranks like a small town).
 */
export function cityProminence(scalerank: number, pop: number, isCapital: boolean): number {
  return 0.6 * scalerank + 1.5 * (7 - Math.log10(Math.max(pop, 1))) - (isCapital ? 2.5 : 0);
}

/** Country prominence: Natural Earth label rank, nudged by population. */
export function countryProminence(labelrank: number, pop: number): number {
  return labelrank + 0.5 * (8 - Math.log10(Math.max(pop, 1)));
}
