/**
 * Streams high-resolution satellite tiles for the current view into one
 * "detail" texture (the atlas) that the globe shader draws over the base map.
 *
 * Tiles are in the WGS84 (EPSG:4326) grid: level z has 2^(z+1) × 2^z tiles of
 * 256 px, each covering 180/2^z degrees square. That grid is linear in lon/lat,
 * so the shader can address the whole atlas with an origin and a span.
 *
 * - The atlas is sized to the screen, so the level that matches the screen's
 *   pixel density always fits and panning never forces a coarser level.
 * - The level only changes when the zoom changes (or the view stops fitting);
 *   panning keeps it, so already-sharp imagery never turns blurry.
 * - When the atlas moves or changes level, the old atlas is copied into the new
 *   one on the GPU (scaled if the level changed), so nothing flashes; real
 *   tiles then replace the stand-in, a few uploads per frame.
 * - Fetching waits until the level has settled, so a fast zoom doesn't
 *   download every level in between.
 */
import type { GeoProjection } from "d3-geo";

export const DETAIL_SOURCE = {
  // Keep in sync with scripts/build-imagery.mjs, which builds the base texture from the same mosaic.
  url: (z: number, row: number, col: number) =>
    `https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2024/default/WGS84/${z}/${row}/${col}.jpg`,
  /** Sentinel-2 is 10 m/px; deeper levels only upscale. */
  maxLevel: 14,
};

const TILE = 256;
/** Texture unit for the atlas. Uploads bind here too, so they never disturb unit 0 (the base map). */
export const DETAIL_UNIT = 1;
const MAX_CONCURRENT = 8;
const CACHE_SIZE = 500;
const UPLOADS_PER_FRAME = 6;
/** Wait this long after the level changes before fetching its tiles. */
const SETTLE_MS = 150;
/**
 * Texels per screen pixel at the chosen level ranges up to √2 (levels are 2×
 * apart and we round); the atlas allows for that plus the globe's curvature.
 */
const ATLAS_DENSITY = 1.6;

export interface DetailRect {
  /** Longitude of the atlas's west edge (may be outside ±180; the shader wraps). */
  lon: number;
  /** Latitude of the atlas's north edge. */
  lat: number;
  /** Degrees covered by the whole atlas texture, west→east and north→south. */
  spanX: number;
  spanY: number;
}

interface Plan {
  z: number;
  /** Unwrapped column and row of the atlas's top-left tile. */
  col0: number;
  row0: number;
}

interface Range {
  colW: number;
  colE: number;
  rowN: number;
  rowS: number;
}

const key = (z: number, row: number, col: number) => `${z}/${row}/${col}`;
const tileDeg = (z: number) => 180 / 2 ** z;
const wrap = (d: number) => ((((d + 180) % 360) + 360) % 360) - 180;
const mod = (a: number, n: number) => ((a % n) + n) % n;
const wrapCol = (z: number, col: number) => mod(col, 2 ** (z + 1));

export class DetailTiles {
  /** Current atlas placement, or null when the base map is detailed enough. */
  rect: DetailRect | null = null;

  /** Atlas size in tiles. */
  private cols = 0;
  private rows = 0;
  private textures: WebGLTexture[] = [];
  private fbos: WebGLFramebuffer[] = [];
  private current = 0;
  private plan: Plan | null = null;
  /** The ideal (unconstrained) level when the plan was made; a change means the zoom changed. */
  private planIdeal = -1;
  /** The plan whose imagery is in the current texture (kept while detail is off). */
  private contentPlan: Plan | null = null;
  private planSince = 0;
  private cache = new Map<string, ImageBitmap>(); // insertion order = LRU order
  private failed = new Set<string>();
  private inflight = new Set<string>();
  private wanted: { z: number; row: number; col: number; dist: number }[] = [];
  private uploads: { r: number; c: number; k: string }[] = [];
  private settleTimer: number | null = null;
  private maxTiles: number;

  constructor(
    private gl: WebGL2RenderingContext,
    /** Pixels per degree the base texture already provides. */
    private basePxPerDeg: number,
    private onUpdate: () => void,
  ) {
    this.maxTiles = Math.floor((gl.getParameter(gl.MAX_TEXTURE_SIZE) as number) / TILE);
    // Dev-only handle for inspecting the streamer from the console.
    if (import.meta.env.DEV) (window as unknown as { __tiles: DetailTiles }).__tiles = this;
  }

  bind() {
    const { gl } = this;
    gl.activeTexture(gl.TEXTURE0 + DETAIL_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, this.textures[this.current] ?? null);
  }

  /** Call every frame with the current projection; cheap when nothing changed. */
  update(projection: GeoProjection, width: number, height: number, dpr: number) {
    this.ensureAtlas(width, height, dpr);
    this.drainUploads();

    const pxPerDeg = (projection.scale() * dpr * Math.PI) / 180;
    // The level whose texel size is closest to a screen pixel.
    const ideal = Math.min(DETAIL_SOURCE.maxLevel, Math.round(Math.log2((pxPerDeg * 180) / TILE)));
    const baseLevel = Math.floor(Math.log2((this.basePxPerDeg * 180) / TILE));
    const bounds = ideal > baseLevel ? this.visibleBounds(projection, width, height) : null;
    if (!bounds) {
      this.setPlan(null);
      return;
    }
    const rangeAt = (z: number): Range => {
      const d = tileDeg(z);
      return {
        colW: Math.floor((bounds.west + 180) / d),
        colE: Math.floor((bounds.east + 180) / d),
        rowN: Math.max(0, Math.floor((90 - bounds.north) / d)),
        rowS: Math.min(2 ** z - 1, Math.floor((90 - bounds.south) / d)),
      };
    };
    const covers = (p: Plan, r: Range) =>
      r.colW >= p.col0 && r.colE < p.col0 + this.cols && r.rowN >= p.row0 && r.rowS < p.row0 + this.rows;

    // Panning (same zoom): keep the level and the atlas while they cover the view.
    const p = this.plan;
    if (p && this.planIdeal === ideal) {
      const r = rangeAt(p.z);
      if (covers(p, r)) {
        this.queueVisible(p.z, r, bounds.centerLon, bounds.centerLat);
        return;
      }
    }

    // Otherwise pick the finest level that fits (normally the ideal one).
    for (let z = ideal; z > baseLevel; z--) {
      const r = rangeAt(z);
      const cols = r.colE - r.colW + 1;
      const rows = r.rowS - r.rowN + 1;
      if (cols > this.cols || rows > this.rows) continue;
      // Panning onto a level that only differs because the view no longer fits
      // the old one: stay on the old level if possible, to keep it sharp.
      if (p && this.planIdeal === ideal && p.z !== z) {
        const rp = rangeAt(p.z);
        if (rp.colE - rp.colW + 1 <= this.cols && rp.rowS - rp.rowN + 1 <= this.rows) {
          this.setPlan(this.placeAtlas(p.z, rp), ideal);
          this.queueVisible(p.z, rp, bounds.centerLon, bounds.centerLat);
          return;
        }
      }
      if (!(p && p.z === z && covers(p, r))) this.setPlan(this.placeAtlas(z, r), ideal);
      this.planIdeal = ideal;
      this.queueVisible(z, r, bounds.centerLon, bounds.centerLat);
      return;
    }
    this.setPlan(null);
  }

  /** Atlas position for a needed range, centred so small pans stay inside it. */
  private placeAtlas(z: number, r: Range): Plan {
    const cols = r.colE - r.colW + 1;
    const rows = r.rowS - r.rowN + 1;
    const col0 = r.colW - Math.floor((this.cols - cols) / 2);
    const row0 = Math.max(0, Math.min(Math.max(0, 2 ** z - this.rows), r.rowN - Math.floor((this.rows - rows) / 2)));
    return { z, col0, row0 };
  }

  /** (Re)creates the two atlas textures when the screen needs a bigger atlas. */
  private ensureAtlas(width: number, height: number, dpr: number) {
    // Cap the density used for sizing so 3× phone screens don't need huge textures.
    const need = (px: number) => Math.min(this.maxTiles, Math.ceil((px * Math.min(dpr, 2) * ATLAS_DENSITY) / TILE) + 2);
    const cols = need(width);
    const rows = need(height);
    if (cols <= this.cols && rows <= this.rows) return;
    const { gl } = this;
    for (const t of this.textures) gl.deleteTexture(t);
    for (const f of this.fbos) gl.deleteFramebuffer(f);
    this.textures = [];
    this.fbos = [];
    this.cols = Math.max(cols, this.cols);
    this.rows = Math.max(rows, this.rows);
    gl.activeTexture(gl.TEXTURE0 + DETAIL_UNIT);
    for (let i = 0; i < 2; i++) {
      const tex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, this.cols * TILE, this.rows * TILE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      const fbo = gl.createFramebuffer()!;
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      this.textures.push(tex);
      this.fbos.push(fbo);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    // Start over: the old placement doesn't fit the new texture size.
    this.plan = null;
    this.contentPlan = null;
    this.rect = null;
    this.uploads = [];
  }

  private rectOf(p: Plan): DetailRect {
    const d = tileDeg(p.z);
    return { lon: -180 + p.col0 * d, lat: 90 - p.row0 * d, spanX: this.cols * d, spanY: this.rows * d };
  }

  /**
   * Lon/lat bounds of what's on screen, with longitudes unwrapped around the
   * view centre so ranges across the antimeridian stay contiguous.
   */
  private visibleBounds(projection: GeoProjection, width: number, height: number) {
    const rot = projection.rotate();
    const centerLon = -rot[0];
    const centerLat = -rot[1];
    let west = Infinity,
      east = -Infinity,
      south = Infinity,
      north = -Infinity;
    const N = 8;
    for (let i = 0; i <= N; i++) {
      for (let j = 0; j <= N; j++) {
        // Sample the screen edges densely and the interior sparsely.
        if (i > 0 && i < N && j > 0 && j < N && (i + j) % 2) continue;
        const x = (i / N) * width;
        const y = (j / N) * height;
        const ll = projection.invert!([x, y]);
        if (!ll || !isFinite(ll[0])) continue;
        const back = projection(ll);
        if (!back || Math.hypot(back[0] - x, back[1] - y) > 1) continue; // off the globe
        const rel = wrap(ll[0] - centerLon);
        west = Math.min(west, rel);
        east = Math.max(east, rel);
        south = Math.min(south, ll[1]);
        north = Math.max(north, ll[1]);
      }
    }
    if (!isFinite(west)) return null;
    // A visible pole means every longitude is on screen.
    for (const pole of [90, -90]) {
      const p = projection([0, pole]);
      const visible = Math.abs(centerLat - pole) < 90;
      if (visible && p && p[0] >= 0 && p[0] <= width && p[1] >= 0 && p[1] <= height) {
        west = -180;
        east = 180;
        if (pole > 0) north = 90;
        else south = -90;
      }
    }
    return { west: centerLon + west, east: centerLon + east, south, north, centerLon, centerLat };
  }

  private setPlan(plan: Plan | null, ideal = -1) {
    const old = this.plan;
    this.planIdeal = ideal;
    if (plan === old || (plan && old && plan.z === old.z && plan.col0 === old.col0 && plan.row0 === old.row0)) return;
    this.plan = plan;
    this.wanted = [];
    this.uploads = [];
    if (!plan) {
      this.rect = null;
      return;
    }
    if (!old || old.z !== plan.z) this.planSince = performance.now();
    this.rect = this.rectOf(plan);

    // Build the new atlas in the other texture, starting from a (scaled) copy of
    // the old one, so the view never flashes back to the low-res base.
    const { gl } = this;
    const next = 1 - this.current;
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.fbos[next]);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const prev = this.contentPlan;
    if (prev) this.copyAtlas(prev, plan, this.fbos[this.current]);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
    this.current = next;
    this.contentPlan = plan;

    // Upload cached tiles the copy didn't already provide exactly (same-level
    // tiles that were inside the old atlas are already pixel-exact).
    const sameLevel = prev && prev.z === plan.z;
    const n = 2 ** (plan.z + 1);
    for (let r = 0; r < this.rows; r++) {
      const row = plan.row0 + r;
      if (row >= 2 ** plan.z) break;
      for (let c = 0; c < this.cols; c++) {
        if (sameLevel) {
          const oc = mod(plan.col0 + c - prev.col0, n);
          const or = row - prev.row0;
          if (or >= 0 && or < this.rows && oc < this.cols) continue;
        }
        const k = key(plan.z, row, wrapCol(plan.z, plan.col0 + c));
        if (this.cache.has(k)) this.uploads.push({ r, c, k });
      }
    }
  }

  /**
   * Copies the part of the old atlas that overlaps the new one into the bound
   * draw framebuffer, scaled to the new level. Rectangles are clipped here
   * because some drivers mis-scale blits that extend far outside the target.
   */
  private copyAtlas(prev: Plan, plan: Plan, src: WebGLFramebuffer) {
    const ratio = 2 ** (plan.z - prev.z); // new texels per old texel
    // Beyond 16× the copy is too blurry to be worth it; the base map shows instead.
    if (ratio > 16 || ratio < 1 / 16) return;
    const a = this.rectOf(prev);
    const b = this.rectOf(plan);
    const pxPerDeg = TILE / tileDeg(plan.z);
    const x0 = wrap(a.lon - b.lon) * pxPerDeg; // old atlas's top-left, in new pixels
    const y0 = (b.lat - a.lat) * pxPerDeg;
    const W = this.cols * TILE;
    const H = this.rows * TILE;
    // Part of the old atlas that lands inside the new one, in old pixels, rounded outward.
    const sx0 = Math.max(0, Math.floor(-x0 / ratio));
    const sy0 = Math.max(0, Math.floor(-y0 / ratio));
    const sx1 = Math.min(W, Math.ceil((W - x0) / ratio));
    const sy1 = Math.min(H, Math.ceil((H - y0) / ratio));
    if (sx1 <= sx0 || sy1 <= sy0) return;
    const dx = (s: number) => Math.round(x0 + s * ratio);
    const dy = (s: number) => Math.round(y0 + s * ratio);
    const { gl } = this;
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, src);
    gl.blitFramebuffer(sx0, sy0, sx1, sy1, dx(sx0), dy(sy0), dx(sx1), dy(sy1), gl.COLOR_BUFFER_BIT, ratio === 1 ? gl.NEAREST : gl.LINEAR);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
  }

  private drainUploads() {
    for (let i = 0; i < UPLOADS_PER_FRAME && this.uploads.length > 0; i++) {
      const { r, c, k } = this.uploads.pop()!;
      const img = this.cache.get(k);
      if (img) this.upload(img, r, c);
    }
    if (this.uploads.length > 0) this.onUpdate();
  }

  private upload(src: TexImageSource, r: number, c: number) {
    const { gl } = this;
    gl.activeTexture(gl.TEXTURE0 + DETAIL_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, this.textures[this.current]);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, c * TILE, r * TILE, TILE, TILE, gl.RGBA, gl.UNSIGNED_BYTE, src);
  }

  private queueVisible(z: number, range: Range, cLon: number, cLat: number) {
    const d = tileDeg(z);
    const cc = (cLon + 180) / d;
    const cr = (90 - cLat) / d;
    const wanted: typeof this.wanted = [];
    for (let row = range.rowN; row <= range.rowS; row++) {
      for (let uc = range.colW; uc <= range.colE; uc++) {
        const col = wrapCol(z, uc);
        const k = key(z, row, col);
        if (this.cache.has(k) || this.failed.has(k) || this.inflight.has(k)) continue;
        wanted.push({ z, row, col, dist: Math.hypot(uc + 0.5 - cc, row + 0.5 - cr) });
      }
    }
    // Nearest the centre last, because pump() pops from the end.
    this.wanted = wanted.sort((a, b) => b.dist - a.dist);
    this.pump();
  }

  private pump() {
    const wait = SETTLE_MS - (performance.now() - this.planSince);
    if (wait > 0) {
      if (this.settleTimer === null) {
        this.settleTimer = window.setTimeout(() => {
          this.settleTimer = null;
          this.pump();
        }, wait + 5);
      }
      return;
    }
    while (this.inflight.size < MAX_CONCURRENT && this.wanted.length > 0) {
      const t = this.wanted.pop()!;
      if (t.z !== this.plan?.z) continue;
      this.fetchTile(t.z, t.row, t.col);
    }
  }

  private async fetchTile(z: number, row: number, col: number) {
    const k = key(z, row, col);
    this.inflight.add(k);
    try {
      const res = await fetch(DETAIL_SOURCE.url(z, row, col), { mode: "cors" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const bitmap = await createImageBitmap(await res.blob());
      this.cache.set(k, bitmap);
      this.evict();
      this.place(z, row, col, k);
    } catch {
      this.failed.add(k);
    } finally {
      this.inflight.delete(k);
      this.pump();
    }
  }

  /** Queue a freshly loaded tile for upload if it belongs to the current atlas. */
  private place(z: number, row: number, col: number, k: string) {
    const p = this.plan;
    if (!p || p.z !== z) return;
    const r = row - p.row0;
    const c = mod(col - p.col0, 2 ** (z + 1));
    if (r < 0 || r >= this.rows || c >= this.cols) return;
    this.uploads.push({ r, c, k });
    this.onUpdate();
  }

  private evict() {
    while (this.cache.size > CACHE_SIZE) {
      const [k, bmp] = this.cache.entries().next().value as [string, ImageBitmap];
      this.cache.delete(k);
      bmp.close();
    }
  }
}
