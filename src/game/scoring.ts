/**
 * Scoring: 0–100 points per prompt, decaying exponentially with distance.
 * `k` is the distance at which you get ~37 points; inside `fullKm` you always get 100.
 * All tuning lives here.
 */
export interface ScoreScale {
  k: number;
  fullKm: number;
}

export const WORLD_SCALE: ScoreScale = { k: 750, fullKm: 25 };

/** Scale for a regional pool (one country, the US) from the diagonal of its extent. */
export function scaleForExtent(diagonalKm: number): ScoreScale {
  const k = Math.min(WORLD_SCALE.k, Math.max(40, diagonalKm * 0.07));
  return { k, fullKm: Math.max(3, k / 30) };
}

export function scoreFor(distanceKm: number, scale: ScoreScale): number {
  if (!isFinite(distanceKm)) return 0;
  if (distanceKm <= scale.fullKm) return 100;
  return Math.round(100 * Math.exp(-(distanceKm - scale.fullKm) / scale.k));
}

export const MAX_SET_SCORE = 500;
