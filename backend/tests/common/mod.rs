//! Shared by the test files. Every test gets its own PostgreSQL database.
#![allow(dead_code)]

use axum::{
    Router,
    body::Body,
    http::{Request, StatusCode, header},
};
use http_body_util::BodyExt;
use infraplot::{AppState, TwoFactorPolicy, crypto::Cipher, router, users};
use serde_json::{Value, json};
use sqlx::PgPool;
use tower::ServiceExt;

pub const PASSWORD: &str = "Mat-khau-thu-2026";

pub struct App {
    pub router: Router,
    pub db: PgPool,
    pub cipher: Cipher,
}

pub struct Reply {
    pub status: StatusCode,
    pub body: Value,
    pub cookie: String,
}

impl Reply {
    pub fn expect(self, status: StatusCode) -> Value {
        assert_eq!(self.status, status, "{}", self.body);
        self.body
    }

    pub fn expect_error(self, status: StatusCode, code: &str) -> Value {
        let body = self.expect(status);
        assert_eq!(body["code"], code);
        body
    }
}

impl App {
    pub fn new(db: PgPool, require_two_factor: TwoFactorPolicy) -> Self {
        let cipher = Cipher::from_hex(&"07".repeat(32)).unwrap();
        let state = AppState {
            db: db.clone(),
            secure_cookies: true,
            trust_proxy: true,
            require_two_factor,
            cipher: cipher.clone(),
            backup: None,
        };
        Self { router: router(state), db, cipher }
    }

    pub async fn send(&self, request: Request<Body>) -> Reply {
        let response = self.router.clone().oneshot(request).await.unwrap();
        let status = response.status();
        let cookie = response
            .headers()
            .get(header::SET_COOKIE)
            .map(|value| value.to_str().unwrap().split(';').next().unwrap().to_owned())
            .unwrap_or_default();
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        let body = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        Reply { status, body, cookie }
    }

    pub async fn call(&self, cookie: &str, method: &str, path: &str, body: Value) -> Reply {
        let request = Request::builder()
            .method(method)
            .uri(format!("/api/v1{path}"))
            .header(header::COOKIE, cookie)
            .header(header::CONTENT_TYPE, "application/json")
            .body(if body.is_null() { Body::empty() } else { Body::from(body.to_string()) })
            .unwrap();
        self.send(request).await
    }

    pub async fn get(&self, cookie: &str, path: &str) -> Reply {
        self.call(cookie, "GET", path, Value::Null).await
    }

    pub async fn login(&self, username: &str, password: &str) -> Reply {
        let input = json!({ "username": username, "password": password });
        self.call("", "POST", "/auth/login", input).await
    }

    /// Signs in with a one-time password and replaces it. Returns the session cookie.
    pub async fn activate(&self, username: &str, one_time: &str) -> String {
        let reply = self.login(username, one_time).await;
        assert_eq!(reply.body["next_step"], "change_password", "{}", reply.body);
        let change = json!({ "current_password": one_time, "new_password": PASSWORD });
        self.call(&reply.cookie, "POST", "/auth/password", change)
            .await
            .expect(StatusCode::NO_CONTENT);
        reply.cookie
    }

    pub async fn admin(&self) -> String {
        infraplot::crypto_migrate::encrypt_existing_rows(&self.db, &self.cipher).await.unwrap();
        let password =
            users::create_first_admin(&self.cipher, &self.db, "Boss", "Boss@Example.com", "Boss")
                .await;
        self.activate("boss", &password.unwrap()).await
    }

    /// Creates an account whose username is the email before the "@". Returns its id and session cookie.
    pub async fn account(&self, admin: &str, email: &str, role: &str) -> (String, String) {
        // Since migration 0003 these test profiles are permission groups on user accounts.
        let (account_role, permissions): (&str, &[&str]) = match role {
            "superadmin" => ("superadmin", &[]),
            "project_admin" | "office_admin" => (role, &[]),
            "it" => (
                "user",
                &[
                    "projects.edit",
                    "servers.edit",
                    "maps.edit",
                    "networks.edit",
                    "assets.edit",
                    "reports.edit",
                ],
            ),
            "hr" => ("user", &["assets.edit", "reports.edit"]),
            "employee" | "project" | "user" => ("user", &[]),
            _ => panic!("Unknown test profile {role}"),
        };
        let username = email.split('@').next().unwrap();
        let input =
            json!({ "username": username, "email": email, "name": role, "role": account_role });
        let created = self.call(admin, "POST", "/users", input).await.expect(StatusCode::CREATED);
        if !permissions.is_empty() {
            let group = self
                .call(admin, "POST", "/groups", json!({"name":email,"permissions":permissions}))
                .await
                .expect(StatusCode::CREATED);
            self.call(
                admin,
                "PUT",
                &format!("/groups/{}/members", id(&group)),
                json!({"user_ids":[created["account"]["id"]]}),
            )
            .await
            .expect(StatusCode::NO_CONTENT);
        }
        let one_time = created["one_time_password"].as_str().unwrap();
        let cookie = self.activate(username, one_time).await;
        (created["account"]["id"].as_str().unwrap().to_owned(), cookie)
    }

    pub async fn project(&self, cookie: &str, code: &str) -> Value {
        let input = json!({ "code": code, "name": code, "description": "" });
        self.call(cookie, "POST", "/projects", input).await.expect(StatusCode::CREATED)
    }
}

pub fn id(value: &Value) -> &str {
    value["id"].as_str().unwrap()
}
