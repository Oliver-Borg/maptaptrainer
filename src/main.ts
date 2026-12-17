import "./styles.css";
import { loadData } from "./data/load";
import { buildPool } from "./game/pools";
import { Session } from "./game/session";
import type { Settings } from "./game/types";
import { Globe } from "./render/globe";
import { loadSettings, saveSettings } from "./storage";
import { $ } from "./ui/dom";
import { PlayController } from "./ui/play";
import { SetupScreen } from "./ui/setup";

async function main() {
  const data = await loadData();
  $("loading").hidden = true;

  const globe = new Globe($<HTMLCanvasElement>("globe"), data, $<HTMLCanvasElement>("sat"));
  globe.satellite = loadSettings().satellite;
  if (import.meta.env.DEV) (window as unknown as { __globe: Globe }).__globe = globe;
  $("attribution").hidden = !globe.satellite;
  let settings = loadSettings();
  let play: PlayController | null = null;

  const setup = new SetupScreen(
    data,
    settings,
    (s: Settings) => {
      settings = s;
      saveSettings(settings);
      setup.hide();
      play?.destroy();
      const pool = buildPool(data, settings);
      play = new PlayController(globe, new Session(pool, settings.difficulty), settings, (s) => {
        settings = s;
        saveSettings(settings);
      });
    },
    () => setup.hide(),
  );

  // Gentle idle spin behind the setup screen until the first run starts.
  const spin = () => {
    if (play) return;
    globe.rotateBy(0.08);
    requestAnimationFrame(spin);
  };
  requestAnimationFrame(spin);

  $("menu-btn").addEventListener("click", () => setup.show(play !== null));
  $("borders-btn").addEventListener("click", () => play?.toggleBorders());
  $("sat-btn").addEventListener("click", () => play?.toggleSatellite());
  $("recenter-btn").addEventListener("click", () => play?.resetView());
  $("zoom-in").addEventListener("click", () => globe.zoomBy(1.5));
  $("zoom-out").addEventListener("click", () => globe.zoomBy(1 / 1.5));
  $("action-btn").addEventListener("click", () => play?.action());
  $("summary-next").addEventListener("click", () => play?.nextSet());
  $("summary-menu").addEventListener("click", () => {
    $("summary").hidden = true;
    setup.show(false);
  });

  window.addEventListener("keydown", (e) => {
    const typing = e.target instanceof HTMLInputElement && e.target.type === "search";
    if (setup.visible) {
      if (e.key === "Enter" && !typing && !(e.target instanceof HTMLButtonElement)) setup.start();
      if (e.key === "Escape" && setup.canResume) setup.hide();
      return;
    }
    if (!play) return;
    // A focused button already reacts to Enter/Space with a click.
    if ((e.key === "Enter" || e.key === " ") && e.target instanceof HTMLButtonElement) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      play.action();
    } else if (e.key === "b" || e.key === "B") play.toggleBorders();
    else if (e.key === "m" || e.key === "M") play.toggleSatellite();
    else if (e.key === "r" || e.key === "R") play.resetView();
    else if (e.key === "Escape") setup.show(true);
  });

  setup.show(false);
}

main().catch((err) => {
  console.error(err);
  $("loading").querySelector(".card")!.textContent = `Failed to load: ${err.message}`;
});
