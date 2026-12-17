// Builds the base globe texture from the same Sentinel-2 cloudless mosaic the
// app streams when zoomed in, so zooming never changes the colours.
// Writes equirectangular textures to public/imagery/. Run with: npm run imagery
//
// Imagery: Sentinel-2 cloudless 2024 by EOX IT Services GmbH (contains modified
// Copernicus Sentinel data), CC BY-NC-SA 4.0 — https://s2maps.eu
import { mkdir } from "node:fs/promises";
import sharp from "sharp";

// Must match DETAIL_SOURCE in src/render/tiles.ts.
const url = (z, row, col) =>
  `https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2024/default/WGS84/${z}/${row}/${col}.jpg`;
const LEVEL = 4; // WGS84 grid: 2^(z+1) × 2^z tiles of 256 px → 8192 × 4096 at z4
const TILE = 256;
const CONCURRENCY = 4;
const OUT = new URL("../public/imagery/", import.meta.url);

async function fetchTile(z, row, col) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url(z, row, col));
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    } catch (e) {
      if (attempt >= 4) throw new Error(`tile ${z}/${row}/${col}: ${e.message}`);
      await new Promise((r) => setTimeout(r, 500 * attempt));
    }
  }
}

async function main() {
  await mkdir(OUT, { recursive: true });
  const cols = 2 ** (LEVEL + 1);
  const rows = 2 ** LEVEL;
  const jobs = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) jobs.push([r, c]);
  const composites = [];
  let done = 0;
  async function worker() {
    while (jobs.length) {
      const [r, c] = jobs.shift();
      const input = await fetchTile(LEVEL, r, c);
      composites.push({ input, left: c * TILE, top: r * TILE });
      if (++done % 64 === 0) console.log(`${done}/${rows * cols} tiles`);
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));

  const full = await sharp({ create: { width: cols * TILE, height: rows * TILE, channels: 3, background: "#000" } })
    .composite(composites)
    .png()
    .toBuffer();
  await sharp(full).jpeg({ quality: 82, mozjpeg: true }).toFile(new URL("earth-8k.jpg", OUT).pathname);
  await sharp(full).resize(4096, 2048).jpeg({ quality: 85, mozjpeg: true }).toFile(new URL("earth-4k.jpg", OUT).pathname);
  console.log("done");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
