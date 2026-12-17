import { SET_SIZE } from "../game/generator";
import { MAX_SET_SCORE } from "../game/scoring";
import { Session, type RoundResult } from "../game/session";
import type { LonLat, Settings } from "../game/types";
import type { Globe } from "../render/globe";
import { getBest, recordMiss, recordSet, runKey } from "../storage";
import { $, el, formatKm, pointsColor } from "./dom";

/** Points below this count as a miss for the "most missed" list. */
const MISS_THRESHOLD = 50;

type Phase = "guessing" | "revealed" | "summary";

/** Runs one endless training session on the globe. */
export class PlayController {
  private phase: Phase = "guessing";
  private pending: LonLat | null = null;

  constructor(
    private globe: Globe,
    private session: Session,
    private settings: Settings,
    private onSettingsChange: (s: Settings) => void,
  ) {
    globe.borders = settings.borders;
    globe.satellite = settings.satellite;
    globe.stateLines = session.pool.stateLines;
    globe.onTap = (ll) => this.tap(ll);
    $("hud").hidden = false;
    $("controls").hidden = false;
    $("summary").hidden = true;
    this.syncBordersBtn();
    this.startRound();
  }

  /** The main action: lock in / next / next set. Bound to Enter and the action button. */
  action() {
    if (this.phase === "guessing" && this.pending) this.submit(this.pending);
    else if (this.phase === "revealed") this.advance();
    else if (this.phase === "summary") this.nextSet();
  }

  toggleBorders() {
    this.globe.borders = !this.globe.borders;
    this.settings.borders = this.globe.borders;
    this.onSettingsChange(this.settings);
    this.syncBordersBtn();
    this.globe.requestDraw();
  }

  toggleSatellite() {
    this.globe.satellite = !this.globe.satellite;
    this.settings.satellite = this.globe.satellite;
    this.onSettingsChange(this.settings);
    this.syncBordersBtn();
    this.globe.requestDraw();
  }

  resetView() {
    this.globe.fitTo(this.session.pool.fit);
  }

  private syncBordersBtn() {
    $("borders-btn").classList.toggle("on", this.globe.borders);
    $("sat-btn").classList.toggle("on", this.globe.satellite);
    $("attribution").hidden = !this.globe.satellite;
  }

  private startRound() {
    const target = this.session.current!;
    this.phase = "guessing";
    this.pending = null;
    this.globe.overlay = {};
    this.globe.fitTo(this.session.pool.fit);

    $("prompt-label").textContent = target.kind === "area" ? "Tap anywhere in" : "Find";
    $("prompt-name").textContent = target.name;
    $("prompt-sub").textContent = target.subtitle ?? "";
    this.renderProgress();

    const bar = $("action-bar");
    bar.hidden = !this.settings.confirm;
    $("result-text").textContent = "Tap the map to place your pin";
    const btn = $<HTMLButtonElement>("action-btn");
    btn.textContent = "Lock in ↵";
    btn.disabled = true;
  }

  private tap(ll: LonLat) {
    if (this.phase !== "guessing") return;
    if (!this.settings.confirm) {
      this.submit(ll);
      return;
    }
    this.pending = ll;
    this.globe.overlay = { pending: ll };
    this.globe.requestDraw();
    $("result-text").textContent = "Tap again to move it";
    $<HTMLButtonElement>("action-btn").disabled = false;
  }

  private submit(ll: LonLat) {
    const r = this.session.guess(ll);
    this.phase = "revealed";
    this.pending = null;
    if (r.points < MISS_THRESHOLD) recordMiss(r.target.id, r.target.name, r.target.subtitle);

    const inside = r.target.kind === "area" && r.distanceKm === 0;
    this.globe.overlay = {
      guess: r.guess,
      answer: inside ? undefined : r.nearest,
      highlight: r.target.feature,
    };
    if (inside && r.target.feature) this.globe.requestDraw();
    else this.globe.frameReveal(r.guess, r.nearest, r.target.feature);

    $("action-bar").hidden = false;
    $("result-text").replaceChildren(
      el("span", { className: "pts", textContent: String(r.points) }),
      inside ? "Inside!" : `${formatKm(r.distanceKm)} away`,
    );
    ($("result-text").firstChild as HTMLElement).style.color = pointsColor(r.points);
    const btn = $<HTMLButtonElement>("action-btn");
    btn.disabled = false;
    btn.textContent = this.session.setDone ? "See set results ↵" : "Next ↵";
    btn.focus();
    this.renderProgress();
  }

  private advance() {
    if (this.session.setDone) this.showSummary();
    else this.startRound();
  }

  private showSummary() {
    this.phase = "summary";
    const score = this.session.setScore;
    const key = runKey(this.settings);
    const hadBest = getBest(key) !== null;
    const isBest = recordSet(key, score) && hadBest;
    $("action-bar").hidden = true;
    $("summary-title").textContent = `${this.session.pool.label}: set ${this.session.setNumber}`;
    $("summary-score").replaceChildren(
      String(score),
      el("small", { textContent: ` / ${MAX_SET_SCORE}` }),
      ...(isBest ? [" ", el("span", { className: "best", textContent: "New best!" })] : []),
    );
    $("summary-list").replaceChildren(...this.session.results.map((r) => this.summaryRow(r)));
    const avg = this.session.averageSet;
    const sets = this.session.setTotals.length;
    $("summary-stats").textContent = `${sets} set${sets === 1 ? "" : "s"} this run · average ${avg === null ? "–" : Math.round(avg)} / ${MAX_SET_SCORE}`;
    $("summary").hidden = false;
    $("summary-next").focus();
  }

  private summaryRow(r: RoundResult) {
    const inside = r.target.kind === "area" && r.distanceKm === 0;
    const p = el("span", { className: "p", textContent: String(r.points) });
    p.style.color = pointsColor(r.points);
    return el(
      "li",
      {},
      el(
        "span",
        {},
        r.target.name,
        r.target.subtitle ? el("span", { className: "meta", textContent: ` ${r.target.subtitle}` }) : "",
        el("div", { className: "meta", textContent: inside ? "Inside" : formatKm(r.distanceKm) }),
      ),
      p,
    );
  }

  nextSet() {
    $("summary").hidden = true;
    this.session.nextSet();
    this.startRound();
  }

  private renderProgress() {
    const dots = Array.from({ length: SET_SIZE }, (_, i) => {
      const r = this.session.results[i];
      const d = el("span", { className: "dot" });
      if (r) {
        d.classList.add("done");
        d.style.background = pointsColor(r.points);
        d.textContent = "";
      } else if (i === this.session.index && this.phase === "guessing") {
        d.classList.add("current");
      }
      return d;
    });
    $("set-progress").replaceChildren(...dots);
    const avg = this.session.averageSet;
    $("set-score").innerHTML = `Set ${this.session.setNumber} · <b>${this.session.setScore}</b>${avg === null ? "" : ` · avg ${Math.round(avg)}`}`;
  }

  destroy() {
    this.globe.onTap = () => {};
  }
}
