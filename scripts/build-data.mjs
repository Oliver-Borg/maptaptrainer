// Downloads public-domain Natural Earth data and writes trimmed files to public/data/.
// Run with: npm run data
import { mkdir, writeFile, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { topology } from "topojson-server";

const BASE = "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/";
const CACHE = new URL("../.cache/", import.meta.url);
const OUT = new URL("../public/data/", import.meta.url);

async function fetchGeo(name) {
  const cached = new URL(name, CACHE);
  if (existsSync(cached)) return JSON.parse(await readFile(cached, "utf8"));
  console.log("downloading", name);
  const res = await fetch(BASE + name);
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
  const text = await res.text();
  await mkdir(CACHE, { recursive: true });
  await writeFile(cached, text);
  return JSON.parse(text);
}

// Round coordinates to reduce file size (≈1 km precision is plenty).
function roundCoords(geom, digits = 2) {
  const f = 10 ** digits;
  const r = (c) => (typeof c[0] === "number" ? [Math.round(c[0] * f) / f, Math.round(c[1] * f) / f] : c.map(r));
  return { ...geom, coordinates: r(geom.coordinates) };
}

const clean = (s) => (s ?? "").toString().trim();
// Number with a fallback that keeps legitimate zeros (scalerank 0 is the most prominent).
const num = (v, fallback) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? fallback : Number(v));

// NAME is short but abbreviated ("S. Sudan"); NAME_EN is spelled out. Use NAME unless it abbreviates.
const NAME_OVERRIDES = { COG: "Republic of the Congo", MAF: "Saint Martin", BLM: "Saint Barthélemy" };
function countryName(p) {
  const id = clean(p.ADM0_A3);
  if (NAME_OVERRIDES[id]) return NAME_OVERRIDES[id];
  const short = clean(p.NAME);
  return short.includes(".") ? clean(p.NAME_EN) || short : short;
}

// Populated places use a few codes that differ from the admin-0 file.
const CITY_COUNTRY_ALIASES = { SSD: "SDS" };

async function main() {
  await mkdir(OUT, { recursive: true });

  // Countries
  const countries = await fetchGeo("ne_50m_admin_0_countries.geojson");
  const countryFeatures = countries.features
    .map((f) => {
      const p = f.properties;
      // ADM0_A3 is the key populated places use (e.g. France is FRA, not "-99").
      const id = clean(p.ADM0_A3);
      return {
        type: "Feature",
        id,
        properties: {
          name: countryName(p),
          labelrank: num(p.LABELRANK, 10),
          pop: num(p.POP_EST, 0),
        },
        geometry: roundCoords(f.geometry),
      };
    })
    .filter((f) => f.id && f.properties.name && f.id !== "ATA"); // skip Antarctica as a prompt-able country? keep geometry below
  // Keep Antarctica in the geometry for drawing, but mark it as not promptable.
  const ata = countries.features.find((f) => clean(f.properties.ADM0_A3) === "ATA");
  if (ata) {
    countryFeatures.push({
      type: "Feature",
      id: "ATA",
      properties: { name: "Antarctica", labelrank: 99, pop: 0, noPrompt: true },
      geometry: roundCoords(ata.geometry),
    });
  }
  const countriesTopo = topology({ countries: { type: "FeatureCollection", features: countryFeatures } }, 1e5);
  await writeFile(new URL("countries.topo.json", OUT), JSON.stringify(countriesTopo));
  console.log("countries:", countryFeatures.length);

  // US states
  const admin1 = await fetchGeo("ne_50m_admin_1_states_provinces.geojson");
  const stateFeatures = admin1.features
    .filter((f) => clean(f.properties.adm0_a3) === "USA")
    .map((f) => ({
      type: "Feature",
      id: clean(f.properties.postal),
      properties: { name: clean(f.properties.name) },
      geometry: roundCoords(f.geometry),
    }));
  const statesTopo = topology({ states: { type: "FeatureCollection", features: stateFeatures } }, 1e5);
  await writeFile(new URL("us-states.topo.json", OUT), JSON.stringify(statesTopo));
  console.log("us states:", stateFeatures.length);

  // Cities
  const places = await fetchGeo("ne_10m_populated_places_simple.geojson");
  const seen = new Set();
  const cities = [];
  for (const f of places.features) {
    const p = f.properties;
    const name = clean(p.name);
    const rawAdm0 = clean(p.adm0_a3);
    const adm0 = CITY_COUNTRY_ALIASES[rawAdm0] ?? rawAdm0;
    if (!name || !adm0) continue;
    const key = `${name}|${adm0}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const [lon, lat] = f.geometry.coordinates;
    const isCapital = /Admin-0 capital/.test(clean(p.featurecla)) ? 1 : 0;
    cities.push([
      name,
      Math.round(lat * 1e3) / 1e3,
      Math.round(lon * 1e3) / 1e3,
      adm0,
      num(p.scalerank, 10),
      num(p.pop_max, 0),
      isCapital,
      clean(p.adm1name),
    ]);
  }
  await writeFile(new URL("cities.json", OUT), JSON.stringify(cities));
  console.log("cities:", cities.length);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
