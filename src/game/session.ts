import { distanceToFeature, haversineKm } from "../geo/geo";
import { PromptGenerator, SET_SIZE } from "./generator";
import type { Pool } from "./pools";
import { scoreFor } from "./scoring";
import type { Difficulty, LonLat, Target } from "./types";

export interface RoundResult {
  target: Target;
  guess: LonLat;
  distanceKm: number;
  /** Where the distance is measured to: the city, or the nearest edge of an area. */
  nearest: LonLat;
  points: number;
}

/** One endless run: sets of five prompts, one after another. */
export class Session {
  readonly generator: PromptGenerator;
  set: Target[] = [];
  results: RoundResult[] = [];
  setNumber = 0;
  /** Totals of finished sets. */
  setTotals: number[] = [];

  constructor(
    readonly pool: Pool,
    difficulty: Difficulty,
    rng?: () => number,
  ) {
    this.generator = new PromptGenerator(pool.targets, difficulty, rng);
    this.nextSet();
  }

  get index(): number {
    return this.results.length;
  }

  get current(): Target | undefined {
    return this.set[this.index];
  }

  get setDone(): boolean {
    return this.results.length >= SET_SIZE;
  }

  get setScore(): number {
    return this.results.reduce((a, r) => a + r.points, 0);
  }

  get averageSet(): number | null {
    if (this.setTotals.length === 0) return null;
    return this.setTotals.reduce((a, b) => a + b, 0) / this.setTotals.length;
  }

  guess(lonlat: LonLat): RoundResult {
    const target = this.current;
    if (!target) throw new Error("Set is finished");
    let distanceKm: number;
    let nearest: LonLat;
    if (target.kind === "area" && target.feature) {
      ({ km: distanceKm, nearest } = distanceToFeature(lonlat, target.feature));
    } else {
      distanceKm = haversineKm(lonlat, target.lonlat);
      nearest = target.lonlat;
    }
    const result: RoundResult = { target, guess: lonlat, distanceKm, nearest, points: scoreFor(distanceKm, this.pool.scale) };
    this.results.push(result);
    if (this.setDone) this.setTotals.push(this.setScore);
    return result;
  }

  nextSet(): void {
    this.set = this.generator.nextSet();
    this.results = [];
    this.setNumber++;
  }
}
