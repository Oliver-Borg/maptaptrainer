import {
  geoBounds,
  geoDistance,
  geoGraticule10,
  geoInterpolate,
  geoOrthographic,
  geoPath,
  type GeoPermissibleObjects,
  type GeoProjection,
} from "d3-geo";
import type { Feature } from "geojson";
import type { GameData } from "../data/load";
import type { LonLat } from "../game/types";
import { SatelliteLayer } from "./satellite";

export interface Overlay {
  /** Unconfirmed pin while the player is still deciding. */
  pending?: LonLat;
  guess?: LonLat;
  /** The answer point (city), or the nearest point of the answer area. */
  answer?: LonLat;
  /** Area to highlight on reveal. */
  highlight?: Feature;
}

interface View {
  rotate: [number, number];
  /** Zoom relative to the scale where the globe fills the canvas. */
  zoom: number;
}

const MIN_ZOOM = 0.8;
const MAX_ZOOM = 2000;
const TAP_SLOP_PX = 6;
const REVEAL_MAX_ZOOM = 6;

const COLORS = {
  space: "#0b1020",
  ocean: "#16304f",
  oceanEdge: "#0e2238",
  graticule: "rgba(255,255,255,0.06)",
  land: "#d9cfae",
  coast: "#7c7357",
  border: "rgba(80,60,40,0.75)",
  stateBorder: "rgba(80,60,40,0.5)",
  satBorder: "rgba(255,255,255,0.7)",
  satStateBorder: "rgba(255,255,255,0.45)",
  highlightFill: "rgba(255,170,40,0.45)",
  highlightStroke: "#ff9d00",
  guess: "#e5484d",
  answer: "#2fbf71",
  pending: "#e5484d",
  arc: "rgba(255,255,255,0.9)",
};

const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

export class Globe {
  borders = false;
  stateLines = false;
  /** Satellite imagery when available, otherwise the simple vector map. */
  satellite = true;
  overlay: Overlay = {};
  onTap: (lonlat: LonLat) => void = () => {};

  private ctx: CanvasRenderingContext2D;
  private projection: GeoProjection = geoOrthographic().clipAngle(90).precision(0.3);
  private view: View = { rotate: [-10, -25], zoom: 1 };
  private width = 0;
  private height = 0;
  private dpr = 1;
  private anim: number | null = null;
  private pointers = new Map<number, { x: number; y: number }>();
  private gesture: { moved: number; multi: boolean; startX: number; startY: number } | null = null;
  private pinchDist = 0;
  private queued = false;
  private landCollection: GeoPermissibleObjects;
  private sat: SatelliteLayer | null = null;

  constructor(
    private canvas: HTMLCanvasElement,
    private data: GameData,
    satCanvas?: HTMLCanvasElement,
  ) {
    this.ctx = canvas.getContext("2d")!;
    if (satCanvas) {
      try {
        this.sat = new SatelliteLayer(satCanvas, COLORS.space, () => this.requestDraw());
      } catch (e) {
        console.warn("Satellite view unavailable:", e);
        satCanvas.hidden = true;
      }
    }
    this.landCollection = { type: "FeatureCollection", features: data.countries };
    new ResizeObserver(() => this.resize()).observe(canvas);
    this.resize();
    this.bindInput();
  }

  // ---- view control ----

  private get baseScale() {
    return (Math.min(this.width, this.height) / 2) * 0.92;
  }

  /** Smoothly frame an object, or show the whole globe when obj is null. */
  fitTo(obj: GeoPermissibleObjects | null, animate = true) {
    const target = obj ? this.viewFor(obj) : { rotate: this.view.rotate, zoom: 1 };
    this.go(target, animate);
  }

  /** After a guess: show the guess and the answer together without zooming in further. */
  frameReveal(guess: LonLat, answer: LonLat, area?: Feature) {
    const mid = geoInterpolate(guess, answer)(0.5) as LonLat;
    const line: GeoPermissibleObjects = { type: "LineString", coordinates: [guess, answer] };
    // Extra padding so pins stay clear of the prompt and the bottom bar.
    const fit = this.viewFor(area ? { type: "GeometryCollection", geometries: [line as never, area.geometry] } : line, mid, 0.55);
    // Zoom in to show close misses, but not so far that the context is lost.
    this.go({ rotate: fit.rotate, zoom: Math.min(fit.zoom, Math.max(this.view.zoom, REVEAL_MAX_ZOOM)) });
  }

  private viewFor(obj: GeoPermissibleObjects, center?: LonLat, pad = 0.8): View {
    if (!center) {
      const [[x0, y0], [x1, y1]] = geoBounds(obj);
      let cx = (x0 + x1) / 2;
      if (x1 < x0) cx += 180; // bounds cross the antimeridian
      center = [cx, (y0 + y1) / 2];
    }
    const rotate: [number, number] = [-center[0], -center[1]];
    const p = geoOrthographic()
      .clipAngle(90)
      .rotate(rotate)
      .scale(1)
      .translate([0, 0]);
    const [[bx0, by0], [bx1, by1]] = geoPath(p).bounds(obj);
    const s = Math.min((this.width * pad) / Math.max(bx1 - bx0, 1e-6), (this.height * pad) / Math.max(by1 - by0, 1e-6));
    const zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, s / this.baseScale));
    return { rotate, zoom };
  }

  private go(target: View, animate = true) {
    if (this.anim !== null) cancelAnimationFrame(this.anim);
    this.anim = null;
    if (!animate) {
      this.view = target;
      this.requestDraw();
      return;
    }
    const from = { rotate: [...this.view.rotate] as [number, number], zoom: this.view.zoom };
    // Rotate the short way round.
    let dLon = ((target.rotate[0] - from.rotate[0] + 540) % 360) - 180;
    const dLat = target.rotate[1] - from.rotate[1];
    const zRatio = Math.log(target.zoom / from.zoom);
    const dist = Math.hypot(dLon, dLat) + Math.abs(zRatio) * 40;
    const duration = Math.min(1100, 350 + dist * 4);
    const t0 = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - t0) / duration);
      const e = ease(t);
      this.view = {
        rotate: [from.rotate[0] + dLon * e, from.rotate[1] + dLat * e],
        zoom: from.zoom * Math.exp(zRatio * e),
      };
      this.draw();
      this.anim = t < 1 ? requestAnimationFrame(step) : null;
    };
    this.anim = requestAnimationFrame(step);
  }

  rotateBy(dLon: number) {
    this.view.rotate = [this.view.rotate[0] + dLon, this.view.rotate[1]];
    this.requestDraw();
  }

  /** Zoom by a factor, keeping the point under `anchor` (CSS px) fixed when given. */
  zoomBy(factor: number, anchor?: [number, number]) {
    const ll = anchor ? this.invert(anchor[0], anchor[1]) : null;
    this.view.zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, this.view.zoom * factor));
    if (ll && anchor) {
      // Rotate so the anchored point lands back under the cursor (two passes converge).
      for (let i = 0; i < 2; i++) {
        this.applyView();
        const p = this.projection(ll);
        if (!p) break;
        const sens = 180 / (Math.PI * this.baseScale * this.view.zoom);
        const latScale = Math.max(0.2, Math.cos((this.view.rotate[1] * Math.PI) / 180) || 1);
        this.view.rotate = [
          this.view.rotate[0] + ((anchor[0] - p[0]) * sens) / latScale,
          Math.max(-90, Math.min(90, this.view.rotate[1] - (anchor[1] - p[1]) * sens)),
        ];
      }
    }
    this.requestDraw();
  }


  // ---- input ----

  private bindInput() {
    const c = this.canvas;
    c.style.touchAction = "none";

    c.addEventListener("pointerdown", (e) => {
      c.setPointerCapture(e.pointerId);
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.anim !== null) {
        cancelAnimationFrame(this.anim);
        this.anim = null;
      }
      if (this.pointers.size === 1) {
        this.gesture = { moved: 0, multi: false, startX: e.clientX, startY: e.clientY };
      } else {
        if (this.gesture) this.gesture.multi = true;
        this.pinchDist = this.currentPinchDist();
      }
    });

    c.addEventListener("pointermove", (e) => {
      const prev = this.pointers.get(e.pointerId);
      if (!prev) return;
      const dx = e.clientX - prev.x;
      const dy = e.clientY - prev.y;
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (!this.gesture) return;
      this.gesture.moved = Math.max(this.gesture.moved, Math.hypot(e.clientX - this.gesture.startX, e.clientY - this.gesture.startY));

      if (this.pointers.size >= 2) {
        const d = this.currentPinchDist();
        const [a, b] = [...this.pointers.values()];
        const rect = c.getBoundingClientRect();
        if (this.pinchDist > 0) this.zoomBy(d / this.pinchDist, [(a.x + b.x) / 2 - rect.left, (a.y + b.y) / 2 - rect.top]);
        this.pinchDist = d;
        return;
      }
      if (this.gesture.moved < TAP_SLOP_PX) return;
      // Degrees per pixel at the centre of the globe.
      const sens = 180 / (Math.PI * this.baseScale * this.view.zoom);
      this.view.rotate = [this.view.rotate[0] + dx * sens, Math.max(-90, Math.min(90, this.view.rotate[1] - dy * sens))];
      this.requestDraw();
    });

    const end = (e: PointerEvent) => {
      if (!this.pointers.delete(e.pointerId)) return;
      if (this.pointers.size > 0) return;
      const g = this.gesture;
      this.gesture = null;
      if (e.type === "pointerup" && g && !g.multi && g.moved < TAP_SLOP_PX) {
        const rect = c.getBoundingClientRect();
        const ll = this.invert(e.clientX - rect.left, e.clientY - rect.top);
        if (ll) this.onTap(ll);
      }
    };
    c.addEventListener("pointerup", end);
    c.addEventListener("pointercancel", end);

    c.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        const rect = c.getBoundingClientRect();
        this.zoomBy(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.002)), [e.clientX - rect.left, e.clientY - rect.top]);
      },
      { passive: false },
    );
  }

  private currentPinchDist() {
    const [a, b] = [...this.pointers.values()];
    return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
  }

  /** Screen (CSS px) → lon/lat, or null if off the globe. */
  private invert(x: number, y: number): LonLat | null {
    this.applyView();
    const ll = this.projection.invert?.([x, y]) as LonLat | undefined;
    if (!ll || !isFinite(ll[0]) || !isFinite(ll[1])) return null;
    // invert() also answers for points outside the disc; check the point is on the visible side.
    const p = this.projection(ll);
    if (!p || Math.hypot(p[0] - x, p[1] - y) > 1) return null;
    return ll;
  }

  // ---- drawing ----

  private resize() {
    const rect = this.canvas.getBoundingClientRect();
    this.dpr = window.devicePixelRatio || 1;
    this.width = Math.max(1, rect.width);
    this.height = Math.max(1, rect.height);
    this.canvas.width = Math.round(this.width * this.dpr);
    this.canvas.height = Math.round(this.height * this.dpr);
    this.draw();
  }

  private applyView() {
    this.projection
      .rotate(this.view.rotate)
      .scale(this.baseScale * this.view.zoom)
      .translate([this.width / 2, this.height / 2])
      // Skip geometry off screen; matters when zoomed in far.
      .clipExtent([
        [-10, -10],
        [this.width + 10, this.height + 10],
      ]);
  }

  requestDraw() {
    if (this.queued) return;
    this.queued = true;
    requestAnimationFrame(() => {
      this.queued = false;
      this.draw();
    });
  }

  private visible(ll: LonLat) {
    const center: LonLat = [-this.view.rotate[0], -this.view.rotate[1]];
    return geoDistance(ll, center) < Math.PI / 2 - 1e-3;
  }

  /** True when the imagery is drawn underneath and the vector base map is skipped. */
  get satelliteActive() {
    return this.satellite && !!this.sat?.ready;
  }

  draw() {
    const { ctx } = this;
    this.applyView();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    const path = geoPath(this.projection, ctx);
    const sat = this.satelliteActive;

    if (sat) {
      this.sat!.render({
        width: this.width,
        height: this.height,
        dpr: this.dpr,
        translate: this.projection.translate(),
        scale: this.projection.scale(),
        rotate: this.view.rotate,
        projection: this.projection,
      });
      ctx.clearRect(0, 0, this.width, this.height);
    } else {
      this.drawVectorBase(path);
    }

    this.drawOverlays(path, sat);
  }

  private drawVectorBase(path: ReturnType<typeof geoPath>) {
    const { ctx } = this;
    ctx.fillStyle = COLORS.space;
    ctx.fillRect(0, 0, this.width, this.height);
    const r = this.projection.scale();
    const [cx, cy] = this.projection.translate();

    // Ocean with a soft rim.
    const grad = ctx.createRadialGradient(cx - r * 0.3, cy - r * 0.3, r * 0.1, cx, cy, r);
    grad.addColorStop(0, COLORS.ocean);
    grad.addColorStop(1, COLORS.oceanEdge);
    ctx.beginPath();
    path({ type: "Sphere" });
    ctx.fillStyle = grad;
    ctx.fill();

    ctx.beginPath();
    path(geoGraticule10());
    ctx.strokeStyle = COLORS.graticule;
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.beginPath();
    path(this.landCollection);
    ctx.fillStyle = COLORS.land;
    ctx.fill();

    ctx.beginPath();
    path(this.data.coastline);
    ctx.strokeStyle = COLORS.coast;
    ctx.lineWidth = 0.8;
    ctx.stroke();
  }

  private drawOverlays(path: ReturnType<typeof geoPath>, sat: boolean) {
    const { ctx } = this;
    if (this.overlay.highlight) {
      ctx.beginPath();
      path(this.overlay.highlight);
      ctx.fillStyle = COLORS.highlightFill;
      ctx.fill();
    }

    if (this.borders && this.stateLines) {
      ctx.beginPath();
      path(this.data.stateBorders);
      ctx.strokeStyle = sat ? COLORS.satStateBorder : COLORS.stateBorder;
      ctx.lineWidth = 0.7;
      ctx.stroke();
    }
    if (this.borders) {
      ctx.beginPath();
      path(this.data.countryBorders);
      ctx.strokeStyle = sat ? COLORS.satBorder : COLORS.border;
      ctx.lineWidth = 0.9;
      ctx.stroke();
    }

    if (this.overlay.highlight) {
      ctx.beginPath();
      path(this.overlay.highlight);
      ctx.strokeStyle = COLORS.highlightStroke;
      ctx.lineWidth = 2;
      ctx.stroke();
    }

    const { guess, answer, pending } = this.overlay;
    if (guess && answer) {
      ctx.beginPath();
      path({ type: "LineString", coordinates: [guess, answer] });
      ctx.setLineDash([6, 5]);
      ctx.strokeStyle = COLORS.arc;
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.setLineDash([]);
    }
    if (answer) this.drawPin(answer, COLORS.answer);
    if (guess) this.drawPin(guess, COLORS.guess);
    if (pending) this.drawPin(pending, COLORS.pending, true);
  }

  private drawPin(ll: LonLat, color: string, hollow = false) {
    if (!this.visible(ll)) return;
    const p = this.projection(ll);
    if (!p) return;
    const { ctx } = this;
    ctx.beginPath();
    ctx.arc(p[0], p[1], 7, 0, Math.PI * 2);
    ctx.fillStyle = hollow ? "rgba(255,255,255,0.85)" : color;
    ctx.fill();
    ctx.lineWidth = hollow ? 3 : 2;
    ctx.strokeStyle = hollow ? color : "#fff";
    ctx.stroke();
  }
}
