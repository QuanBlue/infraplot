//! Upgrade and rotate in one transaction. No key or plaintext is sent back to PostgreSQL.
use serde_json::Value;
use sqlx::{AssertSqlSafe, Connection, PgConnection, PgPool};
use uuid::Uuid;

use crate::{
    audit,
    crypto::{Cipher, FORMAT, is_encrypted_text},
    crypto_rows::{Layout, TABLES},
    error::{ApiError, ApiResult},
};

const SENTINEL: &str = "crypto_meta.sentinel:1";
const CHECK: &str = "infraplot-key-ok";

pub async fn encrypt_existing_rows(db: &PgPool, cipher: &Cipher) -> ApiResult<()> {
    migrate(db, cipher, None).await.map(|_| ())
}

pub(crate) async fn migrate(
    db: &PgPool,
    old: &Cipher,
    rotate: Option<&Cipher>,
) -> ApiResult<usize> {
    let mut conn = db.acquire().await?;
    // A cancelled future or failed transaction must never return a locked session to the pool.
    conn.close_on_drop();
    sqlx::query("SELECT pg_advisory_lock(hashtext('infraplot.encryption'))")
        .execute(&mut *conn)
        .await?;
    let mut tx = conn.begin().await?;
    let meta: Option<(String, i32)> =
        sqlx::query_as("SELECT sentinel,version FROM crypto_meta WHERE id=1 FOR UPDATE")
            .fetch_optional(&mut *tx)
            .await?;
    if let Some((value, version)) = &meta
        && (*version != 1 || old.decrypt_text(SENTINEL, value)? != CHECK)
    {
        return Err(ApiError::internal("invalid encryption sentinel or version"));
    }
    let new = rotate.unwrap_or(old);
    backfill_domain_protocol(&mut tx, old).await?;
    let verify_all = meta.is_none() || rotate.is_some();
    let mut count = 0;
    // DDL locks exclude other writers until commit. Rollback restores both triggers too.
    for spec in TABLES {
        let log = matches!(spec.table, "audit_log" | "secret_access_log");
        if log {
            trigger(&mut tx, spec.table, "DISABLE").await?;
        }
        count += records(&mut tx, spec, old, rotate, verify_all).await?;
        if log {
            trigger(&mut tx, spec.table, "ENABLE").await?;
        }
    }
    for (table, column) in [
        ("secrets", "value"),
        ("domain_files", "data"),
        ("users", "totp_secret"),
        ("users", "totp_pending"),
        ("attachments", "data"),
        ("project_doc_files", "data"),
        ("project_doc_file_versions", "data"),
        ("users", "avatar_original"),
        ("users", "avatar_cropped"),
        ("contacts", "avatar_original"),
        ("contacts", "avatar_cropped"),
    ] {
        count += binary(&mut tx, table, column, old, rotate, verify_all).await?;
    }
    if meta.is_none() || rotate.is_some() {
        sqlx::query(
            "INSERT INTO crypto_meta(id,sentinel) VALUES(1,$1)
            ON CONFLICT(id) DO UPDATE SET sentinel=excluded.sentinel,updated_at=now()",
        )
        .bind(new.encrypt_text(SENTINEL, CHECK)?)
        .execute(&mut *tx)
        .await?;
    }
    if rotate.is_some() {
        audit::record(
            new,
            &mut tx,
            None,
            "rotate_key",
            "system",
            "",
            serde_json::json!({"values":count}),
        )
        .await?;
    }
    tx.commit().await?;
    // The rotation is durable now. A disconnect error cannot roll it back.
    drop(conn);
    Ok(count)
}

async fn backfill_domain_protocol(db: &mut PgConnection, cipher: &Cipher) -> ApiResult<()> {
    let rows: Vec<(Uuid, Value)> = sqlx::query_as(
        "WITH pending AS (DELETE FROM domain_protocol_backfill RETURNING id)
         SELECT m.id,m.config FROM pending JOIN tls_monitors m USING(id)
         WHERE m.config IS NOT NULL",
    )
    .fetch_all(&mut *db)
    .await?;
    for (id, config) in rows {
        let web = cipher.decrypt_json(&format!("tls_monitors.config:{id}"), &config)?;
        if web["scheme"] == "http" {
            sqlx::query("UPDATE domains SET protocol='http' WHERE id=$1 AND kind='domain'")
                .bind(id)
                .execute(&mut *db)
                .await?;
        }
    }
    Ok(())
}

async fn trigger(db: &mut PgConnection, table: &str, action: &str) -> ApiResult<()> {
    sqlx::query(AssertSqlSafe(format!("ALTER TABLE {table} {action} TRIGGER {table}_append_only")))
        .execute(db)
        .await?;
    Ok(())
}

// All identifiers are constants from TABLES. A cursor bounds memory and avoids
// reprocessing our own writes. Select only protected columns and primary keys.
async fn records(
    db: &mut PgConnection,
    spec: &Layout,
    old: &Cipher,
    rotate: Option<&Cipher>,
    verify_all: bool,
) -> ApiResult<usize> {
    let table = spec.table;
    let new = rotate.unwrap_or(old);
    let mut fields = spec.text.iter().chain(spec.json).map(|s| s.to_string()).collect::<Vec<_>>();
    fields.extend(spec.indexes.iter().map(|s| format!("{s}_bidx")));
    let columns = fields.join(", ");
    let keys = spec.keys.join(", ");
    let predicate =
        spec.keys.iter().map(|k| format!("t.{k}=src.{k}")).collect::<Vec<_>>().join(" AND ");
    let sets = fields.iter().map(|k| format!("{k}=src.{k}")).collect::<Vec<_>>().join(", ");
    let update = format!(
        "UPDATE {table} t SET {sets} FROM jsonb_populate_record(NULL::{table},$1) src WHERE {predicate}"
    );
    // After the first verified pass, avoid fetching and locking encrypted rows on
    // every startup. Auxiliary indexes on empty VMIDs and serials are nullable.
    let mut checks =
        spec.text.iter().map(|col| format!("{col} NOT LIKE 'enc:v1:%'")).collect::<Vec<_>>();
    checks.extend(spec.json.iter().map(|col| {
        format!("{col} IS NOT NULL AND coalesce({col}->>'_enc','') NOT LIKE 'enc:v1:%'")
    }));
    checks.extend(
        spec.indexes
            .iter()
            .filter(|&&col| !matches!(col, "vmid" | "serial"))
            .map(|col| format!("{col}_bidx IS NULL")),
    );
    let filter = if verify_all { String::new() } else { format!("WHERE {}", checks.join(" OR ")) };
    sqlx::query(AssertSqlSafe(format!("DECLARE protected_rows NO SCROLL CURSOR FOR SELECT to_jsonb(r) FROM (SELECT {keys}, {columns} FROM {table} {filter} FOR UPDATE) r"))).execute(&mut *db).await?;
    let mut count = 0;
    loop {
        let batch: Vec<Value> =
            sqlx::query_scalar("FETCH 128 FROM protected_rows").fetch_all(&mut *db).await?;
        if batch.is_empty() {
            break;
        }
        for mut row in batch {
            let key = spec.key(&row)?;
            let mut changed = false;
            let mut indexed = serde_json::json!({});
            for &field in spec.text {
                if row[field].is_null() {
                    continue;
                }
                let ctx = format!("{table}.{field}:{key}");
                let stored =
                    row[field].as_str().ok_or_else(|| ApiError::internal("invalid text column"))?;
                let plain = old.decrypt_text_compat(&ctx, stored)?;
                if rotate.is_some() || !is_encrypted_text(stored) {
                    row[field] = Value::String(new.encrypt_text(&ctx, &plain)?);
                    count += 1;
                    changed = true;
                }
                if !spec.indexes.is_empty() {
                    indexed[field] = Value::String(plain);
                }
            }
            for &field in spec.json {
                let stored = &row[field];
                if stored.is_null() && matches!(table, "users" | "domain_files" | "tls_monitors") {
                    continue;
                }
                let ctx = format!("{table}.{field}:{key}");
                if stored.get("_enc").is_some() {
                    let plain = old.decrypt_json(&ctx, stored)?;
                    if rotate.is_none() {
                        continue;
                    }
                    row[field] = new.encrypt_json(&ctx, &plain)?;
                } else {
                    row[field] = new.encrypt_json(&ctx, stored)?;
                }
                count += 1;
                changed = true;
            }
            for (name, index) in spec.index_values(new, &indexed)?.as_object().unwrap() {
                if row[name] != *index {
                    row[name] = index.clone();
                    changed = true;
                }
            }
            if changed {
                sqlx::query(AssertSqlSafe(update.clone())).bind(row).execute(&mut *db).await?;
            }
        }
    }
    sqlx::query("CLOSE protected_rows").execute(db).await?;
    Ok(count)
}

async fn binary(
    db: &mut PgConnection,
    table: &str,
    column: &str,
    old: &Cipher,
    rotate: Option<&Cipher>,
    verify_all: bool,
) -> ApiResult<usize> {
    let filter = match (verify_all, table, column) {
        (true, _, _) => "",
        (false, "attachments", _) => {
            "AND (size IS NULL OR substring(data FROM 1 FOR 1) <> decode('01','hex'))"
        }
        (false, "project_doc_files", _) => "AND substring(data FROM 1 FOR 1) <> decode('01','hex')",
        (false, "users", "avatar_original") | (false, "contacts", "avatar_original") => {
            "AND substring(avatar_original FROM 1 FOR 1) <> decode('01','hex')"
        }
        (false, "users", "avatar_cropped") | (false, "contacts", "avatar_cropped") => {
            "AND substring(avatar_cropped FROM 1 FOR 1) <> decode('01','hex')"
        }
        _ => return Ok(0),
    };
    let size = if table == "attachments" { "size" } else { "NULL::int" };
    sqlx::query(AssertSqlSafe(format!("DECLARE binaries NO SCROLL CURSOR FOR SELECT id,{column},{size} FROM {table} WHERE {column} IS NOT NULL {filter} FOR UPDATE"))).execute(&mut *db).await?;
    let mut count = 0;
    while let Some((id, data, size)) =
        sqlx::query_as::<_, (Uuid, Vec<u8>, Option<i32>)>("FETCH 1 FROM binaries")
            .fetch_optional(&mut *db)
            .await?
    {
        let (ctx, legacy) = match (table, column) {
            ("secrets", _) => (format!("secret:{id}"), true),
            ("domain_files", _) => (crate::domains::cert_context(id), true),
            ("users", "totp_secret" | "totp_pending") => (crate::two_factor::context(id), true),
            _ => (format!("{table}.{column}:{id}"), false),
        };
        let encrypted = legacy || data.first() == Some(&FORMAT);
        let plain = if encrypted { old.decrypt(&ctx, &data)? } else { data };
        if !encrypted || rotate.is_some() {
            let sealed = rotate.unwrap_or(old).encrypt(&ctx, &plain)?;
            sqlx::query(AssertSqlSafe(format!("UPDATE {table} SET {column}=$2 WHERE id=$1")))
                .bind(id)
                .bind(sealed)
                .execute(&mut *db)
                .await?;
            count += 1;
        }
        if table == "attachments" && size != Some(plain.len() as i32) {
            sqlx::query("UPDATE attachments SET size=$2 WHERE id=$1")
                .bind(id)
                .bind(plain.len() as i32)
                .execute(&mut *db)
                .await?;
        }
    }
    sqlx::query("CLOSE binaries").execute(db).await?;
    Ok(count)
}
