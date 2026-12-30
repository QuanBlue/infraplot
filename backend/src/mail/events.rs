//! Transactional references only. Re-evaluate membership and contact links before delivery.
use super::*;
use chrono::NaiveDate;
use std::{collections::HashSet, time::Duration};

#[derive(sqlx::FromRow)]
struct Event {
    id: i64,
    kind: String,
    resource: Uuid,
    person: Option<Uuid>,
    deadline: Option<NaiveDate>,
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
    sqlx::query("WITH dates AS (SELECT (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS today),
        deadlines AS (
        SELECT 'domain' AS kind,id,expires_on AS due,(SELECT warn_days FROM alert_settings WHERE id=1) AS days
          FROM domains WHERE kind IN ('ssl','domain')
        UNION ALL SELECT 'warranty',id,warranty_until,(SELECT warn_days FROM alert_settings WHERE id=1)
          FROM assets WHERE status<>'retired'
        UNION ALL SELECT 'sla',id,CASE WHEN status='accepted_risk' THEN accepted_until ELSE due_date END,
          (SELECT warn_days FROM vulnerability_sla_settings WHERE id=1)
          FROM vulnerabilities WHERE status IN ('open','in_progress','reopened','accepted_risk'))
        INSERT INTO mail_events(kind,resource,deadline)
        SELECT kind || CASE WHEN due<=today THEN '_due' ELSE '_soon' END,id,due
        FROM deadlines CROSS JOIN dates WHERE due BETWEEN today-1 AND today+days
        ON CONFLICT DO NOTHING").execute(&state.db).await?;
    sqlx::query(
        "DELETE FROM mail_events WHERE finished AND (deadline IS NULL OR deadline<current_date-7)",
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
        "SELECT unnest(array_remove(ARRAY[owner_id,bo_id,app_bo_id,pm_id,deploy_dev_id],NULL))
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

async fn resolve(state: &AppState, e: &Event) -> ApiResult<Notice> {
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
        "domain_due" | "domain_soon" => {
            let Some((kind, name, pid)) = sqlx::query_as::<_, (String, String, Option<Uuid>)>(
                "SELECT d.kind,d.name,d.project_id FROM domains d
                 LEFT JOIN projects p ON p.id=d.project_id
                 WHERE d.id=$1 AND d.expires_on=$2 AND d.kind IN ('ssl','domain')
                   AND (p.id IS NULL OR p.deleted_at IS NULL)",
            )
            .bind(id)
            .bind(e.deadline)
            .fetch_optional(db)
            .await?
            else {
                return Ok(n);
            };
            let kind_label = if kind == "ssl" { "Chứng chỉ SSL" } else { "Tên miền" };
            n.title = match (kind.as_str(), e.kind.as_str()) {
                ("ssl", "domain_due") => "Chứng chỉ SSL hết hạn",
                ("ssl", _) => "Chứng chỉ SSL sắp hết hạn",
                (_, "domain_due") => "Tên miền hết hạn",
                _ => "Tên miền sắp hết hạn",
            };
            let domain_name = state.cipher.decrypt_text(&format!("domains.name:{id}"), &name)?;
            n.subject = format!("{} · {domain_name}", n.title);
            n.content = EmailContent {
                preheader: format!("{} · {domain_name}", n.title),
                title: n.title.into(),
                paragraphs: vec![
                    "Vui lòng kiểm tra và gia hạn kịp thời để tránh gián đoạn dịch vụ.".into(),
                ],
                rows: vec![Row::new("Loại", kind_label), Row::new("Tên miền / SSL", &domain_name)],
                footer: "Email nhắc hạn tự động từ InfraPlot.".into(),
                ..Default::default()
            };
            n.button = Some(("Xem Tên miền & SSL", "/domains".into()));
            if let Some(pid) = pid {
                n.users.extend(project_team(state, pid).await?);
            }
            if n.users.is_empty() {
                n.users.extend(sqlx::query_scalar::<_,Uuid>("SELECT id FROM users WHERE active AND role IN ('project_admin','superadmin')").fetch_all(db).await?);
            }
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
    let mut notice = resolve(state, e).await?;
    let recipients: Vec<_> = notice.users.iter().copied().collect();
    let batch_id = Uuid::now_v7();
    for (index, uid) in recipients.into_iter().enumerate() {
        if index > 0 {
            notice = resolve(state, e).await?;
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
            WHERE id=(SELECT id FROM mail_events WHERE NOT finished AND next_try<=now()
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
        if let Err(err) = tick(&state, scan).await {
            tracing::warn!(%err,"mail worker failed");
        }
    }
}
