import type { Settings } from "./game/types";

const SETTINGS_KEY = "globe-trainer:settings";
const BESTS_KEY = "globe-trainer:bests";
const MISSES_KEY = "globe-trainer:misses";

export const DEFAULT_SETTINGS: Settings = {
  mode: "world-cities",
  country: "JPN",
  difficulty: { type: "ramp" },
  borders: false,
  satellite: true,
  confirm: true,
};

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function write(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage full or disabled: the trainer still works without persistence.
  }
}

export function loadSettings(): Settings {
  return { ...DEFAULT_SETTINGS, ...read<Partial<Settings>>(SETTINGS_KEY, {}) };
}

export function saveSettings(s: Settings) {
  write(SETTINGS_KEY, s);
}

/** Key for best scores: mode, country, difficulty. */
export function runKey(s: Settings): string {
  const d = s.difficulty.type === "fixed" ? `t${s.difficulty.tier}` : s.difficulty.type;
  return [s.mode, s.mode === "country-cities" ? s.country : "", d].join("/");
}

export function getBest(key: string): number | null {
  return read<Record<string, number>>(BESTS_KEY, {})[key] ?? null;
}

/** Records a set score; returns true when it is a new best. */
export function recordSet(key: string, score: number): boolean {
  const bests = read<Record<string, number>>(BESTS_KEY, {});
  const isBest = bests[key] === undefined || score > bests[key];
  if (isBest) {
    bests[key] = score;
    write(BESTS_KEY, bests);
  }
  return isBest;
}

export interface Miss {
  name: string;
  subtitle?: string;
  count: number;
}

/** Remembers prompts answered badly, to show the most-missed list. */
export function recordMiss(id: string, name: string, subtitle?: string) {
  const misses = read<Record<string, Miss>>(MISSES_KEY, {});
  const m = misses[id] ?? { name, subtitle, count: 0 };
  m.count++;
  misses[id] = m;
  write(MISSES_KEY, misses);
}

export function topMisses(n: number): Miss[] {
  return Object.values(read<Record<string, Miss>>(MISSES_KEY, {}))
    .sort((a, b) => b.count - a.count)
    .slice(0, n);
}

export function clearMisses() {
  write(MISSES_KEY, {});
}
