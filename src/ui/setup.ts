import type { GameData } from "../data/load";
import { playableCountries } from "../game/pools";
import { TIER_LABELS, type Difficulty, type Mode, type Settings, type Tier } from "../game/types";
import { clearMisses, getBest, runKey, topMisses } from "../storage";
import { $, el } from "./dom";

const DEFAULT_WEIGHTS: [number, number, number, number, number] = [2, 3, 3, 2, 1];

const DIFF_HINTS: Record<Difficulty["type"], string> = {
  ramp: "Each set gets harder: one prompt from each level, very easy to expert.",
  fixed: "Every prompt from one level. Levels are relative to the pool: “very easy” in Japan means its biggest cities.",
  mix: "Each prompt's level is drawn at random using these weights.",
};

/**
 * The settings screen. Reads and writes a Settings object and calls onStart
 * with the chosen settings.
 */
export class SetupScreen {
  private settings: Settings;
  private mixWeights: [number, number, number, number, number];
  private fixedTier: Tier;
  private countries: { id: string; name: string; count: number }[];

  constructor(
    data: GameData,
    initial: Settings,
    private onStart: (s: Settings) => void,
    private onResume: () => void,
  ) {
    this.settings = structuredClone(initial);
    this.mixWeights = initial.difficulty.type === "mix" ? [...initial.difficulty.weights] : [...DEFAULT_WEIGHTS];
    this.fixedTier = initial.difficulty.type === "fixed" ? initial.difficulty.tier : 2;
    this.countries = playableCountries(data);
    this.build();
    this.sync();
  }

  get visible() {
    return !$("setup").hidden;
  }

  canResume = false;

  show(canResume: boolean) {
    this.canResume = canResume;
    $("resume-btn").hidden = !canResume;
    this.renderMisses();
    this.sync();
    $("setup").hidden = false;
    $("start-btn").focus();
  }

  hide() {
    $("setup").hidden = true;
  }

  start() {
    this.onStart(structuredClone(this.settings));
  }

  private build() {
    // Mode
    for (const input of document.querySelectorAll<HTMLInputElement>("input[name=mode]")) {
      input.addEventListener("change", () => {
        this.settings.mode = input.value as Mode;
        this.sync();
      });
    }

    // Country picker
    const select = $<HTMLSelectElement>("country-select");
    const search = $<HTMLInputElement>("country-search");
    const fill = () => {
      const q = search.value.trim().toLowerCase();
      select.replaceChildren(
        ...this.countries
          .filter((c) => !q || c.name.toLowerCase().includes(q))
          .map((c) => el("option", { value: c.id, textContent: `${c.name} (${c.count} cities)`, selected: c.id === this.settings.country })),
      );
    };
    search.addEventListener("input", fill);
    search.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && select.options.length > 0) {
        e.stopPropagation();
        this.settings.country = select.options[0].value;
        fill();
        this.sync();
      }
    });
    select.addEventListener("change", () => {
      this.settings.country = select.value;
      this.sync();
    });
    fill();
    if (!this.countries.some((c) => c.id === this.settings.country)) this.settings.country = "JPN";

    // Difficulty type
    for (const input of document.querySelectorAll<HTMLInputElement>("input[name=diff-type]")) {
      input.addEventListener("change", () => {
        this.setDifficultyType(input.value as Difficulty["type"]);
      });
    }

    // Fixed tier buttons
    $("fixed-tier").replaceChildren(
      ...([1, 2, 3, 4, 5] as Tier[]).map((t) => {
        const input = el("input", { type: "radio", name: "tier", value: String(t) });
        input.addEventListener("change", () => {
          this.fixedTier = t;
          this.setDifficultyType("fixed");
        });
        return el("label", {}, input, ` ${TIER_LABELS[t]}`);
      }),
    );

    // Mix sliders
    const mix = $("mix-weights");
    ([1, 2, 3, 4, 5] as Tier[]).forEach((t, i) => {
      const out = el("output", { textContent: String(this.mixWeights[i]) });
      const range = el("input", { type: "range", min: "0", max: "5", step: "1", value: String(this.mixWeights[i]) });
      range.addEventListener("input", () => {
        this.mixWeights[i] = Number(range.value);
        out.textContent = range.value;
        this.setDifficultyType("mix");
      });
      mix.append(el("span", { textContent: TIER_LABELS[t] }), range, out);
    });

    // Options
    const borders = $<HTMLInputElement>("opt-borders");
    borders.addEventListener("change", () => (this.settings.borders = borders.checked));
    const satellite = $<HTMLInputElement>("opt-satellite");
    satellite.addEventListener("change", () => (this.settings.satellite = satellite.checked));
    const confirm = $<HTMLInputElement>("opt-confirm");
    confirm.addEventListener("change", () => (this.settings.confirm = confirm.checked));

    $("start-btn").addEventListener("click", () => this.start());
    $("resume-btn").addEventListener("click", () => this.onResume());
    $("clear-misses").addEventListener("click", () => {
      clearMisses();
      this.renderMisses();
    });
  }

  private setDifficultyType(type: Difficulty["type"]) {
    this.settings.difficulty =
      type === "fixed"
        ? { type, tier: this.fixedTier }
        : type === "mix"
          ? { type, weights: [...this.mixWeights] }
          : { type: "ramp" };
    this.sync();
  }

  /** Reflect this.settings in the form. */
  private sync() {
    const s = this.settings;
    for (const input of document.querySelectorAll<HTMLInputElement>("input[name=mode]")) input.checked = input.value === s.mode;
    for (const input of document.querySelectorAll<HTMLInputElement>("input[name=diff-type]")) input.checked = input.value === s.difficulty.type;
    for (const input of document.querySelectorAll<HTMLInputElement>("input[name=tier]")) input.checked = Number(input.value) === this.fixedTier;
    $("country-picker").hidden = s.mode !== "country-cities";
    $("fixed-tier").hidden = s.difficulty.type !== "fixed";
    $("mix-weights").hidden = s.difficulty.type !== "mix";
    $("diff-hint").textContent = DIFF_HINTS[s.difficulty.type];
    $<HTMLInputElement>("opt-borders").checked = s.borders;
    $<HTMLInputElement>("opt-confirm").checked = s.confirm;
    $<HTMLInputElement>("opt-satellite").checked = s.satellite;

    const best = getBest(runKey(s));
    $("best-line").textContent = best === null ? "" : `Best set with these settings: ${best} / 500`;
  }

  private renderMisses() {
    const misses = topMisses(20);
    $("misses").hidden = misses.length === 0;
    $("misses-list").replaceChildren(
      ...misses.map((m) => el("li", { textContent: `${m.name}${m.subtitle ? `, ${m.subtitle}` : ""} ×${m.count}` })),
    );
  }
}
