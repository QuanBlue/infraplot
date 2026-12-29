//! Exercise upgrades from legacy plaintext, independently of the HTTP write paths.
use infraplot::{
    crypto::{Cipher, is_encrypted_json, is_encrypted_text},
    crypto_migrate::encrypt_existing_rows,
    secrets::rotate_key,
};
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

#[sqlx::test]
async fn startup_backfill_is_atomic_and_idempotent(db: PgPool) {
    let cipher = Cipher::from_hex(&"ac".repeat(32)).unwrap();
    let wrong = Cipher::from_hex(&"bd".repeat(32)).unwrap();
    let project = Uuid::now_v7();
    let user = Uuid::now_v7();
    let map = Uuid::now_v7();
    let attachment = Uuid::now_v7();
    let totp = cipher.encrypt(&infraplot::two_factor::context(user), b"existing secret").unwrap();
    sqlx::query("INSERT INTO users(id,username,email,name,role,password_hash,totp_secret,avatar_original,avatar_mime)
                 VALUES($1,'old','old@example.com','Legacy admin','project_admin','hash',$2,$3,'image/png')")
        .bind(user).bind(&totp).bind(b"legacy pixels".as_slice()).execute(&db).await.unwrap();
    sqlx::query("INSERT INTO projects(id,code,name,links) VALUES($1,'LEG','Legacy project',$2)")
        .bind(project)
        .bind(json!([{"label":"internal"}]))
        .execute(&db)
        .await
        .unwrap();
    sqlx::query("INSERT INTO maps(id,project_id,name) VALUES($1,$2,'Overview')")
        .bind(map)
        .bind(project)
        .execute(&db)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO map_versions(map_id,version,data,saved_by) VALUES($1,4,$2,'old@example.com')",
    )
    .bind(map)
    .bind(json!({"nodes":[],"edges":[]}))
    .execute(&db)
    .await
    .unwrap();
    sqlx::query("WITH kind AS (INSERT INTO catalog(id,kind,name) VALUES(gen_random_uuid(),'asset_type','Laptop') RETURNING id),
                 asset AS (INSERT INTO assets(id,tag,type_id,status) SELECT gen_random_uuid(),'PC-1',id,'in_stock' FROM kind RETURNING id)
                 INSERT INTO attachments(id,asset_id,name,mime,data,uploaded_by)
                 SELECT $1,id,'old.txt','text/plain',$2,'old@example.com' FROM asset")
        .bind(attachment).bind(b"old content".as_slice()).execute(&db).await.unwrap();
    sqlx::query("INSERT INTO audit_log(actor_email,action,entity,entity_id,detail)
                 SELECT 'old@example.com','create','project',$1,jsonb_build_object('number',i) FROM generate_series(1,130) i")
        .bind(project.to_string()).execute(&db).await.unwrap();

    // Without a sentinel, previously encrypted binary values are the proof of key ownership.
    assert!(encrypt_existing_rows(&db, &wrong).await.is_err());
    let unchanged: (String, i64) =
        sqlx::query_as("SELECT name,(SELECT count(*) FROM crypto_meta) FROM projects")
            .fetch_one(&db)
            .await
            .unwrap();
    assert_eq!(unchanged, ("Legacy project".into(), 0));
    assert!(sqlx::query("UPDATE audit_log SET actor_email='changed'").execute(&db).await.is_err());

    let (a, b) =
        tokio::join!(encrypt_existing_rows(&db, &cipher), encrypt_existing_rows(&db, &cipher));
    a.unwrap();
    b.unwrap();
    let snapshot = async || {
        sqlx::query_scalar::<_,Value>(
        "SELECT jsonb_build_object('project',to_jsonb(p),'meta',to_jsonb(c),'file',to_jsonb(a),'user',to_jsonb(u),
                'version',to_jsonb(m),'audit',(SELECT jsonb_agg(to_jsonb(l) ORDER BY l.id) FROM audit_log l))
         FROM projects p,crypto_meta c,attachments a,users u,map_versions m"
    ).fetch_one(&db).await.unwrap()
    };
    let first = snapshot().await;
    encrypt_existing_rows(&db, &cipher).await.unwrap();
    assert!(encrypt_existing_rows(&db, &wrong).await.is_err());
    assert_eq!(first, snapshot().await);
    let open = |ctx: &str, v: &Value| cipher.decrypt_text(ctx, v.as_str().unwrap()).unwrap();
    assert_eq!(open("crypto_meta.sentinel:1", &first["meta"]["sentinel"]), "infraplot-key-ok");
    assert_eq!(
        open(&format!("projects.name:{project}"), &first["project"]["name"]),
        "Legacy project"
    );
    assert_eq!(
        first["project"]["code_bidx"],
        format!("\\x{}", hex::encode(cipher.blind_index("projects.code", "leg")))
    );
    assert_eq!(
        cipher
            .decrypt_json(&format!("projects.links:{project}"), &first["project"]["links"])
            .unwrap(),
        json!([{"label":"internal"}])
    );
    assert_eq!(
        cipher
            .decrypt_json(&format!("map_versions.data:{map}:4"), &first["version"]["data"])
            .unwrap(),
        json!({"nodes":[],"edges":[]})
    );
    assert_eq!(first["user"]["email"], "old@example.com");
    assert_eq!(first["user"]["totp_secret"], format!("\\x{}", hex::encode(&totp)));
    let bytes = |v: &Value| hex::decode(v.as_str().unwrap().strip_prefix("\\x").unwrap()).unwrap();
    assert_eq!(
        cipher
            .decrypt(
                &format!("users.avatar_original:{user}"),
                &bytes(&first["user"]["avatar_original"])
            )
            .unwrap(),
        b"legacy pixels"
    );
    assert_eq!(first["file"]["size"], 11);
    assert_eq!(
        cipher
            .decrypt(&format!("attachments.data:{attachment}"), &bytes(&first["file"]["data"]))
            .unwrap(),
        b"old content"
    );
    for (i, row) in first["audit"].as_array().unwrap().iter().enumerate() {
        assert_eq!(row["id"], i + 1);
        assert!(is_encrypted_text(row["actor_email"].as_str().unwrap()));
        assert!(is_encrypted_json(&row["detail"]));
        assert_eq!(
            cipher.decrypt_json(&format!("audit_log.detail:{}", i + 1), &row["detail"]).unwrap(),
            json!({"number":i+1})
        );
    }
    assert!(sqlx::query("TRUNCATE audit_log").execute(&db).await.is_err());
    assert!(sqlx::query("DELETE FROM secret_access_log").execute(&db).await.is_err());
    // A later startup still migrates newly imported plaintext without resealing other fields.
    sqlx::query("UPDATE projects SET description='legacy description' WHERE id=$1")
        .bind(project)
        .execute(&db)
        .await
        .unwrap();
    encrypt_existing_rows(&db, &cipher).await.unwrap();
    let repaired = snapshot().await;
    assert_eq!(first["project"]["name"], repaired["project"]["name"]);
    assert_eq!(first["meta"], repaired["meta"]);
    assert_eq!(
        open(&format!("projects.description:{project}"), &repaired["project"]["description"]),
        "legacy description"
    );
    // Rotation must fail atomically if a value has been moved to another column.
    sqlx::query("UPDATE users SET avatar_mime=name").execute(&db).await.unwrap();
    let damaged = snapshot().await;
    assert!(rotate_key(&db, &cipher, &wrong).await.is_err());
    assert_eq!(damaged, snapshot().await);
}
