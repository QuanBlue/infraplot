//! Transactional references only. Re-evaluate membership and contact links before delivery.
use super::*;
use crate::monitor::notices::{self, DOWN, RECOVERED};
use chrono::NaiveDate;
use std::{
    collections::{HashMap, HashSet, hash_map::Entry},
    time::Duration,
};

#[derive(sqlx::FromRow)]
struct Event {
    id: i64,
    kind: String,
    resource: Uuid,
    person: Option<Uuid>,
    deadline: Option<NaiveDate>,
    notice_id: Option<Uuid>,
}

#[derive(Default)]
struct Notice {
    title: &'static str,
    subject: String,
    content: EmailContent,
    button: Option<(&'static str, String)>,
    users: HashSet<Uuid>,
}

async fn schedule(state: &AppState) -> ApiResult<()> {
    sqlx::query(
        "INSERT INTO mail_events(kind,resource,deadline)
        SELECT kind,resource,deadline FROM alert_deadlines ON CONFLICT DO NOTHING",
    )
    .execute(&state.db)
    .await?;
    sqlx::query(
        "DELETE FROM mail_events WHERE finished AND notice_id IS NULL
           AND (deadline IS NULL OR deadline<current_date-7)",
    )
    .execute(&state.db)
    .await?;
    // Certificate changes (3) go to the webhook and the in-app history only.
    sqlx::query(
        "INSERT INTO mail_events(kind,resource,notice_id)
        SELECT CASE kind WHEN 1 THEN 'tls_down' ELSE 'tls_recovered' END,id,id FROM tls_notices
        WHERE kind<3 AND occurred_at>now()-interval '24 hours' ON CONFLICT DO NOTHING",
    )
    .execute(&state.db)
    .await?;
    Ok(())
}

async fn linked(state: &AppState, ids: &[Uuid]) -> ApiResult<Vec<Uuid>> {
    if ids.is_empty() {
        return Ok(vec![]);
    }
    let rows: Vec<(Uuid, String)> =
        sqlx::query_as("SELECT id,email FROM contacts WHERE active AND id=ANY($1)")
            .bind(ids)
            .fetch_all(&state.db)
            .await?;
    let mut emails = Vec::new();
    for (id, mail) in rows {
        let addr = state.cipher.decrypt_text(&format!("contacts.email:{id}"), &mail)?;
        if !addr.is_empty() {
            emails.push(addr.trim().to_lowercase());
        }
    }
    Ok(sqlx::query_scalar("SELECT id FROM users WHERE active AND email=ANY($1)")
        .bind(emails)
        .fetch_all(&state.db)
        .await?)
}

async fn project_team(state: &AppState, pid: Uuid) -> ApiResult<Vec<Uuid>> {
    let ids: Vec<Uuid> = sqlx::query_scalar(
        "SELECT unnest(array_remove(ARRAY[owner_id,bo_id,app_bo_id,pm_id,deploy_dev_id,project_dev_id],NULL))
         FROM projects WHERE id=$1",
    )
    .bind(pid)
    .fetch_all(&state.db)
    .await?;
    let linked = linked(state, &ids).await?;
    Ok(sqlx::query_scalar("SELECT u.id FROM users u LEFT JOIN project_members m ON m.user_id=u.id AND m.project_id=$1
        WHERE u.active AND (m.role IN ('owner','infra_bo','app_bo') OR (u.id=ANY($2) AND
            (m.user_id IS NOT NULL OR u.role IN ('superadmin','project_admin') OR EXISTS
             (SELECT FROM permission_groups g JOIN permission_group_members gm ON gm.group_id=g.id
              WHERE gm.user_id=u.id AND g.permissions && ARRAY['projects.view','projects.edit']))))")
        .bind(pid).bind(linked).fetch_all(&state.db).await?)
}

/// The page that opens this one record.
pub(super) fn domain_path(id: Uuid) -> String {
    format!("/domains?open={id}")
}

/// Who hears about a domain: its project team, otherwise the administrators.
async fn domain_people(state: &AppState, project: Option<Uuid>) -> ApiResult<Vec<Uuid>> {
    if let Some(pid) = project {
        let team = project_team(state, pid).await?;
        if !team.is_empty() {
            return Ok(team);
        }
    }
    Ok(sqlx::query_scalar(
        "SELECT id FROM users WHERE active AND role IN ('project_admin','superadmin')",
    )
    .fetch_all(&state.db)
    .await?)
}

fn duration(seconds: i64) -> String {
    let (days, hours, minutes) = (seconds / 86400, seconds / 3600 % 24, seconds / 60 % 60);
    let parts: Vec<_> = [(days, "ngày"), (hours, "giờ"), (minutes, "phút")]
        .into_iter()
        .filter(|(n, _)| *n > 0)
        .map(|(n, unit)| format!("{n} {unit}"))
        .take(2)
        .collect();
    if parts.is_empty() { "dưới 1 phút".into() } else { parts.join(" ") }
}

/// Outages and recoveries. With `reader`, only the domains that person hears about.
async fn outage(state: &AppState, id: Uuid, reader: Option<Uuid>) -> ApiResult<Notice> {
    let mut n = Notice::default();
    let Some(notice) = notices::load(state, id).await? else { return Ok(n) };
    let mut people: HashMap<Option<Uuid>, Vec<Uuid>> = HashMap::new();
    for item in &notice.items {
        if let Entry::Vacant(slot) = people.entry(item.project) {
            slot.insert(domain_people(state, item.project).await?);
        }
    }
    n.users.extend(people.values().flatten());
    if notice.kind == RECOVERED {
        // Only for those who were told about the outage.
        let told: Vec<Uuid> = sqlx::query_scalar(
            "SELECT m.user_id FROM mail_delivered m JOIN mail_events e ON e.id=m.event_id WHERE e.notice_id=$1",
        )
        .bind(notice.down)
        .fetch_all(&state.db)
        .await?;
        n.users.retain(|uid| told.contains(uid));
    }
    let items: Vec<_> = notice
        .items
        .iter()
        .filter(|item| reader.is_none_or(|uid| people[&item.project].contains(&uid)))
        .collect();
    let Some(first) = items.first() else { return Ok(Notice::default()) };
    let zone = chrono::FixedOffset::east_opt(7 * 3600).unwrap();
    let time = |at: DateTime<Utc>| at.with_timezone(&zone).format("%H:%M %d/%m/%Y").to_string();
    let down = notice.kind == DOWN;
    n.title =
        if down { "Tên miền gặp sự cố" } else { "Tên miền đã hoạt động lại" };
    let mut paragraphs = vec![];
    let mut rows = vec![];
    if items.len() == 1 {
        n.subject = format!("{} · {}", n.title, first.name);
        let what = if first.tls { "SSL" } else { "trang web" };
        paragraphs.push(if down {
            format!("InfraPlot kiểm tra {what} liên tiếp đều không đạt.")
        } else {
            format!("Lần kiểm tra {what} mới nhất đã đạt.")
        });
        rows.push(Row::new("Tên miền", &first.name));
        rows.push(Row::new("Lý do", notices::reason(first.reason, first.status).1));
        rows.push(Row::new("Gặp sự cố từ", time(first.since)));
        if !down {
            rows.push(Row::new("Hoạt động lại lúc", time(first.occurred_at)));
            rows.push(Row::new("Thời gian gián đoạn", duration(first.seconds())));
        }
    } else {
        n.subject = format!("{} · {} tên miền", n.title, items.len());
        for item in items.iter().take(50) {
            let detail = if down {
                format!("{}, từ {}", notices::reason(item.reason, item.status).1, time(item.since))
            } else {
                format!("Gián đoạn {}, từ {}", duration(item.seconds()), time(item.since))
            };
            rows.push(Row::new(&item.name, detail));
        }
        if items.len() > 50 {
            rows.push(Row::new("Còn lại", format!("{} tên miền khác", items.len() - 50)));
        }
    }
    if down && notice.total > 1 {
        paragraphs.push(format!(
            "{} tên miền cùng gặp sự cố trong một lúc. Nguyên nhân có thể là mạng của máy chủ InfraPlot hoặc hạ tầng dùng chung, hãy kiểm tra trước.",
            notice.total
        ));
    }
    n.content = EmailContent {
        preheader: n.subject.clone(),
        title: n.title.into(),
        paragraphs,
        rows,
        footer: "Email tự động từ phần giám sát tên miền của InfraPlot.".into(),
        ..Default::default()
    };
    let path = match items[..] {
        [only] => domain_path(only.domain),
        _ => "/domains".into(),
    };
    n.button = Some(("Xem Tên miền & SSL", path));
    Ok(n)
}

async fn resolve(state: &AppState, e: &Event, reader: Option<Uuid>) -> ApiResult<Notice> {
    if let Some(id) = e.notice_id {
        return outage(state, id, reader).await;
    }
    let db = &state.db;
    let mut n = Notice::default();
    let id = e.resource;
    match e.kind.as_str() {
        "request" => {
            let row: Option<Value> = sqlx::query_scalar(
                "SELECT details FROM account_requests WHERE id=$1 AND status='pending'",
            )
            .bind(id)
            .fetch_optional(db)
            .await?;
            let Some(raw) = row else { return Ok(n) };
            let details =
                state.cipher.decrypt_json(&format!("account_requests.details:{id}"), &raw)?;
            let kind = details.get("kind").and_then(Value::as_str).unwrap_or("account");
            let req_name = details.get("name").and_then(Value::as_str).unwrap_or("");
            let req_username = details.get("username").and_then(Value::as_str).unwrap_or("");
            let req_email = details.get("email").and_then(Value::as_str).unwrap_or("");
            let req_message = details.get("message").and_then(Value::as_str).unwrap_or("");
            let (title, kind_label) = if kind == "password_reset" {
                ("Yêu cầu đặt lại mật khẩu", "Đặt lại mật khẩu")
            } else {
                ("Yêu cầu tài khoản mới", "Cấp tài khoản mới")
            };
            n.title = title;
            n.subject = if req_username.is_empty() {
                format!("{title} · {req_email}")
            } else {
                format!("{title} · @{req_username}")
            };
            let mut rows = vec![Row::new("Loại yêu cầu", kind_label)];
            if !req_name.is_empty() {
                rows.push(Row::new("Họ tên", req_name));
            }
            if !req_username.is_empty() {
                rows.push(Row::new("Tên đăng nhập", req_username));
            }
            if !req_email.is_empty() {
                rows.push(Row::mailto("Email", req_email));
            }
            n.content = EmailContent {
                preheader: format!("{title}: {req_username} ({req_email})"),
                title: title.into(),
                paragraphs: vec![
                    "Có yêu cầu mới đang chờ quản trị viên xét duyệt trong mục Người dùng → Hộp thư."
                        .into(),
                ],
                rows,
                quote_label: (!req_message.is_empty()).then(|| "Lời nhắn".into()),
                quote: (!req_message.is_empty()).then(|| req_message.into()),
                footer: "Email này được gửi tới các quản trị viên InfraPlot.".into(),
                ..Default::default()
            };
            n.button = Some(("Mở hộp thư duyệt yêu cầu", "/users".into()));
            n.users.extend(
                sqlx::query_scalar::<_, Uuid>("SELECT id FROM users WHERE active AND role<>'user'")
                    .fetch_all(db)
                    .await?,
            );
        }
        "project_role" | "project_removed" => {
            let role: Option<(String, String)> = sqlx::query_as(
                "SELECT p.name,m.role FROM project_members m JOIN projects p ON p.id=m.project_id
                 WHERE m.project_id=$1 AND m.user_id=$2 AND p.deleted_at IS NULL",
            )
            .bind(id)
            .bind(e.person)
            .fetch_optional(db)
            .await?;
            n.title = "Thay đổi quyền dự án";
            if let Some((name, role)) = role {
                if e.kind == "project_removed" {
                    return Ok(n);
                }
                let label = match role.as_str() {
                    "owner" => "Owner",
                    "app_bo" => "BO ứng dụng",
                    "infra_bo" => "BO hạ tầng",
                    _ => "Thành viên",
                };
                let project_name =
                    state.cipher.decrypt_text(&format!("projects.name:{id}"), &name)?;
                n.subject = format!("{} · {project_name}", n.title);
                n.content = EmailContent {
                    preheader: format!(
                        "Vai trò của bạn trong dự án {project_name} hiện là {label}."
                    ),
                    title: n.title.into(),
                    paragraphs: vec![
                        "Quyền truy cập dự án của bạn trên InfraPlot vừa được cập nhật.".into(),
                    ],
                    rows: vec![Row::new("Dự án", &project_name), Row::new("Vai trò mới", label)],
                    footer: "Email thông báo tự động từ hệ thống InfraPlot.".into(),
                    ..Default::default()
                };
                n.button = Some(("Mở dự án", format!("/projects/{id}")));
                n.users.extend(e.person);
            } else if e.kind == "project_removed" {
                // Membership no longer implies visibility. Notify current managers.
                let Some(name) = sqlx::query_scalar::<_, String>(
                    "SELECT name FROM projects WHERE id=$1 AND deleted_at IS NULL",
                )
                .bind(id)
                .fetch_optional(db)
                .await?
                else {
                    return Ok(n);
                };
                let project_name =
                    state.cipher.decrypt_text(&format!("projects.name:{id}"), &name)?;
                n.subject = format!("{} · {project_name}", n.title);
                n.content = EmailContent {
                    preheader: format!("Một thành viên đã được gỡ khỏi dự án {project_name}."),
                    title: n.title.into(),
                    paragraphs: vec![
                        "Danh sách thành viên của dự án trên InfraPlot vừa được thay đổi.".into(),
                    ],
                    rows: vec![
                        Row::new("Dự án", &project_name),
                        Row::new("Thay đổi", "Đã gỡ thành viên khỏi dự án"),
                    ],
                    footer: "Email thông báo tự động từ hệ thống InfraPlot.".into(),
                    ..Default::default()
                };
                n.button = Some(("Xem dự án", format!("/projects/{id}")));
                let managers:Vec<Uuid> = sqlx::query_scalar(
                    "SELECT u.id FROM users u WHERE u.active AND
                     (u.role IN ('superadmin','project_admin') OR EXISTS
                        (SELECT FROM project_members WHERE user_id=u.id AND project_id=$1 AND role='owner'))")
                    .bind(id).fetch_all(db).await?;
                n.users.extend(managers);
            }
        }
        "handover" | "returned" | "warranty_soon" | "warranty_due" => {
            type Asset = (String, Option<Uuid>, Option<NaiveDate>);
            let Some((tag, holder, warranty)) = sqlx::query_as::<_, Asset>(
                "SELECT tag,holder_id,warranty_until FROM assets WHERE id=$1 AND ($2::date IS NULL OR status<>'retired')")
            .bind(id)
            .bind(e.deadline)
            .fetch_optional(db)
            .await?
            else {
                return Ok(n);
            };
            if e.deadline.is_some() && warranty != e.deadline {
                return Ok(n);
            }
            if e.kind == "handover" && e.person != holder {
                return Ok(n);
            }
            let tag = state.cipher.decrypt_text(&format!("assets.tag:{id}"), &tag)?;
            n.title = match e.kind.as_str() {
                "handover" => "Bàn giao thiết bị",
                "returned" => "Thu hồi thiết bị",
                "warranty_due" => "Hết hạn bảo hành",
                _ => "Sắp hết bảo hành",
            };
            n.subject = format!("{} · {tag}", n.title);
            let intro = match e.kind.as_str() {
                "handover" => "Thiết bị văn phòng vừa được bàn giao trên InfraPlot.",
                "returned" => "Thiết bị văn phòng vừa được thu hồi trên InfraPlot.",
                "warranty_due" => "Thiết bị văn phòng đã đến hạn hết bảo hành.",
                _ => "Thiết bị văn phòng sắp hết hạn bảo hành.",
            };
            n.content = EmailContent {
                preheader: format!("{} · {tag}", n.title),
                title: n.title.into(),
                paragraphs: vec![intro.into()],
                rows: vec![Row::new("Mã thiết bị", &tag), Row::new("Sự kiện", n.title)],
                footer: "Email thông báo quản lý thiết bị văn phòng từ InfraPlot.".into(),
                ..Default::default()
            };
            n.button = Some(("Xem thiết bị", "/assets".into()));
            n.users.extend(
                sqlx::query_scalar::<_, Uuid>(
                    "SELECT id FROM users WHERE active AND role IN ('office_admin','superadmin')",
                )
                .fetch_all(db)
                .await?,
            );
            if e.kind != "returned"
                && let Some(contact) = holder
            {
                n.users.extend(linked(state, &[contact]).await?);
            }
            // On return, the previous holder no longer has My Devices access.
        }
        "domain_due" | "domain_soon" | "cert_due" | "cert_soon" => {
            // For a domain the certificate has its own date, apart from the registration.
            let cert = e.kind.starts_with("cert_");
            let Some((kind, name, pid)) = sqlx::query_as::<_, (String, String, Option<Uuid>)>(
                "SELECT kind,name,project_id FROM domain_rows WHERE id=$1 AND
                 CASE WHEN $3 THEN kind='domain' AND cert_until=$2
                      ELSE kind IN ('ssl','domain') AND expires_on=$2 END",
            )
            .bind(id)
            .bind(e.deadline)
            .bind(cert)
            .fetch_optional(db)
            .await?
            else {
                return Ok(n);
            };
            let kind_label = match (cert, kind.as_str()) {
                (true, _) => "Chứng chỉ TLS của tên miền",
                (_, "ssl") => "Chứng chỉ SSL",
                _ => "Tên miền",
            };
            n.title = match (cert, kind.as_str(), e.kind.ends_with("_due")) {
                (true, _, true) => "Chứng chỉ TLS hết hạn",
                (true, ..) => "Chứng chỉ TLS sắp hết hạn",
                (_, "ssl", true) => "Chứng chỉ SSL hết hạn",
                (_, "ssl", _) => "Chứng chỉ SSL sắp hết hạn",
                (.., true) => "Tên miền hết hạn",
                _ => "Tên miền sắp hết hạn",
            };
            let advice = if cert {
                "Vui lòng thay chứng chỉ TLS kịp thời. Đây không phải hạn đăng ký tên miền."
            } else {
                "Vui lòng kiểm tra và gia hạn kịp thời để tránh gián đoạn dịch vụ."
            };
            let domain_name = state.cipher.decrypt_text(&format!("domains.name:{id}"), &name)?;
            n.subject = format!("{} · {domain_name}", n.title);
            n.content = EmailContent {
                preheader: format!("{} · {domain_name}", n.title),
                title: n.title.into(),
                paragraphs: vec![advice.into()],
                rows: vec![Row::new("Loại", kind_label), Row::new("Tên miền / SSL", &domain_name)],
                footer: "Email nhắc hạn tự động từ InfraPlot.".into(),
                ..Default::default()
            };
            n.button = Some(("Xem Tên miền & SSL", domain_path(id)));
            n.users.extend(domain_people(state, pid).await?);
        }
        "vulnerability" | "comment" | "sla_due" | "sla_soon" => {
            type Finding = (Uuid, i32, Option<Uuid>, Option<Uuid>, Option<Uuid>, String);
            let Some((pid, seq, assignee, contact, reporter, status)) = sqlx::query_as::<_, Finding>(
                "SELECT v.project_id,v.seq,v.assignee_user_id,v.assignee_contact_id,v.reporter_user_id,v.status
                 FROM vulnerabilities v JOIN projects p ON p.id=v.project_id
                 WHERE v.id=$1 AND p.deleted_at IS NULL
                 AND ($2::date IS NULL OR (v.status IN ('open','in_progress','reopened') AND v.due_date=$2)
                 OR (v.status='accepted_risk' AND v.accepted_until=$2))")
            .bind(id)
            .bind(e.deadline)
            .fetch_optional(db)
            .await?
            else {
                return Ok(n);
            };
            let watchers: Vec<(Option<Uuid>, Option<Uuid>)> = sqlx::query_as(
                "SELECT user_id,contact_id FROM vulnerability_watchers WHERE vulnerability_id=$1",
            )
            .bind(id)
            .fetch_all(db)
            .await?;
            let mut contacts: Vec<_> = contact.into_iter().collect();
            n.users.extend(assignee);
            for (uid, cid) in watchers {
                n.users.extend(uid);
                contacts.extend(cid);
            }
            n.users.extend(linked(state, &contacts).await?);
            n.users.extend(project_team(state, pid).await?);
            if let Some(uid) = reporter {
                let visible: bool = sqlx::query_scalar("SELECT EXISTS(SELECT FROM users u WHERE id=$1 AND active AND
                   (role IN ('superadmin','project_admin') OR EXISTS(SELECT FROM project_members WHERE project_id=$2 AND user_id=u.id)
                    OR EXISTS(SELECT FROM permission_groups g JOIN permission_group_members gm ON gm.group_id=g.id
                     WHERE gm.user_id=u.id AND g.permissions && ARRAY['projects.view','projects.edit','vulnerabilities.view','vulnerabilities.edit'])))")
                    .bind(uid).bind(pid).fetch_one(db).await?;
                if visible {
                    n.users.insert(uid);
                }
            }
            n.title = match e.kind.as_str() {
                "comment" => "Bình luận mới về lỗ hổng",
                "sla_due" => "Lỗ hổng đến hạn xử lý",
                "sla_soon" => "Lỗ hổng sắp đến hạn",
                _ => "Cập nhật lỗ hổng",
            };
            let code: String = sqlx::query_scalar("SELECT code FROM projects WHERE id=$1")
                .bind(pid)
                .fetch_one(db)
                .await?;
            let code = state.cipher.decrypt_text(&format!("projects.code:{pid}"), &code)?;
            let vuln_code = format!("{code}-V-{seq:03}");
            n.subject = format!("{} · {vuln_code}", n.title);
            n.content = EmailContent {
                preheader: format!("{} · {vuln_code}", n.title),
                title: n.title.into(),
                paragraphs: vec![
                    "Có cập nhật liên quan đến lỗ hổng an toàn thông tin mà bạn đang theo dõi hoặc phụ trách."
                        .into(),
                ],
                rows: vec![
                    Row::new("Mã lỗ hổng", &vuln_code),
                    Row::new("Trạng thái", &status),
                ],
                footer: "Email thông báo ATTT tự động từ InfraPlot.".into(),
                ..Default::default()
            };
            n.button = Some(("Xem Lỗ hổng ATTT", "/vulnerabilities".into()));
        }
        _ => return Err(ApiError::internal("unknown mail event")),
    }
    if let Some(date) = e.deadline {
        n.content.rows.push(Row::new("Ngày hết hạn", date.format("%d/%m/%Y").to_string()));
    }
    Ok(n)
}

async fn process(state: &AppState, e: &Event) -> ApiResult<bool> {
    let mut success = true;
    let mut notice = resolve(state, e, None).await?;
    let recipients: Vec<_> = notice.users.iter().copied().collect();
    let batch_id = Uuid::now_v7();
    for (index, uid) in recipients.into_iter().enumerate() {
        if index > 0 || e.notice_id.is_some() {
            notice = resolve(state, e, Some(uid)).await?;
        }
        if !notice.users.contains(&uid) {
            continue;
        }
        let email: Option<String> = sqlx::query_scalar(
            "SELECT email FROM users WHERE id=$1 AND active AND receive_emails AND NOT EXISTS
            (SELECT FROM mail_delivered WHERE event_id=$2 AND user_id=$1)",
        )
        .bind(uid)
        .bind(e.id)
        .fetch_optional(&state.db)
        .await?;
        let Some(to) = email else { continue };
        let Some(row) = sender(state, None).await? else { return Ok(false) };
        let button = notice.button.as_ref().map(|(label, path)| (*label, path.as_str()));
        let subject =
            if notice.subject.is_empty() { notice.title } else { notice.subject.as_str() };
        if send(
            state,
            &row,
            &to,
            SendMeta {
                kind: &e.kind,
                subject,
                button_path: button,
                sig_title: "Hệ thống thông báo tự động",
                actor_name: None,
                batch_id: Some(batch_id),
            },
            notice.content.clone(),
        )
        .await
        .is_ok()
        {
            sqlx::query(
                "INSERT INTO mail_delivered(event_id,user_id) VALUES($1,$2) ON CONFLICT DO NOTHING",
            )
            .bind(e.id)
            .bind(uid)
            .execute(&state.db)
            .await?;
        } else {
            success = false;
        }
    }
    Ok(success)
}

async fn tick(state: &AppState, scan: bool) -> ApiResult<()> {
    if sender(state, None).await?.is_none() {
        return Ok(());
    }
    if scan {
        schedule(state).await?;
    }
    for _ in 0..50 {
        let event = sqlx::query_as::<_, Event>(
            "UPDATE mail_events SET attempts=attempts+1,next_try=now()+interval '15 minutes'
            WHERE id=(SELECT id FROM mail_events w WHERE NOT finished AND next_try<=now()
                AND NOT EXISTS (SELECT FROM tls_notices n JOIN mail_events d ON d.notice_id=n.down_id
                    WHERE n.id=w.notice_id AND NOT d.finished)
                ORDER BY id FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING *",
        )
        .fetch_optional(&state.db)
        .await?;
        let Some(e) = event else { break };
        let ok = process(state, &e).await.unwrap_or_else(|err| {
            tracing::warn!(%err,"mail event failed");
            false
        });
        sqlx::query("UPDATE mail_events SET finished=$2 OR attempts>=3,next_try=now()+interval '1 minute'*attempts WHERE id=$1")
            .bind(e.id).bind(ok).execute(&state.db).await?;
    }
    Ok(())
}

pub async fn run(state: AppState) {
    tokio::join!(run_mail(&state), super::webhooks::run(&state));
}

async fn run_mail(state: &AppState) {
    let mut timer = tokio::time::interval(Duration::from_secs(2));
    timer.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let mut next_scan = tokio::time::Instant::now();
    loop {
        timer.tick().await;
        let now = tokio::time::Instant::now();
        let scan = now >= next_scan;
        if scan {
            next_scan = now + Duration::from_secs(60);
        }
        if let Err(err) = tick(state, scan).await {
            tracing::warn!(%err,"mail worker failed");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        TwoFactorPolicy,
        common::{App, id},
        monitor::notices::fixture::{domain, event},
    };
    use sqlx::PgPool;

    #[test]
    fn durations() {
        for (seconds, text) in
            [(20, "dưới 1 phút"), (1080, "18 phút"), (3600, "1 giờ"), (100_000, "1 ngày 3 giờ")]
        {
            assert_eq!(duration(seconds), text);
        }
    }

    // The mailbox points to a blocked address, so every attempt is logged and nothing leaves the machine.
    #[sqlx::test]
    async fn certificate_reminders_and_outages(db: PgPool) {
        let app = App::new(db.clone(), TwoFactorPolicy::Optional);
        let state = AppState {
            db: db.clone(),
            secure_cookies: true,
            trust_proxy: false,
            require_two_factor: TwoFactorPolicy::Optional,
            cipher: app.cipher.clone(),
            backup: None,
        };
        let admin = app.admin().await;
        let boss = id(&app.get(&admin, "/auth/me").await.body["user"]).to_owned();
        app.call(&admin, "PUT", "/mail/boxes", json!({"user_id":boss,"enabled":true,"is_default":true,
            "password":"x","config":{"email":"office@example.org","display_name":"","host":"127.0.0.1","port":587,
            "security":"starttls","username":"u","site_url":""}})).await.expect(StatusCode::NO_CONTENT);
        let round = async || {
            schedule(&state).await?;
            // A virtual machine's clock may step back by a second. That must not make new rows wait.
            sqlx::query(
                "UPDATE mail_events SET next_try=next_try-interval '5 seconds' WHERE attempts=0",
            )
            .execute(&db)
            .await?;
            tick(&state, true).await
        };
        let mut owners = vec![];
        let mut projects = vec![];
        for code in ["ONE", "TWO"] {
            let (uid, _) =
                app.account(&admin, &format!("{}@example.org", code.to_lowercase()), "user").await;
            let project = app.project(&admin, code).await;
            app.call(
                &admin,
                "PUT",
                &format!("/projects/{}/members", id(&project)),
                json!({"members":[{"user_id":uid,"role":"owner"}]}),
            )
            .await
            .expect(StatusCode::NO_CONTENT);
            owners.push(uid.parse::<Uuid>().unwrap());
            projects.push(id(&project).parse::<Uuid>().unwrap());
        }
        for kind in ["domain", "ssl"] {
            let row = app.call(&admin, "POST", "/domains",
                json!({"kind":kind,"name":format!("{kind}.example.org"),"project_id":projects[0]}))
                .await.expect(StatusCode::CREATED);
            sqlx::query("INSERT INTO domain_files(id,domain_id,name,size,data,uploaded_by,parsed,cert_until)
                         VALUES(gen_random_uuid(),$1::text::uuid,'x',1,'x','x',true,current_date+5)")
                .bind(id(&row)).execute(&db).await.unwrap();
        }
        // The registration date of the domain record must not cause a reminder.
        sqlx::query("UPDATE domains SET expires_on=current_date+5")
            .execute(&db)
            .await
            .unwrap();
        for _ in 0..3 {
            round().await.unwrap();
        }
        let logs = async || {
            let rows = app.get(&admin, "/mail/logs").await.expect(StatusCode::OK);
            let mut rows: Vec<_> = rows
                .as_array()
                .unwrap()
                .iter()
                .filter(|l| !matches!(l["kind"].as_str(), Some("project_role" | "account_created")))
                .map(|l| {
                    (
                        l["kind"].as_str().unwrap().to_owned(),
                        l["recipient"].as_str().unwrap().to_owned(),
                        l["subject"].as_str().unwrap().to_owned(),
                    )
                })
                .collect();
            rows.sort();
            rows
        };
        let row = |kind: &str, subject: &str| {
            (kind.to_owned(), "one@example.org".to_owned(), subject.to_owned())
        };
        assert_eq!(
            logs().await,
            [
                row("cert_soon", "Chứng chỉ TLS sắp hết hạn · domain.example.org"),
                row("domain_soon", "Chứng chỉ SSL sắp hết hạn · ssl.example.org"),
            ]
        );

        let reminder: Event = sqlx::query_as("SELECT * FROM mail_events WHERE kind='cert_soon'")
            .fetch_one(&db)
            .await
            .unwrap();
        let link =
            async |e: &Event, reader| resolve(&state, e, reader).await.unwrap().button.unwrap().1;
        assert_eq!(link(&reminder, None).await, format!("/domains?open={}", reminder.resource));

        // Five outages in one project and one in the other: one message each, with only their own domains.
        let mut all = vec![];
        for i in 0..6 {
            let d =
                domain(&state, &format!("n{i}.example.org"), Some(projects[usize::from(i == 5)]))
                    .await;
            event(&db, d, 1, 30).await;
            all.push(d);
        }
        event(&db, all[0], 3, 30).await;
        notices::plan(&db).await.unwrap();
        schedule(&state).await.unwrap();
        let events = async || {
            sqlx::query_as::<_, Event>(
                "SELECT * FROM mail_events WHERE notice_id IS NOT NULL ORDER BY id",
            )
            .fetch_all(&db)
            .await
            .unwrap()
        };
        let queued = events().await;
        assert_eq!(queued.len(), 1, "certificate changes are not mailed");
        let everyone = resolve(&state, &queued[0], None).await.unwrap();
        assert_eq!(everyone.users, owners.iter().copied().collect());
        let first = resolve(&state, &queued[0], Some(owners[0])).await.unwrap();
        assert_eq!(first.subject, "Tên miền gặp sự cố · 5 tên miền");
        assert_eq!(first.content.rows.len(), 5);
        // The link follows what this reader is told about, not the whole message.
        assert_eq!(link(&queued[0], Some(owners[0])).await, "/domains");
        assert_eq!(link(&queued[0], Some(owners[1])).await, format!("/domains?open={}", all[5]));
        let second = resolve(&state, &queued[0], Some(owners[1])).await.unwrap();
        assert_eq!(second.subject, "Tên miền gặp sự cố · n5.example.org");
        assert_eq!(second.content.rows[1].value, "Không kết nối được tới máy chủ");
        assert!(second.content.paragraphs[1].starts_with("6 tên miền cùng gặp sự cố"));

        // The recovery waits for the outage message, then goes only to the person who received that.
        for &d in &all {
            event(&db, d, 2, 0).await;
        }
        notices::plan(&db).await.unwrap();
        round().await.unwrap();
        let sent = logs().await;
        assert_eq!(sent.iter().filter(|l| l.0 == "tls_down").count(), 2);
        assert!(!sent.iter().any(|l| l.0 == "tls_recovered"));
        sqlx::query("INSERT INTO mail_delivered VALUES($1,$2)")
            .bind(queued[0].id)
            .bind(owners[1])
            .execute(&db)
            .await
            .unwrap();
        sqlx::query("UPDATE mail_events SET finished=true WHERE id=$1")
            .bind(queued[0].id)
            .execute(&db)
            .await
            .unwrap();
        round().await.unwrap();
        let sent = logs().await;
        let up: Vec<_> = sent.iter().filter(|l| l.0 == "tls_recovered").collect();
        assert_eq!(up.len(), 1);
        assert_eq!(
            (up[0].1.as_str(), up[0].2.as_str()),
            ("two@example.org", "Tên miền đã hoạt động lại · n5.example.org")
        );
        assert_eq!(sent.iter().filter(|l| l.0 == "tls_down").count(), 2);
        let recovery = resolve(&state, &events().await[1], Some(owners[1])).await.unwrap();
        assert_eq!(recovery.content.rows.last().unwrap().value, "40 phút");

        // Finished messages stay recorded, so a later scan cannot send them again.
        sqlx::query("UPDATE mail_events SET finished=true").execute(&db).await.unwrap();
        schedule(&state).await.unwrap();
        assert!(events().await.iter().all(|e| e.notice_id.is_some()));
        assert_eq!(events().await.len(), 2);
        // Too old to be news.
        let late = domain(&state, "late.example.org", None).await;
        event(&db, late, 1, 25 * 60).await;
        notices::plan(&db).await.unwrap();
        schedule(&state).await.unwrap();
        assert_eq!(events().await.len(), 2);
    }
}
