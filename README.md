# Rookery

A self-hosted chess site. Play people online for rating, play computer opponents, and review your games with a built-in engine.

No npm dependencies, no build step, no external services: one Node process and a SQLite file.

## Features

- **Accounts**: sign up, log in, change password, profile with bio.
- **Two ratings**: every player has one **all-time** rating and one **seasonal** rating, whatever the time control (Elo, start 1200; K = 40 for the first 30 games, then 20, 10 above 2400). A rated game counts for one of the two. Rating history chart for each on every profile.
- **Seasons**: a season follows the calendar quarter (starting January, April, July and October, UTC). At the start of a season each player's seasonal rating begins halfway between their all-time rating and 1200. Past seasons keep their final standings. The owner can rename the current season, move its end date or end it now; a season started early runs at least 30 days, to the end of a later quarter. Everyone online is told when a new season begins.
- **Dynamic Elo**: a rated seek or challenge asks for all-time, seasonal or either. Two players who asked for different ratings are still paired: the game becomes a *Dynamic* game and counts for the rating where the two of them are closest (a tie goes to the season). "Either" takes the other player's choice. The game page and result say which rating the game counted for. Tournaments and bot games pick one of the two when they are set up.
- **Placement rating**: a new player's first rated game (at least ten of their own moves, against a person or a bot) is checked move by move by the engine on the server, in a background thread. Their accuracy becomes a starting rating between 400 and 2200, nudged a little by the result. It sets both their all-time and seasonal ratings where they have not played more than that one game, and they get a pop-up with the number. A staff rating edit counts as placed; so do five rated games that were all too short to judge.
- **Tournaments**: admins and the owner create arena tournaments with any clock (half a minute to an hour, 0–30 s increment), a length of 10 minutes to 6 hours, a start time, rated or casual, and an optional announcement to everyone. Players who join and keep the tournament page open are paired automatically as soon as they are free, closest score first. A win is 2 points and a draw 1; after two wins in a row a player is on a streak and wins or draws count double. Live standings with score sheets, a podium at the end, and start-now and cancel buttons for staff.
- **Profile customisation**: name colour, avatar colour, avatar frame, a chess-piece flair and a profile banner. More options unlock as you finish games (any finished game counts), with a level and a progress bar on the Customise page. The owner has everything unlocked plus an exclusive collection: holographic, molten gold and nebula name colours, holographic and obsidian avatars, holographic and royal frames, crown and star flairs, and holographic, aurora and starfield banners. Choices show everywhere a name appears: player bars, chat, leaderboards, seeks, tournaments and profiles.
- **Staff tags**: mods, admins and the owner get a Mod, Admin or Owner tag next to their name.
- **Quick pairing** by time control (1+0 up to 30+0), matching people within 500 points, plus an open seek list.
- **Challenge links** for friends: pick time control, colour, rated or casual.
- **Live games** with server-side clocks and increments, premoves, draw offers, resign, abort, rematch, in-game chat, PGN download, and spectating (the Watch page).
- **Eight computer opponents** from about 250 to about 2300. Each has a different personality, and you can use hints and takebacks. Bot games run in the browser, survive a page reload, and are saved to your history when you are logged in. They work without an account.
- **Stockfish** runs in the player's browser for analysis, game review and engine assist. It is Stockfish 19, the lite WebAssembly build, about 1.8 MB and cached after the first visit. If a browser cannot run it, the site falls back to its own engine.
- **Analysis board** with a live engine, an eval bar and the best line. You can import PGN or FEN.
- **Game review**: every move gets a class, from brilliant to blunder: brilliant (!!), great (!), best, excellent, good, inaccuracy (?!), mistake (?), miss (×) and blunder (??). Brilliant means a real sacrifice that is also the engine's choice. Great means the only good move, or finding the punishment for an error. Miss means letting the opponent off after their mistake. Each move gets a one-line explanation and the better move where there was one. There is also an accuracy score per player and an evaluation graph. Big swings are checked twice so a short search does not mislabel a move.
- **Leaderboards**: all-time, and this season's, with a picker for past seasons.
- **Rated bot games**: logged-in games against the bots count for the all-time or the seasonal rating (the player picks), against the bot's fixed rating. Hints, takebacks and games shorter than three moves each make the game casual. At most one rated bot game per minute counts. Bot game records are deleted after 12 hours, on the server and in the browser; the rating they earned stays.
- **Reports and moderation**: players can report each other from a profile or a game. Staff work through reports, look players up and read an action log on the Moderation page (`/mod`).
- **Bans**: banning signs the player out and blocks login. Every game they played is cancelled, including one in progress. Each opponent's rating change from those games is reversed, and the games no longer count towards their totals. Unbanning restores login only.
- **Roles**: `mod` handles reports and bans. `admin` can also set any player's ratings and appoint mods. `owner` can also appoint admins and turn on engine assist for chosen accounts: in their live games and bot games, the engine runs in their browser on their turn and shows its top move with an arrow. Nobody can act on an account of equal or higher rank.
- **Account controls**: mods can mute a player's chat. Admins can also sign a player out everywhere, reset their password (a temporary one is shown once), rename them, edit their bio and reset all their ratings. The owner can also delete an account; their games are cancelled and opponents refunded first. Every action is in the log.
- **Site messages**: the owner can put up to five banners at the top of every page (four styles, an optional link, an optional time limit). Players can hide each one. Admins and the owner can send notifications to everyone or to one player; they arrive live as a toast and stay in the bell menu with an unread count.
- **Closing games**: the owner sees every live game and can close one, or all of them at once, with a reason. A closed game ends with no result and no rating change. The owner can also pause new games (for an update or restart): seeks, challenges and rematches are refused and everyone sees a notice until games are opened again.
- **Board settings**: which rating is shown next to your name (all-time by default, or seasonal), six board themes, sounds, legal-move dots, coordinates, animation speed, auto-queen and resign confirmation. Arrows (right-drag) and square marks (right-click) are available on every board.

## Running it

Needs Node.js 22.13 or newer (it uses the built-in `node:sqlite`).

```bash
npm start
```

Open <http://127.0.0.1:3000>. The database is created at `data/rookery.db`.

Settings are environment variables:

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `3000` | Port to listen on |
| `HOST` | `127.0.0.1` | Interface to bind; use `0.0.0.0` to accept outside connections |
| `DB_PATH` | `data/rookery.db` | SQLite database file |
| `OWNER_USERNAME` | unset | Account that becomes the owner. Without it, the first account ever created is the owner |
| `TRUST_PROXY` | unset | Set to `1` behind a reverse proxy, so `X-Forwarded-For`/`-Proto` are trusted (rate limits, secure cookies) |

For production, put it behind a reverse proxy with HTTPS and set `TRUST_PROXY=1`. Live updates use Server-Sent Events, so turn off response buffering for `/api/` (nginx: `proxy_buffering off;`). Keep it to one process: live games and the lobby are held in memory, and active games are reloaded from the database on restart.

## Installing on YunoHost

This repository is also a YunoHost package (packaging v2, helpers 2.1, YunoHost 12 or later). Install it from the admin panel's "Install a custom app" field with this repository's URL, or from the command line:

```bash
sudo yunohost app install https://github.com/GZPlaz/prodigy_ynh
```

- Rookery needs a domain or subdomain of its own, such as `chess.example.com`. It cannot run under a path.
- The installer asks which Rookery account becomes the owner. If you leave it empty, the first account created on the site is the owner.
- Node.js 22 is installed with YunoHost's helper. The site runs as a systemd service (`rookery`) behind NGINX, which is set up with buffering off so live updates work.
- The database is kept in `/home/yunohost.app/rookery/` and survives upgrades. Backups take a consistent SQLite snapshot without stopping the site.

The package files are `manifest.toml`, `tests.toml`, `scripts/`, `conf/` and `doc/`.

## Tests

```bash
npm test
```

- `test/chess.test.js`: perft counts on six standard positions (move generation including castling, en passant and promotion), SAN, draws, PGN.
- `test/engine.test.js`: the engine finds mates and wins material, and reaches a useful depth.
- `test/api.test.js`: sign-up and login, CSRF header, pairing, a full rated game with Elo changes, rematch, draw by agreement, challenge links, abort, resign, chat, bot-game validation, path traversal.
- `test/clock.test.js`: increments, flag fall, first-move abort, timeout against insufficient material.
- `test/moderation.test.js`: reports, permissions for each role, bans with rating refunds and cancelled games, rating edits, engine assist, the audit log and owner selection.
- `test/seasons.test.js`: quarterly seasons and the owner's season controls, merging old speed ratings, the soft reset, Dynamic Elo pairing between players who asked for different ratings, and the all-time and seasonal leaderboards.

## How it is put together

| Path | What |
|---|---|
| `shared/chess.js` | Rules: 0x88 move generator, make/unmake, Zobrist hashing, SAN, FEN, PGN. Used by both the server and the browser. |
| `public/vendor/stockfish/` | Stockfish 19 (GPLv3), used for analysis, review and engine assist. See the README there for licence and source links. |
| `public/js/stockfish.js` | Talks UCI to Stockfish in a Web Worker and falls back to the built-in engine. |
| `shared/engine.js` | The built-in engine, used by the bots: alpha-beta search with iterative deepening, transposition table, quiescence, null-move pruning and late move reductions. Weaker bots add evaluation noise and occasional random moves. |
| `shared/bots.js` | The bot roster. |
| `server/` | HTTP server and routing (`app.js`), live games and clocks (`games.js`), pairing and challenges (`lobby.js`), Elo (`ratings.js`), sessions, passwords and roles (`auth.js`), reports, bans and staff tools (`moderation.js`), banners, notifications and maintenance (`site.js`), placement ratings (`placement.js`, with the engine in `placement-worker.js`), seasons and Dynamic Elo pool choice (`seasons.js`), arena tournaments (`tournaments.js`), name styles and staff tags (`looks.js`, catalog in `shared/cosmetics.js`), schema and migrations (`db.js`). |
| `public/` | The single-page app: plain ES modules, a hand-drawn SVG piece set, synthesised sounds. The engine runs in a Web Worker. |

Security notes: passwords are hashed with scrypt, and session tokens are stored hashed. Cookies are `HttpOnly` and `SameSite=Lax`. Every state-changing request must carry an `X-Rookery` header, which works as CSRF protection. The server sends a strict Content-Security-Policy. All moves in live games are validated on the server.

## License

MIT, see [LICENSE](LICENSE). The bundled Stockfish files in `public/vendor/stockfish/` are GPLv3; see the README in that folder.
