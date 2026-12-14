Rookery runs at the root of its domain. Use a domain or subdomain of its own, such as `chess.example.com`.

### The owner account

Rookery accounts are separate from YunoHost accounts.

- If you gave an owner name during installation, sign up on the site with exactly that name. That account becomes the owner.
- If you left it empty, the first account ever created on the site becomes the owner.

To change the owner later, run:

```bash
sudo yunohost app setting __APP__ owner -v NEWNAME
sudo yunohost app upgrade __APP__ --force
```

The owner can appoint admins and moderators on the site's Moderation page.

### Before an upgrade

Upgrading restarts the service, which ends live games in memory. To do it cleanly, open Moderation → Site as the owner, choose **Close all games…** with "Also pause new games" ticked, and run the upgrade. Afterwards choose **Open games again**. The pause is stored in the database, so it survives the restart.

The upgrade that brought seasons merges the old per-speed ratings (bullet, blitz, rapid, computer) into one all-time rating per player: the best rating they had earned, with all their rated games counted. The first season starts at once. Take a backup first if you want to keep the old numbers.

### Seasons

Seasons run by calendar quarter on their own. As the owner, Moderation → Site → **Season** lets you rename the current season, move its end, or end it now.

### Data

Everything is stored in one SQLite database at `__DATA_DIR__/rookery.db`. Backups take a consistent copy of it while the site keeps running.
