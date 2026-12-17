import type { Difficulty, Target, Tier } from "./types";

export const SET_SIZE = 5;

type Rng = () => number;

function shuffle<T>(arr: T[], rng: Rng): T[] {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/** Tiers for each slot of one set. */
export function tiersForSet(difficulty: Difficulty, rng: Rng): Tier[] {
  switch (difficulty.type) {
    case "fixed":
      return Array(SET_SIZE).fill(difficulty.tier);
    case "ramp":
      return [1, 2, 3, 4, 5];
    case "mix": {
      const w = difficulty.weights.map((x) => Math.max(0, x));
      const total = w.reduce((a, b) => a + b, 0);
      if (total <= 0) return [1, 2, 3, 4, 5];
      return Array.from({ length: SET_SIZE }, () => {
        let r = rng() * total;
        for (let i = 0; i < 5; i++) {
          r -= w[i];
          if (r < 0) return (i + 1) as Tier;
        }
        return 5 as Tier;
      });
    }
  }
}

/**
 * Endless prompt source. Each tier is a shuffled bag that is refilled only
 * when emptied, so nothing repeats until that tier's pool is exhausted.
 */
export class PromptGenerator {
  private bags = new Map<Tier, Target[]>();
  private byTier = new Map<Tier, Target[]>();

  constructor(
    pool: Target[],
    private difficulty: Difficulty,
    private rng: Rng = Math.random,
  ) {
    for (const t of pool) {
      const list = this.byTier.get(t.tier) ?? [];
      list.push(t);
      this.byTier.set(t.tier, list);
    }
    if (pool.length === 0) throw new Error("Empty prompt pool");
  }

  nextSet(): Target[] {
    const set: Target[] = [];
    for (const tier of tiersForSet(this.difficulty, this.rng)) {
      set.push(this.draw(this.availableTier(tier), set));
    }
    return set;
  }

  /** Falls back to the nearest non-empty tier. */
  private availableTier(tier: Tier): Tier {
    for (let d = 0; d < 5; d++) {
      for (const t of [tier - d, tier + d]) {
        if (t >= 1 && t <= 5 && this.byTier.get(t as Tier)?.length) return t as Tier;
      }
    }
    throw new Error("Empty prompt pool");
  }

  private draw(tier: Tier, avoid: Target[]): Target {
    let bag = this.bags.get(tier);
    if (!bag || bag.length === 0) {
      bag = shuffle([...this.byTier.get(tier)!], this.rng);
      this.bags.set(tier, bag);
    }
    // Avoid a repeat within the same set when the tier has alternatives.
    const idx = bag.findIndex((t) => !avoid.some((a) => a.id === t.id));
    const [picked] = bag.splice(idx >= 0 ? idx : 0, 1);
    return picked;
  }
}
