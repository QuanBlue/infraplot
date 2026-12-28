//! Full encrypted backups and restore, built on `pg_dump` and `pg_restore`.
//!
//! File layout: magic line, 7 random bytes, then 1 MiB chunks sealed with AES-256-GCM in
//! STREAM mode, so a cut, reordered or changed file is always detected. The content is one
//! line of JSON ([`Manifest`]) followed by a PostgreSQL custom-format dump.

use std::{
    collections::{BTreeMap, HashSet},
    path::{Path, PathBuf},
    process::Stdio,
    sync::Arc,
    time::Duration,
};

use aes_gcm::{
    Aes256Gcm, KeyInit,
    aead::stream::{DecryptorBE32, EncryptorBE32},
};
use axum::{Json, Router, extract::State, http::StatusCode, routing::get};
use chrono::{DateTime, Datelike, NaiveDateTime, TimeDelta, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::{AssertSqlSafe, Connection, PgConnection, PgPool, postgres::PgConnectOptions};
use tokio::{
    fs::File,
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader},
    process::Command,
    sync::Mutex,
};
use ts_rs::TS;

use crate::{
    AppState, MIGRATOR, audit,
    auth::User,
    error::{ApiError, ApiResult},
    security::random_bytes,
};

type Error = Box<dyn std::error::Error + Send + Sync>;
type Result<T> = std::result::Result<T, Error>;

const MAGIC: &[u8] = b"INFRAPLOT-BACKUP-1\n";
const CHUNK: usize = 1024 * 1024;
const TAG: usize = 16;
/// Warn when the newest backup is older than this.
const STALE_HOURS: i64 = 26;

#[derive(Clone)]
pub struct Config {
    pub database_url: String,
    pub dir: PathBuf,
    /// A second place, such as a mounted network share.
    pub copy_dir: Option<PathBuf>,
    pub key: [u8; 32],
    /// Hour of the nightly backup, in UTC.
    pub hour: u32,
    /// One backup at a time.
    pub running: Arc<Mutex<()>>,
}

impl Config {
    pub fn parse_key(text: &str) -> Result<[u8; 32]> {
        let bytes = hex::decode(text.trim()).map_err(|_| "the backup key is not hexadecimal")?;
        bytes.try_into().map_err(|_| "the backup key must be 64 hexadecimal characters".into())
    }
}

#[derive(Serialize, Deserialize, Debug)]
pub struct Manifest {
    app_version: String,
    created_at: DateTime<Utc>,
    /// Newest database migration included in the dump.
    schema: i64,
    /// Rows per table, compared after restoring.
    rows: BTreeMap<String, i64>,
}

// ---------------------------------------------------------------- encryption

/// Splits a stream into chunks and seals each one.
struct Sealer<W> {
    out: W,
    cipher: Option<EncryptorBE32<Aes256Gcm>>,
    buffer: Vec<u8>,
}

impl<W: AsyncWrite + Unpin> Sealer<W> {
    async fn new(mut out: W, key: &[u8; 32]) -> Result<Self> {
        let nonce = random_bytes::<7>();
        out.write_all(MAGIC).await?;
        out.write_all(&nonce).await?;
        let cipher = EncryptorBE32::from_aead(Aes256Gcm::new(key.into()), (&nonce).into());
        Ok(Self { out, cipher: Some(cipher), buffer: Vec::with_capacity(2 * CHUNK) })
    }

    async fn write(&mut self, data: &[u8]) -> Result<()> {
        self.buffer.extend_from_slice(data);
        // The last chunk is sealed differently, so always keep something for `finish`.
        while self.buffer.len() > CHUNK {
            let rest = self.buffer.split_off(CHUNK);
            let cipher = self.cipher.as_mut().ok_or("backup already finished")?;
            let sealed = cipher.encrypt_next(&self.buffer[..]).map_err(|_| "encryption failed")?;
            self.out.write_all(&sealed).await?;
            self.buffer = rest;
        }
        Ok(())
    }

    async fn finish(mut self) -> Result<W> {
        let cipher = self.cipher.take().ok_or("backup already finished")?;
        let sealed = cipher.encrypt_last(&self.buffer[..]).map_err(|_| "encryption failed")?;
        self.out.write_all(&sealed).await?;
        self.out.flush().await?;
        Ok(self.out)
    }
}

/// Reads a backup, passing the manifest line and then the dump to `out`.
async fn open<W: AsyncWrite + Unpin>(
    input: impl AsyncRead + Unpin,
    key: &[u8; 32],
    out: &mut W,
) -> Result<Manifest> {
    let mut input = BufReader::with_capacity(CHUNK, input);
    let mut header = [0; MAGIC.len() + 7];
    input.read_exact(&mut header).await.map_err(|_| "this is not an InfraPlot backup")?;
    let (magic, nonce) = header.split_at(MAGIC.len());
    if magic != MAGIC {
        return Err("this is not an InfraPlot backup".into());
    }
    let mut cipher = Some(DecryptorBE32::from_aead(
        Aes256Gcm::new(key.into()),
        aes_gcm::aead::generic_array::GenericArray::from_slice(nonce),
    ));
    let bad = || "wrong backup key, or the file is damaged";
    let mut manifest = None;
    let mut first_line = Vec::new();
    let mut chunk = read_chunk(&mut input).await?;
    loop {
        let next = read_chunk(&mut input).await?;
        let last = next.is_empty();
        let plain = if last {
            cipher.take().ok_or_else(bad)?.decrypt_last(&chunk[..]).map_err(|_| bad())?
        } else {
            cipher.as_mut().ok_or_else(bad)?.decrypt_next(&chunk[..]).map_err(|_| bad())?
        };
        let mut rest = &plain[..];
        if manifest.is_none() {
            match rest.iter().position(|byte| *byte == b'\n') {
                Some(end) => {
                    first_line.extend_from_slice(&rest[..end]);
                    manifest = Some(serde_json::from_slice::<Manifest>(&first_line)?);
                    rest = &rest[end + 1..];
                }
                None => {
                    first_line.extend_from_slice(rest);
                    rest = &[];
                }
            }
        }
        out.write_all(rest).await?;
        if last {
            break;
        }
        chunk = next;
    }
    out.flush().await?;
    manifest.ok_or_else(|| "the backup has no manifest".into())
}

async fn read_chunk(input: &mut (impl AsyncRead + Unpin)) -> Result<Vec<u8>> {
    let mut chunk = Vec::with_capacity(CHUNK + TAG);
    input.take((CHUNK + TAG) as u64).read_to_end(&mut chunk).await?;
    Ok(chunk)
}

// ---------------------------------------------------------------- backup

async fn count_rows(db: &mut PgConnection) -> Result<BTreeMap<String, i64>> {
    let tables: Vec<String> = sqlx::query_scalar(
        "SELECT tablename::text FROM pg_tables WHERE schemaname = 'public' ORDER BY 1",
    )
    .fetch_all(&mut *db)
    .await?;
    let mut rows = BTreeMap::new();
    for table in tables {
        // The name comes from the PostgreSQL catalogue and is quoted.
        let sql = AssertSqlSafe(format!("SELECT count(*) FROM \"{table}\""));
        rows.insert(table, sqlx::query_scalar(sql).fetch_one(&mut *db).await?);
    }
    Ok(rows)
}

/// Writes one backup and returns its path. `kind` becomes part of the file name; only
/// `nightly` files are ever removed automatically.
pub async fn create(config: &Config, kind: &str) -> Result<PathBuf> {
    let _running = config.running.lock().await;
    tokio::fs::create_dir_all(&config.dir).await?;
    let now = Utc::now();
    let name = format!("infraplot-{}-{kind}.ipbak", now.format("%Y%m%d-%H%M%S"));
    let path = config.dir.join(&name);
    let partial = config.dir.join(format!("{name}.partial"));
    let written = write(config, &partial, now).await;
    if let Err(error) = written {
        let _ = tokio::fs::remove_file(&partial).await;
        return Err(error);
    }
    // Read it back before trusting it.
    open(File::open(&partial).await?, &config.key, &mut tokio::io::sink()).await?;
    tokio::fs::rename(&partial, &path).await?;
    if let Some(copy_dir) = &config.copy_dir {
        let copy = async {
            tokio::fs::create_dir_all(copy_dir).await?;
            let partial = copy_dir.join(format!("{name}.partial"));
            tokio::fs::copy(&path, &partial).await?;
            tokio::fs::rename(&partial, copy_dir.join(&name)).await
        };
        copy.await.map_err(|error| format!("the second copy failed: {error}"))?;
    }
    Ok(path)
}

async fn write(config: &Config, path: &Path, now: DateTime<Utc>) -> Result<()> {
    let mut db = PgConnection::connect(&config.database_url).await?;
    // The dump and the row counts must describe the same moment.
    let mut tx = db.begin_with("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY").await?;
    let snapshot: String =
        sqlx::query_scalar("SELECT pg_export_snapshot()").fetch_one(&mut *tx).await?;
    let schema: i64 =
        sqlx::query_scalar("SELECT max(version) FROM _sqlx_migrations").fetch_one(&mut *tx).await?;
    let manifest = Manifest {
        app_version: env!("CARGO_PKG_VERSION").into(),
        created_at: now,
        schema,
        rows: count_rows(&mut tx).await?,
    };

    let mut options = tokio::fs::OpenOptions::new();
    let file = options.write(true).create_new(true).mode(0o600).open(path).await?;
    let mut sealer = Sealer::new(file, &config.key).await?;
    let mut line = serde_json::to_vec(&manifest)?;
    line.push(b'\n');
    sealer.write(&line).await?;

    let mut dump = postgres_tool("pg_dump", &config.database_url)?
        .args(["--format=custom", "--no-owner", "--no-privileges"])
        .arg(format!("--snapshot={snapshot}"))
        .stdout(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|error| format!("cannot run pg_dump: {error}"))?;
    let mut stdout = dump.stdout.take().ok_or("pg_dump has no output")?;
    let mut buffer = vec![0; 64 * 1024];
    loop {
        let read = stdout.read(&mut buffer).await?;
        if read == 0 {
            break;
        }
        sealer.write(&buffer[..read]).await?;
    }
    let status = dump.wait().await?;
    if !status.success() {
        return Err(format!("pg_dump failed: {status}").into());
    }
    let file = sealer.finish().await?;
    file.sync_all().await?;
    tx.rollback().await?;
    Ok(())
}

/// Passes the connection through the environment, so the password never shows in the
/// process list.
fn postgres_tool(program: &str, url: &str) -> Result<Command> {
    let options: PgConnectOptions = url.parse()?;
    let mut command = Command::new(program);
    command
        .env("PGHOST", options.get_host())
        .env("PGPORT", options.get_port().to_string())
        .env("PGUSER", options.get_username())
        .env("PGDATABASE", options.get_database().unwrap_or("infraplot"));
    if let Some(password) = password_of(url) {
        command.env("PGPASSWORD", password);
    }
    Ok(command)
}

fn password_of(url: &str) -> Option<String> {
    let authority = url.split_once("://")?.1.rsplit_once('@')?.0;
    let password = authority.split_once(':')?.1;
    // Undo percent-encoding.
    let mut bytes = Vec::new();
    let mut rest = password.bytes();
    while let Some(byte) = rest.next() {
        if byte == b'%' {
            let pair = [rest.next()?, rest.next()?];
            bytes.push(u8::from_str_radix(std::str::from_utf8(&pair).ok()?, 16).ok()?);
        } else {
            bytes.push(byte);
        }
    }
    String::from_utf8(bytes).ok()
}

// ---------------------------------------------------------------- restore

/// Checks a backup without changing anything.
pub async fn verify(file: &Path, key: &[u8; 32]) -> Result<Manifest> {
    let manifest = open(File::open(file).await?, key, &mut tokio::io::sink()).await?;
    let newest = MIGRATOR.iter().map(|migration| migration.version).max().unwrap_or_default();
    if manifest.schema > newest {
        return Err(format!(
            "the backup comes from a newer InfraPlot ({}); update first",
            manifest.app_version
        )
        .into());
    }
    Ok(manifest)
}

/// Replaces the current database. The old one is kept under another name, which is returned.
/// The server must be stopped.
pub async fn restore(
    cipher: &crate::crypto::Cipher,
    config: &Config,
    file: &Path,
) -> Result<(Manifest, String)> {
    let manifest = verify(file, &config.key).await?;
    let options: PgConnectOptions = config.database_url.parse()?;
    let target = options.get_database().ok_or("the database URL has no database name")?.to_owned();
    let stamp = Utc::now().format("%Y%m%d%H%M%S");
    let (fresh, old) = (format!("{target}_restore_{stamp}"), format!("{target}_before_{stamp}"));

    let mut maintenance = PgConnection::connect_with(&options.clone().database("postgres")).await?;
    let users: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()",
    )
    .bind(&target)
    .fetch_one(&mut maintenance)
    .await?;
    if users > 0 {
        return Err("InfraPlot is still running. Stop it first, then restore.".into());
    }

    execute(&mut maintenance, format!("CREATE DATABASE \"{fresh}\"")).await?;
    let filled =
        fill(cipher, config, file, &options.clone().database(&fresh), &fresh, &manifest).await;
    if let Err(error) = filled {
        let _ = execute(&mut maintenance, format!("DROP DATABASE \"{fresh}\"")).await;
        return Err(error);
    }
    execute(&mut maintenance, format!("ALTER DATABASE \"{target}\" RENAME TO \"{old}\"")).await?;
    let renamed =
        execute(&mut maintenance, format!("ALTER DATABASE \"{fresh}\" RENAME TO \"{target}\""))
            .await;
    if let Err(error) = renamed {
        execute(&mut maintenance, format!("ALTER DATABASE \"{old}\" RENAME TO \"{target}\""))
            .await?;
        return Err(error);
    }
    Ok((manifest, old))
}

async fn execute(db: &mut PgConnection, sql: String) -> Result<()> {
    sqlx::query(AssertSqlSafe(sql)).execute(db).await?;
    Ok(())
}

async fn fill(
    cipher: &crate::crypto::Cipher,
    config: &Config,
    file: &Path,
    options: &PgConnectOptions,
    name: &str,
    manifest: &Manifest,
) -> Result<()> {
    let mut process = postgres_tool("pg_restore", &config.database_url)?
        .args(["--no-owner", "--no-privileges", "--exit-on-error", "--single-transaction"])
        .args(["--dbname", name])
        .stdin(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|error| format!("cannot run pg_restore: {error}"))?;
    let mut stdin = process.stdin.take().ok_or("pg_restore has no input")?;
    let sent = open(File::open(file).await?, &config.key, &mut stdin).await;
    drop(stdin);
    let status = process.wait().await?;
    if !status.success() {
        return Err(format!("pg_restore failed: {status}").into());
    }
    sent?;

    let pool = PgPool::connect_with(options.clone()).await?;
    let result = async {
        let rows = count_rows(&mut *pool.acquire().await?).await?;
        if rows != manifest.rows {
            return Err("the restored data does not match the backup; nothing was replaced".into());
        }
        MIGRATOR.run(&pool).await?;
        crate::crypto_migrate::encrypt_existing_rows(&pool, cipher).await?;
        // Old sign-ins must not come back to life.
        let mut tx = pool.begin().await?;
        sqlx::query("DELETE FROM sessions").execute(&mut *tx).await?;
        audit::record(
            cipher,
            &mut tx,
            None,
            "restore",
            "backup",
            "",
            json!({ "from": manifest.created_at }),
        )
        .await?;
        tx.commit().await?;
        Ok(())
    }
    .await;
    // Close all connections before renaming or removing the staging database.
    pool.close().await;
    result
}

// ---------------------------------------------------------------- schedule

struct Stored {
    name: String,
    at: DateTime<Utc>,
    nightly: bool,
}

/// Parses `infraplot-20261225-190000-nightly.ipbak`.
fn parse_name(name: &str) -> Option<Stored> {
    let inner = name.strip_prefix("infraplot-")?.strip_suffix(".ipbak")?;
    let stamp = inner.get(..15)?;
    let at = NaiveDateTime::parse_from_str(stamp, "%Y%m%d-%H%M%S").ok()?.and_utc();
    Some(Stored { name: name.into(), at, nightly: inner.get(15..) == Some("-nightly") })
}

async fn stored(dir: &Path) -> Result<Vec<Stored>> {
    let mut files = Vec::new();
    let mut entries = match tokio::fs::read_dir(dir).await {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(files),
        Err(error) => return Err(error.into()),
    };
    while let Some(entry) = entries.next_entry().await? {
        files.extend(entry.file_name().to_str().and_then(parse_name));
    }
    files.sort_by_key(|file| std::cmp::Reverse(file.at));
    Ok(files)
}

/// Nightly files to delete: all but the newest of the last 7 days, 4 weeks and 12 months.
/// `files` is sorted newest first.
fn expired(files: &[Stored]) -> Vec<&str> {
    let nightly = || files.iter().filter(|file| file.nightly);
    let mut keep = HashSet::new();
    let mut newest_per = |limit: usize, period: fn(DateTime<Utc>) -> (i32, u32)| {
        let mut seen = HashSet::new();
        for file in nightly() {
            if seen.len() == limit {
                break;
            }
            if seen.insert(period(file.at)) {
                keep.insert(file.name.as_str());
            }
        }
    };
    newest_per(7, |at| (at.year(), at.ordinal()));
    newest_per(4, |at| (at.iso_week().year(), at.iso_week().week()));
    newest_per(12, |at| (at.year(), at.month()));
    nightly().map(|file| file.name.as_str()).filter(|name| !keep.contains(name)).collect()
}

/// The most recent moment a nightly backup should have run.
fn last_due(now: DateTime<Utc>, hour: u32) -> DateTime<Utc> {
    let today = now.date_naive().and_hms_opt(hour.min(23), 0, 0).unwrap_or_default().and_utc();
    if today <= now { today } else { today - TimeDelta::days(1) }
}

/// Runs the nightly backup, also when the machine was off at the planned hour.
pub async fn nightly_loop(config: Config) {
    let mut timer = tokio::time::interval(Duration::from_secs(10 * 60));
    loop {
        timer.tick().await;
        if let Err(error) = nightly(&config).await {
            tracing::error!(%error, "nightly backup failed");
        }
    }
}

async fn nightly(config: &Config) -> Result<()> {
    let files = stored(&config.dir).await?;
    let due = last_due(Utc::now(), config.hour);
    if files.iter().any(|file| file.nightly && file.at >= due) {
        return Ok(());
    }
    let path = create(config, "nightly").await?;
    tracing::info!(file = %path.display(), "nightly backup finished");
    for dir in std::iter::once(&config.dir).chain(&config.copy_dir) {
        for name in expired(&stored(dir).await?) {
            tokio::fs::remove_file(dir.join(name)).await?;
        }
    }
    Ok(())
}

/// Takes a backup before the schema of a database with data is changed.
pub async fn before_upgrade(config: &Config, db: &PgPool) -> Result<()> {
    let installed: Option<String> =
        sqlx::query_scalar("SELECT to_regclass('_sqlx_migrations')::text").fetch_one(db).await?;
    if installed.is_none() {
        return Ok(());
    }
    let current: Option<i64> =
        sqlx::query_scalar("SELECT max(version) FROM _sqlx_migrations").fetch_one(db).await?;
    let newest = MIGRATOR.iter().map(|migration| migration.version).max();
    if current.is_some() && current < newest {
        let path = create(config, "pre-upgrade").await?;
        tracing::info!(file = %path.display(), "backup before upgrade finished");
    }
    Ok(())
}

// ---------------------------------------------------------------- web

pub fn routes() -> Router<AppState> {
    Router::new().route("/backups", get(status).post(start))
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct BackupFile {
    name: String,
    at: DateTime<Utc>,
    #[ts(type = "number")]
    size: u64,
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct BackupStatus {
    /// False when no backup folder and key are set up.
    configured: bool,
    /// No backup in the last 26 hours.
    stale: bool,
    second_copy: bool,
    files: Vec<BackupFile>,
}

async fn status(user: User, State(state): State<AppState>) -> ApiResult<Json<BackupStatus>> {
    user.require_super_admin()?;
    let Some(config) = &state.backup else {
        let status =
            BackupStatus { configured: false, stale: true, second_copy: false, files: Vec::new() };
        return Ok(Json(status));
    };
    let mut files = Vec::new();
    for Stored { name, at, .. } in stored(&config.dir).await.map_err(ApiError::internal)? {
        let size = tokio::fs::metadata(config.dir.join(&name)).await.map_or(0, |meta| meta.len());
        files.push(BackupFile { name, at, size });
    }
    let fresh = Utc::now() - TimeDelta::hours(STALE_HOURS);
    Ok(Json(BackupStatus {
        configured: true,
        stale: files.first().is_none_or(|file| file.at < fresh),
        second_copy: config.copy_dir.is_some(),
        files,
    }))
}

async fn start(user: User, State(state): State<AppState>) -> ApiResult<StatusCode> {
    user.require_super_admin()?;
    let config = state
        .backup
        .as_ref()
        .ok_or_else(|| ApiError::invalid("backup", "Chưa cấu hình thư mục và khóa backup."))?;
    let path = create(config, "manual").await.map_err(ApiError::internal)?;
    let file = path.file_name().and_then(|name| name.to_str()).unwrap_or_default();
    let mut db = state.db.acquire().await?;
    audit::record(&state.cipher, &mut db, Some(&user), "create", "backup", file, json!({})).await?;
    Ok(StatusCode::CREATED)
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn seal(data: &[u8], key: &[u8; 32]) -> Vec<u8> {
        let manifest = Manifest {
            app_version: "1".into(),
            created_at: Utc::now(),
            schema: 1,
            rows: BTreeMap::new(),
        };
        let mut sealer = Sealer::new(Vec::new(), key).await.unwrap();
        let mut line = serde_json::to_vec(&manifest).unwrap();
        line.push(b'\n');
        sealer.write(&line).await.unwrap();
        for part in data.chunks(70_000) {
            sealer.write(part).await.unwrap();
        }
        sealer.finish().await.unwrap()
    }

    #[tokio::test]
    async fn detects_every_kind_of_damage() {
        let key = [7; 32];
        for size in [0, 10, CHUNK, 3 * CHUNK + 5] {
            let data: Vec<u8> = (0..size).map(|n| n as u8).collect();
            let file = seal(&data, &key).await;
            let mut out = Vec::new();
            open(&file[..], &key, &mut out).await.unwrap();
            assert!(out == data, "{size}");
        }
        let file = seal(&vec![1; 3 * CHUNK], &key).await;
        let sealed = CHUNK + TAG;
        let start = MAGIC.len() + 7;
        let mut changed = file.clone();
        changed[start + 100] ^= 1;
        let cut_mid = file[..file.len() - 1].to_vec();
        let cut_chunk = file[..start + 2 * sealed].to_vec();
        let mut swapped = file.clone();
        let (a, b) = swapped[start..].split_at_mut(sealed);
        a.swap_with_slice(&mut b[..sealed]);
        for (name, bad) in [
            ("changed", changed),
            ("cut", cut_mid),
            ("lost chunk", cut_chunk),
            ("swapped", swapped),
        ] {
            assert!(open(&bad[..], &key, &mut tokio::io::sink()).await.is_err(), "{name}");
        }
        assert!(open(&file[..], &[8; 32], &mut tokio::io::sink()).await.is_err());
        assert!(open(&b"hello"[..], &key, &mut tokio::io::sink()).await.is_err());
    }

    #[test]
    fn keeps_days_weeks_and_months() {
        let start: DateTime<Utc> = "2026-12-25T19:00:00Z".parse().unwrap();
        let mut files: Vec<Stored> = (0..400)
            .map(|days| (start - TimeDelta::days(days)).format("%Y%m%d-%H%M%S").to_string())
            .map(|stamp| parse_name(&format!("infraplot-{stamp}-nightly.ipbak")).unwrap())
            .collect();
        files.push(parse_name("infraplot-20200101-000000-manual.ipbak").unwrap());
        let expired: HashSet<String> = expired(&files).into_iter().map(Into::into).collect();
        let kept: Vec<_> = files.iter().filter(|file| !expired.contains(&file.name)).collect();
        // 7 days, 2 older weeks, 11 older months and the manual file.
        assert!((20..=23).contains(&kept.len()), "{}", kept.len());
        assert!(kept.iter().any(|file| !file.nightly));
        assert!(files[..7].iter().all(|file| !expired.contains(&file.name)));
        assert!(parse_name("notes.txt").is_none());
    }

    #[test]
    fn nightly_time() {
        let at = |text: &str| text.parse::<DateTime<Utc>>().unwrap();
        assert_eq!(last_due(at("2026-12-25T20:00:00Z"), 19), at("2026-12-25T19:00:00Z"));
        assert_eq!(last_due(at("2026-12-25T18:00:00Z"), 19), at("2026-12-24T19:00:00Z"));
    }

    #[test]
    fn reads_the_password() {
        assert_eq!(password_of("postgres://a:p%40ss@db/x").as_deref(), Some("p@ss"));
        assert_eq!(password_of("postgres://db/x"), None);
    }
}
