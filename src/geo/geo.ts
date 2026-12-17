import { geoArea, geoBounds, geoContains } from "d3-geo";
import type { Feature, Geometry, Position } from "geojson";
import type { LonLat } from "../game/types";

export const EARTH_RADIUS_KM = 6371;
const KM_PER_DEG = (Math.PI * EARTH_RADIUS_KM) / 180;
const toRad = (d: number) => (d * Math.PI) / 180;

export function haversineKm(a: LonLat, b: LonLat): number {
  const dLat = toRad(b[1] - a[1]);
  const dLon = toRad(b[0] - a[0]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a[1])) * Math.cos(toRad(b[1])) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Calls fn for every ring (as a list of positions) in a Polygon / MultiPolygon. */
function forEachRing(geom: Geometry, fn: (ring: Position[]) => void) {
  if (geom.type === "Polygon") geom.coordinates.forEach(fn);
  else if (geom.type === "MultiPolygon") geom.coordinates.forEach((p) => p.forEach(fn));
  else if (geom.type === "GeometryCollection") geom.geometries.forEach((g) => forEachRing(g, fn));
}

const wrapLon = (d: number) => ((((d + 180) % 360) + 360) % 360) - 180;

/**
 * Distance from a point to the nearest edge of an area, plus that nearest point.
 * Zero (and the point itself) when the point is inside.
 * Segments are measured in a local equirectangular projection around the point,
 * which is accurate enough for scoring at the distances that matter.
 */
export function distanceToFeature(p: LonLat, feature: Feature): { km: number; nearest: LonLat } {
  if (geoContains(feature, p)) return { km: 0, nearest: p };
  const cosLat = Math.cos(toRad(p[1]));
  let best = Infinity;
  let bestPt: LonLat = p;
  forEachRing(feature.geometry, (ring) => {
    for (let i = 0; i + 1 < ring.length; i++) {
      // Local planar coordinates in degrees, relative to p.
      const ax = wrapLon(ring[i][0] - p[0]) * cosLat;
      const ay = ring[i][1] - p[1];
      const bx = wrapLon(ring[i + 1][0] - p[0]) * cosLat;
      const by = ring[i + 1][1] - p[1];
      const dx = bx - ax;
      const dy = by - ay;
      const len2 = dx * dx + dy * dy;
      let t = len2 > 0 ? -(ax * dx + ay * dy) / len2 : 0;
      t = Math.max(0, Math.min(1, t));
      const cx = ax + t * dx;
      const cy = ay + t * dy;
      const d2 = cx * cx + cy * cy;
      if (d2 < best) {
        best = d2;
        bestPt = [wrapLon(p[0] + cx / (cosLat || 1e-9)), p[1] + cy];
      }
    }
  });
  if (!isFinite(best)) return { km: Infinity, nearest: p };
  // Use the true great-circle distance to the nearest point found.
  return { km: haversineKm(p, bestPt), nearest: bestPt };
}

/** The largest polygon of a (Multi)Polygon feature, e.g. mainland France without overseas regions. */
export function largestPart<F extends Feature>(feature: F): F {
  const g = feature.geometry;
  if (g.type !== "MultiPolygon") return feature;
  let best = g.coordinates[0];
  let bestArea = -1;
  for (const poly of g.coordinates) {
    const a = geoArea({ type: "Polygon", coordinates: poly });
    if (a > bestArea) {
      bestArea = a;
      best = poly;
    }
  }
  return { ...feature, geometry: { type: "Polygon", coordinates: best } };
}

/** Diagonal of a GeoJSON object's bounding box, in km. */
export function extentKm(obj: Parameters<typeof geoBounds>[0]): number {
  const [[x0, y0], [x1, y1]] = geoBounds(obj);
  // geoBounds can cross the antimeridian (x0 > x1).
  const w = x1 >= x0 ? x1 - x0 : x1 + 360 - x0;
  const midLat = (y0 + y1) / 2;
  const wKm = w * KM_PER_DEG * Math.cos(toRad(midLat));
  const hKm = (y1 - y0) * KM_PER_DEG;
  return Math.hypot(wKm, hKm);
}
