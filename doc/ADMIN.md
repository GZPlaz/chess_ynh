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

### Data

Everything is stored in one SQLite database at `__DATA_DIR__/rookery.db`. Backups take a consistent copy of it while the site keeps running.
