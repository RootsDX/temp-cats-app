# Recovery: copies, rewinding to a moment in time, and the drill

## Two layers
1. **Scheduled copies** (all setups): set `BACKUP_DIR`; CATS writes a full copy on a schedule (`BACKUP_EVERY_HOURS`). Restore into an empty database with `npm run restore -w server -- <file>`.
2. **Point-in-time recovery** (PostgreSQL servers only): continuous archiving of the write-ahead log so the database can be rewound to any moment after a base backup, for example just before a bad bulk change. The embedded database does not support this; use scheduled copies.

## Turn on archiving (PostgreSQL)
In `postgresql.conf` (restart needed for the first two):
```
wal_level = replica
archive_mode = on
archive_command = 'your-tool wal-push %p'     # pgBackRest, WAL-G or a copy to protected storage
archive_timeout = 300                          # a segment at least every 5 minutes
```
Take a base backup with the same tool and keep it with the archive. Managed services (RDS, Azure, Cloud SQL) offer this as a setting; turn on their "point-in-time restore" and set the retention (at least 7 days).

Administration -> Platform shows a "Recovery readiness" card that reads these settings and the archiver's last result. Set `PITR_REQUIRED=true` to make the platform health check show a warning when it is not ready.

## Rewind to a moment (outline, pgBackRest shown)
1. Stop CATS. Decide the target time, in UTC, just before the problem.
2. Restore the base backup to a new server or directory: `pgbackrest restore --type=time --target="2026-12-08 09:30:00+00" --target-action=promote`.
3. Start PostgreSQL, wait until it promotes, point `DATABASE_URL` at it, start CATS.
4. Check the audit log: the last events should be just before the target time. Anything entered after it is gone and must be re-entered.
Always rehearse this on a copy first.

## Restore drill (do it quarterly)
`npm run drill -w server -- <backup file>` (or no argument for the newest file in `BACKUP_DIR`) restores the copy into a throwaway in-memory database, checks row counts, that every asset has a unit, every active person a role, a Global Admin exists, files have content, audit history is present and new asset numbers continue correctly. It prints PASS or FAIL per check, exits non-zero on failure, and saves `<backup>.drill.json` as evidence for your records.
