//! Web and sign-in checks against servers in this process. Nothing leaves the machine.
use super::{
    settings,
    web::{
        HOSTS, Outcome, Scheme, SignIn, SignInFormat, SignInMode, Target, WebCheck, WebMethod,
        check,
    },
    work,
};
use crate::{
    AppState, TwoFactorPolicy,
    common::{App, id},
};
use axum::{
    Router,
    body::{Body, Bytes},
    extract::Request,
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Redirect, Response},
};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use sqlx::PgPool;
use std::{
    collections::HashMap,
    net::SocketAddr,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::net::TcpListener;
use uuid::Uuid;

const SECRET: &str = "s3cret+&=mật";

/// What arrived: "METHOD host path", its headers and its body.
type Log = Arc<Mutex<Vec<(String, HeaderMap, String)>>>;

struct Site {
    address: SocketAddr,
    log: Log,
}
impl Site {
    fn seen(&self) -> Vec<String> {
        self.log.lock().unwrap().iter().map(|(line, ..)| line.clone()).collect()
    }
    fn everything(&self) -> String {
        format!("{:?}", self.log.lock().unwrap())
    }
    fn posts(&self) -> usize {
        self.seen().iter().filter(|l| l.starts_with("POST")).count()
    }
}

fn page(status: u16, body: impl Into<Body>) -> Response {
    (StatusCode::from_u16(status).unwrap(), body.into()).into_response()
}

/// A small site. Its sign-in needs the token of the form and the cookie that came with it.
async fn answer(path: &str, headers: &HeaderMap, body: &str) -> Response {
    let get = |name| headers.get(name).and_then(|v| v.to_str().ok()).unwrap_or_default().to_owned();
    let cookie = get(header::COOKIE);
    let form: HashMap<String, String> =
        url::form_urlencoded::parse(body.as_bytes()).into_owned().collect();
    let good = |user: &str, pass: &str| {
        form.get(user).is_some_and(|v| v == "bot") && form.get(pass).is_some_and(|v| v == SECRET)
    };
    match path {
        "/" => page(200, "<h1>Xin chào</h1>"),
        "/down" => page(503, "secret-body"),
        "/loop" => Redirect::to("/loop").into_response(),
        "/five" | "/4" | "/3" | "/2" => {
            let n = if path == "/five" { 5 } else { path[1..].parse::<i32>().unwrap() };
            Redirect::to(&if n == 2 { "/".into() } else { format!("/{}", n - 1) }).into_response()
        }
        "/to-blocked" => Redirect::to("http://169.254.169.254/latest").into_response(),
        "/to-file" => Redirect::to("file:///etc/passwd").into_response(),
        "/to-other" => Redirect::to("http://other.test/landing").into_response(),
        "/keep-other" => Redirect::temporary("http://other.test/landing").into_response(),
        "/slow" => {
            tokio::time::sleep(Duration::from_secs(5)).await;
            page(200, "late")
        }
        "/endless" => {
            let chunk = Bytes::from(vec![b'x'; 64 * 1024]);
            page(
                200,
                Body::from_stream(futures_util::stream::repeat_with(move || {
                    Ok::<_, std::io::Error>(chunk.clone())
                })),
            )
        }
        "/late-word" => page(200, "x".repeat(600 * 1024) + "needle"),
        "/broken" => page(
            200,
            Body::from_stream(futures_util::stream::iter([
                Ok(Bytes::from("start")),
                Err(std::io::Error::other("cut")),
            ])),
        ),
        "/basic" => {
            let expected = data_encoding::BASE64.encode(format!("bot:{SECRET}").as_bytes());
            if get(header::AUTHORIZATION) == format!("Basic {expected}") {
                page(200, "Bảng điều khiển")
            } else {
                page(401, "no")
            }
        }
        "/login" => (
            [(header::SET_COOKIE, "pre=1; Path=/; HttpOnly")],
            "<form action=/search><input type=hidden name=other value=1></form>\
             <form method=post><input type=hidden name=_token value='a&amp;b'>\
             <input name=user><input type=password name=pass></form>",
        )
            .into_response(),
        "/session" => {
            let token =
                form.get("_token").is_some_and(|t| t == "a&b") && !form.contains_key("other");
            if !token || !cookie.contains("pre=1") || get(header::REFERER).is_empty() {
                page(419, "expired")
            } else if good("user", "pass") {
                ([(header::SET_COOKIE, "sid=ok; Path=/")], Redirect::to("/home")).into_response()
            } else {
                // Like many sites: a wrong password is a normal page.
                page(200, "Sai mật khẩu")
            }
        }
        "/home" if cookie.contains("sid=ok") => page(200, "Chào bot, Đăng xuất"),
        "/home" => Redirect::to("/login").into_response(),
        "/api/login" => match serde_json::from_str::<Value>(body) {
            Ok(v) if v == json!({"username":"bot","password":SECRET}) => {
                ([(header::SET_COOKIE, "sid=ok")], r#"{"ok":true}"#).into_response()
            }
            _ => page(401, r#"{"ok":false}"#),
        },
        _ => page(404, "?"),
    }
}

async fn serve() -> Site {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let log = Log::default();
    let seen = log.clone();
    let app = Router::new().fallback(move |request: Request| async move {
        let (head, body) = request.into_parts();
        let body = String::from_utf8(body.collect().await.unwrap().to_bytes().to_vec()).unwrap();
        let host = head.headers[header::HOST].to_str().unwrap().split(':').next().unwrap();
        let line = format!("{} {host} {}", head.method, head.uri);
        seen.lock().unwrap().push((line, head.headers.clone(), body.clone()));
        answer(head.uri.path(), &head.headers, &body).await
    });
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    Site { address, log }
}

fn hosts(site: &Site) -> HashMap<&'static str, SocketAddr> {
    HashMap::from([("site.test", site.address), ("other.test", site.address)])
}
fn plain(path: &str) -> WebCheck {
    WebCheck { scheme: Scheme::Http, path: Some(path.into()), timeout: 2, ..Default::default() }
}
fn login(edit: impl FnOnce(&mut SignIn)) -> WebCheck {
    let mut sign_in = SignIn {
        allow_plain: true,
        page: "/login".into(),
        submit: "/session".into(),
        user_field: "user".into(),
        password_field: "pass".into(),
        ..Default::default()
    };
    edit(&mut sign_in);
    WebCheck { login: Some(sign_in), ..plain("/") }
}
async fn run(site: &Site, web: WebCheck, password: Option<&str>) -> Outcome {
    let target = Target {
        host: "site.test",
        port: None,
        path: "/",
        allow_untrusted: false,
        web: &web,
        account: password.map(|p| ("bot", p)),
    };
    HOSTS.scope(hosts(site), check(&target)).await
}
fn result(outcome: &Outcome) -> (i16, Option<i16>) {
    (outcome.reason, outcome.status)
}

#[tokio::test]
async fn web_requests() {
    let site = serve().await;
    let with = |path: &str, keyword: &str| WebCheck { keyword: keyword.into(), ..plain(path) };
    let head = WebCheck { method: WebMethod::Head, ..plain("/") };
    let only_503 = WebCheck { status_min: 503, status_max: 503, ..plain("/down") };
    for (web, expected) in [
        (plain("/"), (0, None)),
        (head, (0, None)),
        (with("/", "Xin chào"), (0, None)),
        // The same words, typed with separate accents.
        (with("/", "Xin cha\u{300}o"), (0, None)),
        (with("/", "Tạm biệt"), (11, None)),
        (plain("/down"), (10, Some(503))),
        (only_503, (0, None)),
        (plain("/missing"), (10, Some(404))),
        (plain("/five"), (0, None)),
        (plain("/loop"), (13, None)),
        (plain("/to-blocked"), (9, None)),
        (plain("/to-file"), (14, None)),
        (with("/broken", "end"), (14, None)),
        // Neither an endless body nor a late word is read past the limit.
        (with("/endless", "y"), (11, None)),
        (with("/late-word", "needle"), (11, None)),
        (plain("/slow"), (6, None)),
    ] {
        let label = format!("{:?} {}", web.path, web.keyword);
        assert_eq!(result(&run(&site, web, None).await), expected, "{label}");
    }
    assert!(site.seen().contains(&"HEAD site.test /".to_owned()));
    // The record's own path is the default.
    let web = WebCheck { path: None, ..plain("") };
    let target = Target {
        host: "site.test",
        port: None,
        path: "/down",
        allow_untrusted: false,
        web: &web,
        account: None,
    };
    assert_eq!(HOSTS.scope(hosts(&site), check(&target)).await.reason, 10);
    // Loopback stays blocked unless a test names the host.
    assert_eq!(check(&Target { host: "127.0.0.1", ..target }).await.reason, 9);
}

#[tokio::test]
async fn sign_ins() {
    let site = serve().await;
    let basic = || WebCheck {
        login: Some(SignIn { mode: SignInMode::Basic, allow_plain: true, ..Default::default() }),
        ..plain("/basic")
    };
    let api = || {
        login(|l| {
            l.page.clear();
            l.submit = "/api/login".into();
            l.format = SignInFormat::Json;
            (l.user_field, l.password_field) = ("username".into(), "password".into());
            l.present = "true".into();
        })
    };
    let present = || login(|l| l.present = "Đăng xuất".into());
    let absent = || login(|l| l.absent = "Sai mật khẩu".into());
    let then = || login(|l| (l.then_path, l.then_keyword) = ("/home".into(), "Đăng xuất".into()));
    for (name, web) in [
        ("basic", basic as fn() -> WebCheck),
        ("json", api),
        ("text present", present),
        ("text absent", absent),
        ("second page", then),
    ] {
        assert_eq!(result(&run(&site, web(), Some(SECRET)).await), (0, None), "{name}");
        let wrong = run(&site, web(), Some("wrong")).await;
        assert_eq!(wrong.reason, 12, "{name}");
    }
    // Without the form's token the site refuses, which is no verdict about the password.
    let no_page = login(|l| {
        l.page.clear();
        l.present = "x".into();
    });
    assert_eq!(result(&run(&site, no_page, Some(SECRET)).await), (10, Some(419)));
}

#[tokio::test]
async fn the_password_stays_on_its_host() {
    let basic = |path: &str| WebCheck {
        login: Some(SignIn { mode: SignInMode::Basic, allow_plain: true, ..Default::default() }),
        ..plain(path)
    };
    let post = |to: &str| {
        login(|l| {
            l.page.clear();
            l.submit = to.into();
            l.present = "x".into();
        })
    };
    let encoded = data_encoding::BASE64.encode(format!("bot:{SECRET}").as_bytes());
    for (web, expected) in [
        (basic("/to-other"), 16),
        // 307 would repeat the POST with its body.
        (post("/keep-other"), 16),
        // After 303 the other host gets a plain GET without the password or cookies.
        (post("/to-other"), 10),
        (login(|l| (l.page, l.present) = ("/to-other".into(), "x".into())), 16),
    ] {
        let site = serve().await;
        assert_eq!(run(&site, web, Some(SECRET)).await.reason, expected);
        for (line, headers, body) in site.log.lock().unwrap().iter() {
            if line.contains("other.test") {
                let all = format!("{headers:?} {body}");
                assert!(
                    body.is_empty() && !all.contains(&encoded) && !all.contains("cookie"),
                    "{all}"
                );
            }
        }
    }
    // Plain HTTP needs consent, also when the check itself started there.
    let site = serve().await;
    let mut web = basic("/basic");
    web.login.as_mut().unwrap().allow_plain = false;
    assert_eq!(run(&site, web, Some(SECRET)).await.reason, 16);
    assert!(site.seen().is_empty());
}

/// An HTTPS site with its own certificate that answers everything with 200.
#[allow(deprecated)]
async fn secure_site(name: &str) -> (SocketAddr, Arc<Mutex<Vec<u8>>>) {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let generated = rcgen::generate_simple_self_signed(vec![name.to_owned()]).unwrap();
    let key = rustls::pki_types::PrivatePkcs8KeyDer::from(generated.signing_key.serialize_der());
    let config = rustls::ServerConfig::builder_with_provider(Arc::new(
        rustls::crypto::ring::default_provider(),
    ))
    .with_safe_default_protocol_versions()
    .unwrap()
    .with_no_client_auth()
    .with_single_cert(vec![generated.cert.der().clone()], key.into())
    .unwrap();
    let acceptor = tokio_rustls::TlsAcceptor::from(Arc::new(config));
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let received = Arc::new(Mutex::new(vec![]));
    let log = received.clone();
    tokio::spawn(async move {
        loop {
            let (stream, _) = listener.accept().await.unwrap();
            let Ok(mut tls) = acceptor.accept(stream).await else { continue };
            let mut data = vec![0; 4096];
            let n = tls.read(&mut data).await.unwrap_or(0);
            log.lock().unwrap().extend_from_slice(&data[..n]);
            let _ = tls.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok").await;
            let _ = tls.shutdown().await;
        }
    });
    (address, received)
}

#[tokio::test]
async fn https_checks_read_the_certificate_and_trust_it_before_the_password() {
    let (address, received) = secure_site("site.test").await;
    let basic = SignIn { mode: SignInMode::Basic, ..Default::default() };
    let web = WebCheck { login: Some(basic), timeout: 5, ..Default::default() };
    let target = |allow_untrusted| Target {
        host: "site.test",
        port: None,
        path: "",
        allow_untrusted,
        web: &web,
        account: Some(("bot", SECRET)),
    };
    let known = HashMap::from([("site.test", address)]);
    let refused = HOSTS.scope(known.clone(), check(&target(false))).await;
    assert_eq!(refused.reason, 4);
    assert!(refused.cert.is_some());
    assert!(received.lock().unwrap().is_empty(), "nothing is sent to an untrusted server");
    let accepted = HOSTS.scope(known, check(&target(true))).await;
    assert_eq!(accepted.reason, 4, "still says that the issuer is unknown");
    assert!(accepted.cert.is_some());
    assert!(
        String::from_utf8_lossy(&received.lock().unwrap())
            .to_lowercase()
            .contains("authorization: basic")
    );
}

struct World {
    app: App,
    state: AppState,
    admin: String,
    editor: String,
    viewer: String,
    path: String,
    domain: Uuid,
}
impl World {
    /// A domain in a project. The editor may edit domains but not reach their secrets.
    async fn new(db: PgPool) -> Self {
        let app = App::new(db.clone(), TwoFactorPolicy::Optional);
        let admin = app.admin().await;
        let project = app.project(&admin, "WEB").await;
        let (editor_id, editor) = app.account(&admin, "it@example.com", "it").await;
        let (viewer_id, viewer) = app.account(&admin, "viewer@example.com", "user").await;
        app.call(
            &admin,
            "PUT",
            &format!("/projects/{}/members", id(&project)),
            json!({"members":[
            {"user_id":editor_id,"role":"member"},{"user_id":viewer_id,"role":"member"}]}),
        )
        .await
        .expect(StatusCode::NO_CONTENT);
        let row = app
            .call(
                &admin,
                "POST",
                "/domains",
                json!({"kind":"domain","name":"site.test","project_id":id(&project)}),
            )
            .await
            .expect(StatusCode::CREATED);
        let state = AppState {
            db,
            cipher: app.cipher.clone(),
            secure_cookies: true,
            trust_proxy: false,
            require_two_factor: TwoFactorPolicy::Optional,
            backup: None,
        };
        let domain = id(&row).parse().unwrap();
        Self { app, state, admin, editor, viewer, path: format!("/domains/{}", id(&row)), domain }
    }
    async fn save(&self, who: &str, body: Value) -> crate::common::Reply {
        self.app.call(who, "PUT", &format!("{}/monitor", self.path), body).await
    }
    async fn info(&self, who: &str) -> Value {
        self.app.get(who, &format!("{}/monitor", self.path)).await.expect(StatusCode::OK)
    }
    async fn row(&self) -> Value {
        self.app.get(&self.admin, "/domains").await.expect(StatusCode::OK)[0].clone()
    }
    async fn edit(&self, who: &str, changes: Value) -> crate::common::Reply {
        let row = self.row().await;
        let mut body = json!({});
        for key in ["kind", "name", "project_id", "port", "path", "version"] {
            body[key] = row[key].clone();
        }
        body.as_object_mut().unwrap().extend(changes.as_object().unwrap().clone());
        self.app.call(who, "PATCH", &self.path, body).await
    }
    async fn actions(&self) -> Vec<String> {
        let log = self.app.get(&self.admin, "/audit").await.expect(StatusCode::OK);
        assert!(!log.to_string().contains("s3cret") && !log.to_string().contains("robot@"));
        let mut all: Vec<_> = log["entries"]
            .as_array()
            .unwrap()
            .iter()
            .map(|e| e["action"].as_str().unwrap().to_owned())
            .filter(|a| a.contains("monitor_login"))
            .collect();
        all.reverse();
        all
    }
    async fn make_due(&self) {
        sqlx::query("UPDATE tls_monitors SET next_check=now()-interval '1 second',last_login=last_login-interval '6 minutes'")
            .execute(&self.state.db).await.unwrap();
    }
}
fn settings(web: &WebCheck) -> Value {
    json!({"enabled":true,"paused":false,"interval_seconds":300,"threshold":1,"port":null,
        "allow_untrusted":false,"check_type":"login","web":web,"username":"robot@site","password":SECRET})
}

#[sqlx::test]
async fn sign_in_settings_are_checked(db: PgPool) {
    let w = World::new(db).await;
    let good = login(|l| l.absent = "Sai".into());
    let field = async |body: Value| {
        w.save(&w.admin, body).await.expect(StatusCode::UNPROCESSABLE_ENTITY)["field"].clone()
    };
    let with = |edit: fn(&mut SignIn)| {
        let mut web = good.clone();
        edit(web.login.as_mut().unwrap());
        settings(&web)
    };
    assert_eq!(field(with(|l| l.absent.clear())).await, "present");
    // A second page alone proves nothing: it may be answered by the sign-in page.
    assert_eq!(
        field(with(|l| {
            l.absent.clear();
            l.then_path = "/home".into()
        }))
        .await,
        "present"
    );
    assert_eq!(field(with(|l| l.allow_plain = false)).await, "allow_plain");
    for bad in ["//other.test/", "/\\other.test", "login", "/a b", "/a#b"] {
        let mut web = good.clone();
        web.login.as_mut().unwrap().submit = bad.into();
        assert_eq!(field(settings(&web)).await, "submit", "{bad}");
    }
    let mut body = settings(&good);
    body["interval_seconds"] = json!(299);
    assert_eq!(field(body).await, "interval_seconds");
    let mut body = settings(&good);
    body["password"] = json!("");
    assert_eq!(field(body).await, "password");
    let head = WebCheck { method: WebMethod::Head, keyword: "x".into(), ..plain("/") };
    assert_eq!(field(json!({"check_type":"http","web":head})).await, "keyword");
    for timeout in [0, 31] {
        let web = WebCheck { timeout, ..plain("/") };
        assert_eq!(field(json!({"check_type":"http","web":web})).await, "timeout");
    }
    w.save(&w.admin, settings(&good)).await.expect(StatusCode::OK);
}

#[sqlx::test]
async fn accounts_stay_secret_and_with_their_address(db: PgPool) {
    let w = World::new(db.clone()).await;
    let web = login(|l| l.absent = "Sai mật khẩu".into());
    let saved = w.save(&w.admin, settings(&web)).await.expect(StatusCode::OK);
    assert!(!saved.to_string().contains("s3cret") && !saved.to_string().contains("robot"));
    let raw: String = sqlx::query_scalar("SELECT to_jsonb(m)::text FROM tls_monitors m")
        .fetch_one(&db)
        .await
        .unwrap();
    assert!(
        !raw.contains("robot") && !raw.contains("s3cret") && !raw.contains("/session"),
        "{raw}"
    );

    let shown = w.info(&w.admin).await;
    assert_eq!((&shown["username"], &shown["login_set"]), (&json!("robot@site"), &json!(true)));
    assert_eq!(shown["web"]["login"]["submit"], "/session");
    assert!(shown.get("password").is_none() && !shown.to_string().contains("s3cret"));
    for who in [&w.editor, &w.viewer] {
        let shown = w.info(who).await;
        assert!(shown.get("username").is_none() && shown["web"]["login"].is_null());
        assert_eq!(shown["login_set"], true);
    }
    let export = Request::get("/api/v1/domains/export")
        .header(header::COOKIE, &w.admin)
        .body(Body::empty())
        .unwrap();
    assert_eq!(w.app.send(export).await.status, StatusCode::OK);
    assert!(!w.row().await.to_string().contains("robot"));

    // The editor may pause and slow it down, but not change what is sent, where or to whom.
    w.save(&w.editor, json!({"paused":true,"interval_seconds":600})).await.expect(StatusCode::OK);
    w.save(&w.editor, json!({"paused":false})).await.expect(StatusCode::OK);
    let mut elsewhere = web.clone();
    elsewhere.login.as_mut().unwrap().submit = "/echo".into();
    for change in [
        json!({"port":8080}),
        json!({"allow_untrusted":true}),
        json!({"check_type":"http"}),
        json!({"web":elsewhere}),
        json!({"username":"x"}),
        json!({"password":"x"}),
    ] {
        w.save(&w.editor, change.clone()).await.expect(StatusCode::FORBIDDEN);
        w.app
            .call(&w.editor, "POST", &format!("{}/monitor/test", w.path), change)
            .await
            .expect(StatusCode::FORBIDDEN);
    }
    w.app
        .call(&w.editor, "POST", &format!("{}/monitor/test", w.path), json!({}))
        .await
        .expect(StatusCode::FORBIDDEN);
    w.app
        .call(&w.editor, "POST", &format!("{}/monitor/resume", w.path), Value::Null)
        .await
        .expect(StatusCode::FORBIDDEN);
    for route in ["monitor/test", "monitor/resume"] {
        w.app
            .call(&w.viewer, "POST", &format!("{}/{route}", w.path), json!({}))
            .await
            .expect(StatusCode::FORBIDDEN);
    }
    w.save(&w.viewer, json!({"paused":true})).await.expect(StatusCode::FORBIDDEN);
    assert_eq!(w.info(&w.admin).await["login_set"], true);

    // Other edits of the record leave the account alone.
    w.edit(&w.editor, json!({"note":"hello"})).await.expect(StatusCode::OK);
    w.edit(&w.admin, json!({"path":"/app","port":8443})).await.expect(StatusCode::OK);
    assert_eq!(w.info(&w.admin).await["login_set"], true);
    assert_eq!(w.actions().await, ["set_monitor_login"]);

    // Anything that sends it elsewhere removes it and stops the check. A new host does so for everyone.
    let other = w.app.project(&w.admin, "TWO").await;
    for (who, change) in [
        (&w.editor, json!({"name":"other.test"})),
        (&w.editor, json!({"port":9999})),
        (&w.editor, json!({"path":"/collect"})),
        (&w.editor, json!({"project_id":null})),
        (&w.editor, json!({"kind":"ssl"})),
        (&w.admin, json!({"name":"third.test"})),
    ] {
        w.save(&w.admin, settings(&web)).await.expect(StatusCode::OK);
        w.edit(who, change.clone()).await.expect(StatusCode::OK);
        let info = w.info(&w.admin).await;
        assert_eq!(
            (&info["login_set"], &info["enabled"]),
            (&json!(false), &json!(false)),
            "{change}"
        );
        assert!(info["username"].is_null());
        assert_eq!(w.actions().await.last().unwrap(), "remove_monitor_login");
        // It cannot be switched on again without an account.
        w.save(&w.editor, json!({"enabled":true})).await.expect(StatusCode::UNPROCESSABLE_ENTITY);
        w.edit(&w.admin, json!({"kind":"domain","name":"site.test"})).await.expect(StatusCode::OK);
    }
    // Someone with access to both projects keeps it when moving the record.
    w.save(&w.admin, settings(&web)).await.expect(StatusCode::OK);
    w.edit(&w.admin, json!({"project_id":id(&other)})).await.expect(StatusCode::OK);
    assert_eq!(w.info(&w.admin).await["login_set"], true);

    // Key rotation carries the account and the settings along.
    let key = crate::crypto::Cipher::from_hex(&"08".repeat(32)).unwrap();
    crate::secrets::rotate_key(&db, &w.app.cipher, &key).await.unwrap();
    crate::secrets::rotate_key(&db, &key, &w.app.cipher).await.unwrap();
    assert_eq!(w.info(&w.admin).await["username"], "robot@site");
    // Leaving the sign-in type removes the account too.
    w.save(&w.admin, json!({"check_type":"tls"})).await.expect(StatusCode::OK);
    let left: i64 =
        sqlx::query_scalar("SELECT count(*) FROM tls_monitors WHERE password IS NOT NULL")
            .fetch_one(&db)
            .await
            .unwrap();
    assert_eq!(left, 0);
}

#[sqlx::test]
async fn a_rejected_sign_in_stops_after_three(db: PgPool) {
    let w = World::new(db.clone()).await;
    let site = serve().await;
    let web = login(|l| l.absent = "Sai mật khẩu".into());
    let mut body = settings(&web);
    (body["username"], body["password"], body["threshold"]) =
        (json!("bot"), json!("wrong"), json!(10));
    HOSTS
        .scope(hosts(&site), async {
            w.save(&w.admin, body).await.expect(StatusCode::OK);
            w.make_due().await;
            assert!(work(&w.state).await.unwrap());
            // Neither editing, asking nor waiting for the next turn repeats it within five minutes.
            w.save(&w.editor, json!({"paused":true})).await.expect(StatusCode::OK);
            w.save(&w.editor, json!({"paused":false})).await.expect(StatusCode::OK);
            w.app
                .call(&w.editor, "POST", &format!("{}/check", w.path), Value::Null)
                .await
                .expect(StatusCode::UNPROCESSABLE_ENTITY);
            sqlx::query("UPDATE tls_monitors SET next_check=now()-interval '1 second'")
                .execute(&db)
                .await
                .unwrap();
            assert!(!work(&w.state).await.unwrap());
            assert_eq!(site.posts(), 1);
            for _ in 0..2 {
                w.make_due().await;
                assert!(work(&w.state).await.unwrap());
            }
            // Down although the threshold is ten, with its own reason, and no fourth try.
            let info = w.info(&w.viewer).await;
            assert_eq!((&info["stopped"], &info["healthy"]), (&json!(true), &json!(false)));
            let row = w.row().await;
            assert_eq!(row["failure_reason"], 15);
            assert!(row["failing_since"].is_string());
            let reasons: Vec<_> = info["beats"]
                .as_array()
                .unwrap()
                .iter()
                .map(|b| b["reason"].as_i64().unwrap())
                .collect();
            assert_eq!(reasons, [15, 12, 12]);
            assert_eq!(info["events"][0]["reason"], 15);
            w.make_due().await;
            assert!(!work(&w.state).await.unwrap());
            w.app
                .call(&w.admin, "POST", &format!("{}/check", w.path), Value::Null)
                .await
                .expect(StatusCode::UNPROCESSABLE_ENTITY);
            // Off and on again is no way around it.
            w.save(&w.editor, json!({"enabled":false})).await.expect(StatusCode::OK);
            w.save(&w.editor, json!({"enabled":true})).await.expect(StatusCode::OK);
            w.make_due().await;
            assert!(!work(&w.state).await.unwrap());
            assert_eq!(site.posts(), 3);

            // A manual resume allows one more rejection.
            let resume = format!("{}/monitor/resume", w.path);
            w.app.call(&w.admin, "POST", &resume, Value::Null).await.expect(StatusCode::OK);
            w.app
                .call(&w.admin, "POST", &resume, Value::Null)
                .await
                .expect(StatusCode::UNPROCESSABLE_ENTITY);
            w.make_due().await;
            assert!(work(&w.state).await.unwrap());
            assert_eq!(w.info(&w.admin).await["stopped"], true);
            // A new password starts over, and a good sign-in clears the count.
            w.save(&w.admin, json!({"password":SECRET})).await.expect(StatusCode::OK);
            assert_eq!(w.info(&w.admin).await["stopped"], false);
            w.make_due().await;
            assert!(work(&w.state).await.unwrap());
            let info = w.info(&w.admin).await;
            assert_eq!((&info["healthy"], &info["beats"][0]["ok"]), (&json!(true), &json!(true)));
            assert_eq!(info["events"][0]["event"], 2);
            assert_eq!(
                w.actions().await,
                ["set_monitor_login", "resume_monitor_login", "change_monitor_login"]
            );
            let row = w.row().await;
            assert_eq!((&row["check_type"], &row["uptime"]), (&json!("login"), &json!(0.2)));
        })
        .await;
    // Notices carry the reason and nothing of the account.
    super::notices::plan(&db).await.unwrap();
    sqlx::query("UPDATE tls_events SET occurred_at=occurred_at-interval '5 minutes'")
        .execute(&db)
        .await
        .unwrap();
    super::notices::plan(&db).await.unwrap();
    let notice: Uuid =
        sqlx::query_scalar("SELECT id FROM tls_notices WHERE kind=1 ORDER BY occurred_at LIMIT 1")
            .fetch_one(&db)
            .await
            .unwrap();
    let sent = crate::mail::webhooks::notice_payload(&w.state, notice).await.unwrap().unwrap();
    assert_eq!(sent["records"][0]["reason"], "login_stopped");
    assert!(!sent.to_string().contains("s3cret") && !sent.to_string().contains("bot"));
}

#[sqlx::test]
async fn trying_settings_stores_nothing(db: PgPool) {
    let w = World::new(db.clone()).await;
    let site = serve().await;
    let test = async |who: &str, body: Value| {
        w.app.call(who, "POST", &format!("{}/monitor/test", w.path), body).await
    };
    let counts = async || {
        sqlx::query_as::<_, (i64, i64, i64)>(
            "SELECT (SELECT count(*) FROM tls_monitors),(SELECT count(*) FROM tls_heartbeats),
                    (SELECT count(*) FROM audit_log WHERE action LIKE '%monitor%')",
        )
        .fetch_one(&db)
        .await
        .unwrap()
    };
    HOSTS
        .scope(hosts(&site), async {
            let http = json!({"check_type":"http","web":plain("/down")});
            let reply = test(&w.editor, http.clone()).await.expect(StatusCode::OK);
            assert_eq!(
                (&reply["ok"], &reply["reason"], &reply["status"]),
                (&json!(false), &json!(10), &json!(503))
            );
            assert!(reply["latency"].is_number() && !reply.to_string().contains("secret-body"));
            test(&w.editor, http).await.expect(StatusCode::TOO_MANY_REQUESTS);
            assert_eq!(counts().await, (0, 0, 0));
        })
        .await;

    // A second domain, since each one is limited. The stored account is used when none is typed.
    let w = World {
        path: {
            let row = w
                .app
                .call(&w.admin, "POST", "/domains", json!({"kind":"domain","name":"other.test"}))
                .await
                .expect(StatusCode::CREATED);
            format!("/domains/{}", id(&row))
        },
        ..w
    };
    let mut body = settings(&login(|l| l.present = "Đăng xuất".into()));
    body["username"] = json!("bot");
    HOSTS
        .scope(hosts(&site), async {
            w.save(&w.admin, body).await.expect(StatusCode::OK);
            let before = counts().await;
            let post = async || {
                w.app.call(&w.admin, "POST", &format!("{}/monitor/test", w.path), json!({})).await
            };
            sqlx::query("UPDATE tls_monitors SET lease_until=now()+interval '1 minute'")
                .execute(&db)
                .await
                .unwrap();
            post().await.expect(StatusCode::TOO_MANY_REQUESTS);
            assert_eq!(site.posts(), 0, "never beside a running check");
            settings::forget_tries();
            sqlx::query("UPDATE tls_monitors SET lease_until=NULL").execute(&db).await.unwrap();
            assert_eq!(post().await.expect(StatusCode::OK)["ok"], true);
            assert_eq!(counts().await, before);
            let free: bool = sqlx::query_scalar(
                "SELECT lease IS NULL AND lease_until IS NULL FROM tls_monitors",
            )
            .fetch_one(&db)
            .await
            .unwrap();
            assert!(free);
        })
        .await;
}

#[sqlx::test]
async fn web_checks_run_on_schedule_and_tls_monitors_stay_as_they_were(db: PgPool) {
    let w = World::new(db.clone()).await;
    let site = serve().await;
    // A row as an older version wrote it.
    sqlx::query("INSERT INTO tls_monitors(id,enabled,interval_seconds,threshold,next_check) VALUES($1,true,60,1,now())")
        .bind(w.domain).execute(&db).await.unwrap();
    HOSTS.scope(hosts(&site), async {
        let old = w.info(&w.admin).await;
        assert_eq!((&old["check_type"], &old["web"], &old["login_set"]), (&json!("tls"), &Value::Null, &json!(false)));
        assert!(work(&w.state).await.unwrap());
        // The plain HTTP listener cannot shake hands, and no request reached it.
        assert_eq!(w.info(&w.admin).await["beats"][0]["reason"], 8);
        assert!(site.seen().is_empty(), "{}", site.everything());
        // A page from before the upgrade sends only the old fields.
        w.save(&w.editor, json!({"enabled":true,"paused":false,"interval_seconds":60,"threshold":1,"port":null,"allow_untrusted":false})).await.expect(StatusCode::OK);
        assert_eq!(w.info(&w.admin).await["check_type"], "tls");

        w.save(&w.editor, json!({"check_type":"http","web":plain("/down")})).await.expect(StatusCode::OK);
        assert_eq!(w.info(&w.admin).await["beats"], json!([]), "another endpoint starts a new history");
        w.make_due().await;
        assert!(work(&w.state).await.unwrap());
        w.save(&w.editor, json!({"web":plain("/")})).await.expect(StatusCode::OK);
        w.make_due().await;
        assert!(work(&w.state).await.unwrap());
        let info = w.info(&w.viewer).await;
        let beats: Vec<_> = info["beats"].as_array().unwrap().iter().map(|b| (b["ok"].clone(), b["reason"].clone(), b["status"].clone())).collect();
        assert_eq!(beats, [(json!(true), json!(0), Value::Null), (json!(false), json!(10), json!(503))]);
        assert_eq!(info["uptime"], json!([0.5, 0.5]));
        assert_eq!(info["average"], info["beats"][0]["latency"]);
        let failed: i64 = info["chart"].as_array().unwrap().iter().map(|c| c["failed"].as_i64().unwrap()).sum();
        assert_eq!(failed, 1);
        assert_eq!(w.row().await["uptime"], 0.5);
    }).await;
}

#[sqlx::test]
async fn behind_a_proxy_the_origin_certificate_counts(db: PgPool) {
    let w = World::new(db.clone()).await;
    let (edge, _) = secure_site("site.test").await;
    let (origin, received) = secure_site("site.test").await;
    let (stranger, _) = secure_site("stranger.test").await;
    let known = HashMap::from([("site.test", edge), ("10.9.9.9", origin), ("10.9.9.8", stranger)]);
    let source = async || w.row().await["cert_source"].clone();
    let check_again = async || {
        w.make_due().await;
        sqlx::query("UPDATE tls_monitors SET origin_checked_at=NULL").execute(&db).await.unwrap();
        assert!(work(&w.state).await.unwrap());
        w.info(&w.admin).await
    };
    HOSTS
        .scope(known, async {
            // Without a proxy the site itself shows the certificate that counts.
            w.edit(&w.admin, json!({"target":"10.9.9.9"})).await.expect(StatusCode::OK);
            w.save(&w.editor, json!({"enabled":true,"threshold":1})).await.expect(StatusCode::OK);
            let info = check_again().await;
            assert_eq!((source().await, &info["origin_cert"]), (json!("live"), &Value::Null));

            // The proxy's certificate never stands in for one that is not known.
            w.edit(&w.admin, json!({"target":"10.9.9.9","proxied":true}))
                .await
                .expect(StatusCode::OK);
            assert_eq!((source().await, w.row().await["cert_until"].clone()), (Value::Null, Value::Null));
            let info = check_again().await;
            assert_eq!(source().await, "origin");
            assert_eq!((&info["origin_place"], &info["origin_reason"]), (&json!("10.9.9.9:443"), &json!(0)));
            assert!(info["origin_cert"]["fingerprint"].is_string());
            assert_ne!(info["origin_cert"]["fingerprint"], info["live"]["fingerprint"]);
            assert!(received.lock().unwrap().is_empty(), "only the handshake reaches the origin");

            // A typed address replaces the target. A certificate for another site does not count,
            // and the proxy still decides whether the site is up.
            w.save(&w.editor, json!({"origin":"10.9.9.8","allow_untrusted":true})).await.expect(StatusCode::OK);
            assert_eq!(source().await, Value::Null, "the old reading belongs to the old address");
            let info = check_again().await;
            assert_eq!((&info["origin_reason"], &info["origin_cert"]), (&json!(3), &Value::Null));
            assert_eq!((source().await, &info["healthy"]), (Value::Null, &json!(true)));
            let stored: String = sqlx::query_scalar("SELECT origin FROM tls_monitors").fetch_one(&db).await.unwrap();
            assert!(!stored.contains("10.9.9.8"));

            settings::forget_tries();
            let tried = w.app.call(&w.editor, "POST", &format!("{}/monitor/test", w.path), json!({"origin":""})).await.expect(StatusCode::OK);
            assert_eq!(tried["origin"]["reason"], 0);
            assert!(tried["origin"]["certificate"]["not_after"].is_string());

            w.save(&w.editor, json!({"origin":"104.16.0.1"})).await.expect(StatusCode::UNPROCESSABLE_ENTITY);
            w.save(&w.editor, json!({"origin":""})).await.expect(StatusCode::OK);
            check_again().await;
            assert_eq!(source().await, "origin");
            // It is read once an hour, not with every check.
            w.make_due().await;
            sqlx::query("UPDATE tls_monitors SET origin_reason=42").execute(&db).await.unwrap();
            assert!(work(&w.state).await.unwrap());
            assert_eq!(w.info(&w.admin).await["origin_reason"], 42);

            // An old reading gives way to a file, and stays the last resort without one.
            sqlx::query("UPDATE tls_monitors SET origin_read_at=now()-interval '3 days'").execute(&db).await.unwrap();
            assert_eq!(source().await, "origin_stale");
            sqlx::query("INSERT INTO domain_files(id,domain_id,name,size,data,uploaded_by,parsed,cert_until) VALUES($1,$1,'x',1,'x','x',true,'2050-01-01')")
                .bind(w.domain).execute(&db).await.unwrap();
            let until: (String, String) = sqlx::query_as("SELECT cert_source,cert_until::text FROM domain_rows").fetch_one(&db).await.unwrap();
            assert_eq!(until, ("file".into(), "2050-01-01".into()));
        })
        .await;
}
