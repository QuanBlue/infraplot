mod common;

use axum::http::StatusCode;
use common::App;
use infraplot::TwoFactorPolicy;
use serde_json::{Value, json};
use sqlx::PgPool;

async fn page(app: &App, admin: &str, query: &str) -> Value {
    app.get(admin, &format!("/audit?{query}")).await.expect(StatusCode::OK)
}

#[sqlx::test]
async fn audit_search_and_cursor(db: PgPool) {
    let app = App::new(db, TwoFactorPolicy::Optional);
    let admin = app.admin().await;
    let (_, user) = app.account(&admin, "guest@example.org", "user").await;
    app.get(&user, "/audit?q=test").await.expect(StatusCode::FORBIDDEN);
    for query in [
        "from=bad",
        "to=bad",
        "from=2026-01-02T00:00:00Z&to=2026-01-01T00:00:00Z",
        &format!("q={}", "a".repeat(201)),
    ] {
        app.get(&admin, &format!("/audit?{query}"))
            .await
            .expect_error(StatusCode::UNPROCESSABLE_ENTITY, "invalid");
    }

    let mut tx = app.db.begin().await.unwrap();
    for n in 0..=500 {
        let name = if n == 0 {
            "Needle"
        } else if n % 3 == 0 {
            "evenly"
        } else {
            "other"
        };
        infraplot::audit::record(
            &app.cipher,
            &mut tx,
            None,
            "update",
            "fixture",
            n,
            json!({"nested":[{"name":name}]}),
        )
        .await
        .unwrap();
    }
    tx.commit().await.unwrap();
    let original = page(&app, &admin, "entity=fixture").await;
    assert_eq!(original["entries"].as_array().unwrap().len(), 50);
    let older = page(&app, &admin, &format!("entity=fixture&before={}", original["next"])).await;
    assert_eq!(older["entries"][0]["entity_id"], "450");
    let single = page(&app, &admin, "entity=fixture&entity_id=4").await;
    assert_eq!(single["entries"].as_array().unwrap().len(), 1);
    let match_page = page(&app, &admin, "entity=fixture&q=NEEDLE").await;
    assert_eq!(match_page["entries"][0]["entity_id"], "0");
    assert_eq!(match_page["next"], Value::Null);
    assert_eq!(match_page["scan_limited"], false);
    assert_eq!(match_page["scanned_through"], Value::Null);

    let mut found = vec![];
    let mut cursor = String::new();
    loop {
        let result = page(&app, &admin, &format!("entity=fixture&q=evenly{cursor}")).await;
        for entry in result["entries"].as_array().unwrap() {
            found.push(entry["entity_id"].as_str().unwrap().parse::<i32>().unwrap());
        }
        if result["next"].is_null() {
            break;
        }
        cursor = format!("&before={}", result["next"]);
    }
    assert_eq!(found, (1..=500).rev().filter(|n| n % 3 == 0).collect::<Vec<_>>());
}

#[sqlx::test]
async fn audit_filters_and_local_midnight(db: PgPool) {
    let app = App::new(db, TwoFactorPolicy::Optional);
    let admin = app.admin().await;
    for (n, at) in [
        "2026-01-01T16:59:59Z",
        "2026-01-01T17:00:00Z",
        "2026-01-02T16:59:59.999999Z",
        "2026-01-02T17:00:00Z",
        "2026-01-02T00:00:00Z",
        "2026-01-02T00:00:00Z",
        "2026-01-02T00:00:00Z",
    ]
    .iter()
    .enumerate()
    {
        let id = 10000 + n as i64;
        let actor = if n == 6 { "other" } else { "Tester@example.org" };
        sqlx::query(
            "INSERT INTO audit_log (id,at,actor_email,action,entity,entity_id,detail)
             OVERRIDING SYSTEM VALUE VALUES ($1,$2::text::timestamptz,$3,$4,$5,$6,$7)",
        )
        .bind(id)
        .bind(at)
        .bind(app.cipher.encrypt_text(&format!("audit_log.actor_email:{id}"), actor).unwrap())
        .bind(if n == 4 { "create" } else { "update" })
        .bind(if n == 5 { "project" } else { "server" })
        .bind(n.to_string())
        .bind(app.cipher.encrypt_json(&format!("audit_log.detail:{id}"), &json!({})).unwrap())
        .execute(&app.db)
        .await
        .unwrap();
    }
    let result = page(
        &app,
        &admin,
        concat!(
            "action=update&entity=server&from=2026-01-02T00:00:00%2B07:00",
            "&to=2026-01-03T00:00:00%2B07:00&q=TESTER"
        ),
    )
    .await;
    assert_eq!(result["entries"].as_array().unwrap().len(), 2);
    assert_eq!(result["entries"][0]["entity_id"], "2");
    assert_eq!(result["entries"][1]["entity_id"], "1");
    for query in [
        "q=may+chu+tester&q_entities=%7B%22server%22%3A%22M%C3%A1y%20ch%E1%BB%A7%22%7D",
        "q=translated&q_actions=%7B%22update%22%3A%22translated%22%7D",
    ] {
        assert_eq!(
            page(&app, &admin, &format!("entity_id=2&{query}")).await["entries"][0]["id"],
            10002
        );
    }
}
