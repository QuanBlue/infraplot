use std::{
    net::SocketAddr,
    path::{Path, PathBuf},
    time::Duration,
};

use clap::{Parser, Subcommand};
use infraplot::{
    AppState, MIGRATOR, TwoFactorPolicy, auth, backup, crypto::Cipher, demo, router, secrets,
    security::random_bytes, users,
};
use sqlx::postgres::PgPoolOptions;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;

#[derive(Parser)]
#[command(version, about)]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Update the database schema, then run the web server.
    Serve {
        #[arg(long, env = "DATABASE_URL", hide_env_values = true)]
        database_url: String,
        #[arg(long, env = "INFRAPLOT_LISTEN", default_value = "127.0.0.1:8200")]
        listen: SocketAddr,
        /// Allow the session cookie over plain HTTP. For local development only.
        #[arg(long, env = "INFRAPLOT_INSECURE_COOKIES")]
        insecure_cookies: bool,
        /// Trust X-Forwarded-For. Enable only behind your own reverse proxy.
        #[arg(long, env = "INFRAPLOT_TRUST_PROXY")]
        trust_proxy: bool,
        /// Who must use two-factor authentication.
        #[arg(long, env = "INFRAPLOT_REQUIRE_2FA", value_enum, default_value = "staff")]
        require_2fa: TwoFactorPolicy,
        /// File holding the encryption key from `generate-key`. Keep a copy somewhere safe.
        #[arg(long, env = "INFRAPLOT_KEY_FILE")]
        key_file: PathBuf,
        #[command(flatten)]
        backup: BackupArgs,
    },
    /// Write a full encrypted backup now.
    Backup {
        #[arg(long, env = "DATABASE_URL", hide_env_values = true)]
        database_url: String,
        #[command(flatten)]
        backup: BackupArgs,
    },
    /// Check that a backup is complete and readable. Changes nothing.
    VerifyBackup {
        file: PathBuf,
        #[arg(long, env = "INFRAPLOT_BACKUP_KEY_FILE")]
        backup_key_file: PathBuf,
    },
    /// Replace all data with a backup. Stop the server first. The current database is kept
    /// under another name.
    Restore {
        #[arg(long, env = "INFRAPLOT_KEY_FILE")]
        key_file: PathBuf,
        file: PathBuf,
        #[arg(long, env = "DATABASE_URL", hide_env_values = true)]
        database_url: String,
        #[command(flatten)]
        backup: BackupArgs,
    },
    /// Encrypt all protected columns again with a new key. Stop the server first.
    RotateKey {
        #[arg(long, env = "DATABASE_URL", hide_env_values = true)]
        database_url: String,
        #[arg(long)]
        old_key_file: PathBuf,
        #[arg(long)]
        new_key_file: PathBuf,
    },
    /// Fill an empty installation with made-up data.
    DemoData {
        #[arg(long, env = "INFRAPLOT_KEY_FILE")]
        key_file: PathBuf,
        #[arg(long, env = "DATABASE_URL", hide_env_values = true)]
        database_url: String,
    },
    /// Print a new encryption key.
    GenerateKey,
    /// Create an administrator and print a one-time password.
    CreateAdmin {
        #[arg(long, env = "INFRAPLOT_KEY_FILE")]
        key_file: PathBuf,
        #[arg(long, env = "DATABASE_URL", hide_env_values = true)]
        database_url: String,
        /// What the administrator signs in with.
        #[arg(long)]
        username: String,
        #[arg(long)]
        email: String,
        #[arg(long)]
        name: String,
    },
    /// Reset an account's password and two-factor authentication.
    Recover {
        #[arg(long, env = "INFRAPLOT_KEY_FILE")]
        key_file: PathBuf,
        #[arg(long, env = "DATABASE_URL", hide_env_values = true)]
        database_url: String,
        #[arg(long)]
        email: String,
    },
    /// Exit with success when the local server is healthy. Used by Docker.
    Healthcheck {
        #[arg(long, default_value = "127.0.0.1:8200")]
        address: SocketAddr,
    },
}

#[derive(clap::Args)]
struct BackupArgs {
    /// Folder for backups. Backups are off while this or the key is missing.
    #[arg(long, env = "INFRAPLOT_BACKUP_DIR")]
    backup_dir: Option<PathBuf>,
    /// Second folder that gets a copy of every backup, such as a network share.
    #[arg(long, env = "INFRAPLOT_BACKUP_COPY_DIR")]
    backup_copy_dir: Option<PathBuf>,
    /// File holding the backup key. Keep it apart from the backups.
    #[arg(long, env = "INFRAPLOT_BACKUP_KEY_FILE")]
    backup_key_file: Option<PathBuf>,
    /// Hour of the nightly backup, in UTC.
    #[arg(long, env = "INFRAPLOT_BACKUP_HOUR", default_value_t = 19,
          value_parser = clap::value_parser!(u32).range(0..24))]
    backup_hour: u32,
}

impl BackupArgs {
    fn config(self, database_url: &str) -> Result<Option<backup::Config>> {
        let set = |path: Option<PathBuf>| path.filter(|path| !path.as_os_str().is_empty());
        let (Some(dir), Some(key_file)) = (set(self.backup_dir), set(self.backup_key_file)) else {
            return Ok(None);
        };
        Ok(Some(backup::Config {
            database_url: database_url.into(),
            dir,
            copy_dir: set(self.backup_copy_dir),
            key: backup::Config::parse_key(&read(&key_file)?)?,
            hour: self.backup_hour,
            running: Default::default(),
        }))
    }

    fn required(self, database_url: &str) -> Result<backup::Config> {
        let config = self.config(database_url)?;
        config.ok_or_else(|| "set --backup-dir and --backup-key-file".into())
    }
}

fn read(path: &Path) -> Result<String> {
    std::fs::read_to_string(path)
        .map_err(|error| format!("cannot read {}: {error}", path.display()).into())
}

#[tokio::main]
async fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()),
        )
        .init();

    match Cli::parse().command {
        Command::Serve {
            database_url,
            listen,
            insecure_cookies,
            trust_proxy,
            require_2fa,
            key_file,
            backup,
        } => {
            let cipher = Cipher::from_hex(&read(&key_file)?)?;
            let backup = backup.config(&database_url)?;
            let db = pool(&database_url).await?;
            match &backup {
                Some(config) => backup::before_upgrade(config, &db).await?,
                None => tracing::warn!("backups are off: no backup folder and key are set"),
            }
            MIGRATOR.run(&db).await?;
            infraplot::crypto_migrate::encrypt_existing_rows(&db, &cipher).await?;
            if let Some(config) = backup.clone() {
                tokio::spawn(backup::nightly_loop(config));
            }
            tokio::spawn(auth::cleanup_loop(db.clone()));
            tokio::spawn(infraplot::projects::cleanup_loop(db.clone(), cipher.clone()));
            let state = AppState {
                db,
                secure_cookies: !insecure_cookies,
                trust_proxy,
                require_two_factor: require_2fa,
                cipher,
                backup,
            };
            tokio::spawn(infraplot::monitor::run(state.clone()));
            tokio::spawn(infraplot::mail::run(state.clone()));
            let app = router(state);
            let listener = TcpListener::bind(listen).await?;
            tracing::info!("listening on {listen}");
            axum::serve(listener, app.into_make_service_with_connect_info::<SocketAddr>())
                .with_graceful_shutdown(shutdown())
                .await?;
        }
        Command::CreateAdmin { database_url, username, email, name, key_file } => {
            let cipher = Cipher::from_hex(&read(&key_file)?)?;
            let db = connect(&database_url, &cipher).await?;
            let password = users::create_first_admin(&cipher, &db, &username, &email, &name)
                .await
                .map_err(|error| error.to_string())?;
            println!("Username:           {}", username.trim().to_lowercase());
            println!("One-time password:  {password}");
        }
        Command::Backup { database_url, backup } => {
            let path = backup::create(&backup.required(&database_url)?, "manual").await?;
            println!("{}", path.display());
        }
        Command::VerifyBackup { file, backup_key_file } => {
            let key = backup::Config::parse_key(&read(&backup_key_file)?)?;
            println!("{}", serde_json::to_string_pretty(&backup::verify(&file, &key).await?)?);
        }
        Command::Restore { file, database_url, backup, key_file } => {
            let cipher = Cipher::from_hex(&read(&key_file)?)?;
            let config = backup.required(&database_url)?;
            backup::verify(&file, &config.key).await?;
            // Preserve the target as-is. It can use a different key from the backup.
            // Only an empty installation needs a schema before pg_dump.
            let db = pool(&database_url).await?;
            let initialized: bool =
                sqlx::query_scalar("SELECT to_regclass('_sqlx_migrations') IS NOT NULL")
                    .fetch_one(&db)
                    .await?;
            if !initialized {
                MIGRATOR.run(&db).await?;
                infraplot::crypto_migrate::encrypt_existing_rows(&db, &cipher).await?;
            }
            db.close().await;
            let saved = backup::create(&config, "pre-restore").await?;
            println!("Saved the current data to {}", saved.display());
            let (_, old) = backup::restore(&cipher, &config, &file).await?;
            println!("Restored. The previous database is kept as \"{old}\".");
        }
        Command::RotateKey { database_url, old_key_file, new_key_file } => {
            let old = Cipher::from_hex(&read(&old_key_file)?)?;
            let new = Cipher::from_hex(&read(&new_key_file)?)?;
            // Rotation verifies the old key and backfills in the same transaction.
            let db = pool(&database_url).await?;
            MIGRATOR.run(&db).await?;
            let count = secrets::rotate_key(&db, &old, &new).await?;
            println!("Encrypted {count} values with the new key.");
        }
        Command::DemoData { database_url, key_file } => {
            let cipher = Cipher::from_hex(&read(&key_file)?)?;
            let db = connect(&database_url, &cipher).await?;
            demo::load(&cipher, &db).await.map_err(|error| error.to_string())?;
            println!("Added demo data.");
        }
        Command::GenerateKey => println!("{}", hex::encode(random_bytes::<32>())),
        Command::Recover { database_url, email, key_file } => {
            let cipher = Cipher::from_hex(&read(&key_file)?)?;
            let db = connect(&database_url, &cipher).await?;
            let recovered =
                users::recover(&cipher, &db, &email).await.map_err(|error| error.to_string())?;
            println!("Username:           {}", recovered.account.username);
            println!("One-time password:  {}", recovered.one_time_password);
        }
        Command::Healthcheck { address } => {
            tokio::time::timeout(Duration::from_secs(3), healthcheck(address)).await??;
        }
    }
    Ok(())
}

async fn pool(url: &str) -> Result<sqlx::PgPool> {
    let options = PgPoolOptions::new().max_connections(10).acquire_timeout(Duration::from_secs(10));
    Ok(options.connect(url).await?)
}

async fn connect(url: &str, cipher: &Cipher) -> Result<sqlx::PgPool> {
    let db = pool(url).await?;
    MIGRATOR.run(&db).await?;
    infraplot::crypto_migrate::encrypt_existing_rows(&db, cipher).await?;
    Ok(db)
}

async fn healthcheck(address: SocketAddr) -> Result<()> {
    let mut stream = TcpStream::connect(address).await?;
    stream
        .write_all(b"GET /api/v1/health HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n")
        .await?;
    let mut response = String::new();
    stream.read_to_string(&mut response).await?;
    if response.starts_with("HTTP/1.1 200") { Ok(()) } else { Err("unhealthy".into()) }
}

async fn shutdown() {
    use tokio::signal::unix::{SignalKind, signal};
    let mut terminate = signal(SignalKind::terminate()).expect("install SIGTERM handler");
    tokio::select! {
        _ = tokio::signal::ctrl_c() => {}
        _ = terminate.recv() => {}
    }
}
