# Globe Trainer

Endless geography practice in sets of five: read the prompt, tap the globe, and score up to 100 points by how close you were.

## Modes
- **World cities**: about 7,300 cities worldwide.
- **Countries**: tap anywhere inside the named country (100 points), otherwise the score is by distance to its border.
- **Cities in a country**: pick any country with 8 or more cities. The view frames that country.
- **US states**: tap inside the named state.

## Difficulty
Levels are relative to the pool, so "very easy" in Japan means Japan's best-known cities.
- **Ramp**: each set goes very easy → expert.
- **Fixed**: every prompt is at one level.
- **Custom mix**: weighted random levels.

## Options
- **Satellite imagery** (default): Sentinel-2 cloudless drawn on the globe with WebGL2. A bundled 8k texture covers the whole globe; zoom in and tiles from the same mosaic (down to 10 m/px) stream in, enough to see city streets. Streaming needs an internet connection; offline you get the bundled texture only. Toggle with the button or the **M** key. It falls back to the simple map if WebGL2 isn't available.
- **Borders**: draws country and US state lines. Toggle with the button or the **B** key, even mid-run.
- **Confirm each guess**: tap places a pin, then Enter or "Lock in" confirms it. Turn it off for one-tap guesses.

Keys: **Enter / Space** next, **B** borders, **M** satellite, **R** reset view, **Esc** settings.

## Development
```sh
npm install
npm run dev      # http://localhost:5173
npm test
npm run build    # static site in dist/
npm run data     # rebuild public/data from Natural Earth (already committed)
npm run imagery  # rebuild public/imagery from EOX Sentinel-2 cloudless (already committed)
```

Map and place data: [Natural Earth](https://www.naturalearthdata.com/) (public domain).
Imagery: Sentinel-2 cloudless 2024 by [EOX IT Services GmbH](https://s2maps.eu) (contains modified Copernicus Sentinel data), [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/). Non-commercial use only; see EOX for commercial licensing.
