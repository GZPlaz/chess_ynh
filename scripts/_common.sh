#!/bin/bash

# Rookery needs node:sqlite, which is available from Node 22.13 onwards.
nodejs_version="22"

# Copy the application out of this package into the install directory.
# The package repository is also the app's source, so there is no tarball.
_rookery_copy_app() {
    mkdir -p "$install_dir"
    rm -rf "$install_dir/server" "$install_dir/shared" "$install_dir/public"
    cp -r "$YNH_APP_BASEDIR/server" "$YNH_APP_BASEDIR/shared" "$YNH_APP_BASEDIR/public" \
        "$YNH_APP_BASEDIR/package.json" "$YNH_APP_BASEDIR/LICENSE" "$install_dir/"
    chown -R "$app:www-data" "$install_dir"
    chmod -R o-rwx "$install_dir"
}

# The site keeps everything in one SQLite database in WAL mode. Take a
# consistent snapshot of it while the app keeps running.
_rookery_snapshot_db() {
    if [ -f "$data_dir/rookery.db" ]; then
        sqlite3 "$data_dir/rookery.db" ".backup '$data_dir/rookery-snapshot.db'"
        chown "$app:$app" "$data_dir/rookery-snapshot.db"
    fi
}
