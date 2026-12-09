# Stockfish (vendored)

These files are Stockfish.js 19.0.1, the "lite, single-threaded" WebAssembly build:

- `stockfish-19-lite-single.js`
- `stockfish-19-lite-single.wasm`

They are unmodified copies from the `stockfish` npm package, version 19.0.1.

Stockfish is free software under the GNU General Public License, version 3. The full licence text is in `Copying.txt` in this folder. The rest of Rookery is MIT-licensed; these files keep their own GPLv3 licence.

## Source code

- Stockfish.js (this build, including the build scripts): https://github.com/nmrugg/stockfish.js/tree/v19.0.1
- Stockfish: https://github.com/official-stockfish/Stockfish
- The neural network (by Chris Bao, sscg13): https://tests.stockfishchess.org/nns?network_name=nn-61e7af4bb97d

## Upgrading

```bash
npm pack stockfish@<version>
```

Unpack the tarball and copy `bin/stockfish-<major>-lite-single.js`, `bin/stockfish-<major>-lite-single.wasm` and `Copying.txt` here. Then update `ENGINE_URL` in `public/js/stockfish.js`.
