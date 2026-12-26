# Backup and restore

`setup.sh` turns backups on. Every night (19:00 UTC, see `INFRAPLOT_BACKUP_HOUR`) the whole
database, including attachments and maps, is written to one encrypted file and read back to check
it. A backup missed while the server was off runs when it starts again. The newest backup of each
of the last 7 days, 4 weeks and 12 months is kept. Backups you start yourself are never deleted.

## What to keep elsewhere

A backup on the same disk does not survive that disk. Keep these three things on another machine:

1. the backup files,
2. `deploy/secrets/backup.key`, which opens them,
3. `deploy/secrets/infraplot.key`, which opens [encrypted database fields](encryption.md).

Store the keys apart from the backup files. Retain the master key used when each backup was
created. `verify-backup` checks the backup file. Restore also checks the database key in a
staging database before replacing the destination.

### Copy backups automatically

Mount a network share on the server and create `deploy/docker-compose.override.yml`:

```yaml
services:
  app:
    environment:
      INFRAPLOT_BACKUP_COPY_DIR: /backup-copy
    volumes: ["/mnt/backup-share:/backup-copy"]
```

The share must be writable for user id 10001. Run `docker compose up -d`; **Hệ thống > Sao lưu**
then shows that the second copy is on.

### Copy by hand

```sh
cd deploy
docker compose exec app infraplot backup            # prints the file name
docker compose cp app:/backups/. /path/to/safe/place
```

## Restore

On the same server, or on a new one after steps 1 and 2 of "New server":

```sh
./restore.sh /path/to/infraplot-20261225-190000-nightly.ipbak
```

The script stops the application, saves the current data, checks the file, restores it and starts
again. A damaged file or a wrong key changes nothing. The previous database is kept under another
name, which is printed. Everybody has to sign in again.

### New server

1. Get the same or a newer version of InfraPlot and go to `deploy/`.
2. Put both key files in `deploy/secrets/`, then run `./setup.sh your.host.name`.
3. Run `./restore.sh` with the backup.

## Check a backup

```sh
docker compose exec app infraplot verify-backup /backups/<file>
```

Try a full restore on a spare machine from time to time. `deploy/smoke-test.sh` does this with
made-up data, and runs for every change to the code.
