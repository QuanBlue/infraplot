//! Create, change and delete for tables whose columns match a Rust struct.

use axum::{
    Json, Router,
    extract::{Path, Query, State},
    http::StatusCode,
    routing::{get, patch},
};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use sqlx::PgConnection;
use uuid::Uuid;

use crate::{
    AppState, audit,
    auth::User,
    error::{ApiError, ApiResult, Body, on_duplicate},
};

pub struct Table {
    pub entity: &'static str,
    pub list: &'static str,
    pub read: &'static str,
    pub insert: &'static str,
    pub update: &'static str,
    pub delete: &'static str,
    /// The field and message to report when a unique index rejects a row.
    pub duplicate: (&'static str, &'static str),
}

/// Builds the SQL for a table from its name and editable columns. PostgreSQL converts
/// the JSON form of the struct to the column types.
#[macro_export]
macro_rules! table {
    ($entity:literal, $table:literal, $columns:literal, $list:expr, $duplicate:expr) => {
        $crate::crud::Table {
            entity: $entity,
            list: $list,
            read: concat!("SELECT to_jsonb(t) FROM ", $table, " t WHERE id = $1 FOR UPDATE"),
            insert: concat!(
                "INSERT INTO ",
                $table,
                " AS t (id, ",
                $columns,
                ") SELECT $1, ",
                $columns,
                " FROM jsonb_populate_record(NULL::",
                $table,
                ", $2) RETURNING to_jsonb(t)"
            ),
            update: concat!(
                "UPDATE ",
                $table,
                " AS t SET (version, ",
                $columns,
                ") = (SELECT t.version + 1, ",
                $columns,
                " FROM jsonb_populate_record(NULL::",
                $table,
                ", $2)) WHERE id = $1 RETURNING to_jsonb(t)"
            ),
            delete: concat!("DELETE FROM ", $table, " WHERE id = $1"),
            duplicate: $duplicate,
        }
    };
}

pub async fn insert(
    db: &mut PgConnection,
    table: &Table,
    id: Uuid,
    data: &impl Serialize,
) -> ApiResult<Value> {
    let (field, message) = table.duplicate;
    sqlx::query_scalar(table.insert)
        .bind(id)
        .bind(json!(data))
        .fetch_one(db)
        .await
        .map_err(on_duplicate(field, message))
}

/// Locks the row and makes sure nobody changed it since the user loaded it.
pub async fn lock(
    db: &mut PgConnection,
    table: &Table,
    id: Uuid,
    version: i32,
) -> ApiResult<Value> {
    let before: Value = sqlx::query_scalar(table.read).bind(id).fetch_one(db).await?;
    if before["version"] == json!(version) { Ok(before) } else { Err(ApiError::Stale) }
}

/// Call [`lock`] first.
pub async fn update(
    db: &mut PgConnection,
    table: &Table,
    id: Uuid,
    data: &impl Serialize,
) -> ApiResult<Value> {
    let (field, message) = table.duplicate;
    sqlx::query_scalar(table.update)
        .bind(id)
        .bind(json!(data))
        .fetch_one(db)
        .await
        .map_err(on_duplicate(field, message))
}

/// A simple table with the usual list, create, change and delete routes.
pub trait Resource: Serialize + DeserializeOwned + Send + Sync + 'static {
    const TABLE: Table;
    fn may_view(user: &User) -> ApiResult<()>;
    fn may_edit(user: &User) -> ApiResult<()>;
    /// Trims and checks the values.
    fn clean(&mut self) -> ApiResult<()>;
}

pub fn routes<R: Resource>(path: &str) -> Router<AppState> {
    Router::new()
        .route(path, get(list::<R>).post(create::<R>))
        .route(&format!("{path}/{{id}}"), patch(change::<R>).delete(remove::<R>))
}

async fn list<R: Resource>(
    user: User,
    State(state): State<AppState>,
) -> ApiResult<Json<Vec<Value>>> {
    R::may_view(&user)?;
    Ok(Json(sqlx::query_scalar(R::TABLE.list).fetch_all(&state.db).await?))
}

async fn create<R: Resource>(
    user: User,
    State(state): State<AppState>,
    Body(mut input): Body<R>,
) -> ApiResult<(StatusCode, Json<Value>)> {
    R::may_edit(&user)?;
    input.clean()?;
    let id = Uuid::now_v7();
    let mut tx = state.db.begin().await?;
    let row = insert(&mut tx, &R::TABLE, id, &input).await?;
    audit::record(&mut tx, Some(&user), "create", R::TABLE.entity, id, row.clone()).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(row)))
}

/// A changed record together with the version the user started from.
#[derive(Deserialize)]
pub struct Edit<T> {
    pub version: i32,
    #[serde(flatten)]
    pub data: T,
}

async fn change<R: Resource>(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Body(mut input): Body<Edit<R>>,
) -> ApiResult<Json<Value>> {
    R::may_edit(&user)?;
    input.data.clean()?;
    let mut tx = state.db.begin().await?;
    let before = lock(&mut tx, &R::TABLE, id, input.version).await?;
    let after = update(&mut tx, &R::TABLE, id, &input.data).await?;
    let detail = json!({ "before": before, "after": after });
    audit::record(&mut tx, Some(&user), "update", R::TABLE.entity, id, detail).await?;
    tx.commit().await?;
    Ok(Json(after))
}

#[derive(Deserialize)]
struct Version {
    version: i32,
}

/// Records that are still used elsewhere are refused by their foreign keys.
async fn remove<R: Resource>(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Query(Version { version }): Query<Version>,
) -> ApiResult<StatusCode> {
    R::may_edit(&user)?;
    let mut tx = state.db.begin().await?;
    let before = lock(&mut tx, &R::TABLE, id, version).await?;
    sqlx::query(R::TABLE.delete).bind(id).execute(&mut *tx).await?;
    audit::record(&mut tx, Some(&user), "delete", R::TABLE.entity, id, before).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
