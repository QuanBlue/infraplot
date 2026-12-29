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
    body: String,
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
        "SELECT unnest(array_remove(ARRAY[owner_id,bo_id,app_bo_id,pm_id],NULL))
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
            n.title = "Yêu cầu tài khoản mới";
            n.body =
                "Vào Người dùng → Hộp thư để kiểm tra yêu cầu cấp tài khoản hoặc đặt lại mật khẩu."
                    .into();
            n.users.extend(
                sqlx::query_scalar::<_, Uuid>(
                    "SELECT id FROM users WHERE active AND role<>'user' AND EXISTS
                (SELECT FROM account_requests WHERE id=$1 AND status='pending')",
                )
                .bind(id)
                .fetch_all(db)
                .await?,
            );
        }
        "project_role" | "project_removed" => {
            let role: Option<(String, String)> = sqlx::query_as(
                "SELECT p.name,m.role FROM project_members m JOIN projects p ON p.id=m.project_id
                 WHERE m.project_id=$1 AND m.user_id=$2",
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
                n.body = format!(
                    "Vai trò của bạn trong dự án {} hiện là {label}.",
                    state.cipher.decrypt_text(&format!("projects.name:{id}"), &name)?
                );
                n.users.extend(e.person);
            } else if e.kind == "project_removed" {
                // Membership no longer implies visibility. Notify current managers.
                let Some(name) =
                    sqlx::query_scalar::<_, String>("SELECT name FROM projects WHERE id=$1")
                        .bind(id)
                        .fetch_optional(db)
                        .await?
                else {
                    return Ok(n);
                };
                let name = state.cipher.decrypt_text(&format!("projects.name:{id}"), &name)?;
                n.body = format!("Một thành viên đã được gỡ khỏi dự án {name}.");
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
            n.body = format!("{} · {tag}", n.title);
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
                "SELECT kind,name,project_id FROM domains WHERE id=$1 AND expires_on=$2 AND kind IN ('ssl','domain')")
            .bind(id)
            .bind(e.deadline)
            .fetch_optional(db)
            .await?
            else {
                return Ok(n);
            };
            n.title = match (kind.as_str(), e.kind.as_str()) {
                ("ssl", "domain_due") => "Chứng chỉ SSL hết hạn",
                ("ssl", _) => "Chứng chỉ SSL sắp hết hạn",
                (_, "domain_due") => "Tên miền hết hạn",
                _ => "Tên miền sắp hết hạn",
            };
            n.body = format!(
                "{} · {}",
                n.title,
                state.cipher.decrypt_text(&format!("domains.name:{id}"), &name)?
            );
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
                "SELECT project_id,seq,assignee_user_id,assignee_contact_id,reporter_user_id,status FROM vulnerabilities
                 WHERE id=$1 AND ($2::date IS NULL OR (status IN ('open','in_progress','reopened') AND due_date=$2)
                 OR (status='accepted_risk' AND accepted_until=$2))")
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
            n.body = format!("{} · {code}-V-{seq:03}\nTrạng thái: {status}", n.title);
        }
        _ => return Err(ApiError::internal("unknown mail event")),
    }
    if let Some(date) = e.deadline {
        n.body.push_str(&format!("\nNgày hết hạn: {}", date.format("%d/%m/%Y")));
    }
    Ok(n)
}

async fn process(state: &AppState, e: &Event) -> ApiResult<bool> {
    let mut success = true;
    let mut notice = resolve(state, e).await?;
    let recipients: Vec<_> = notice.users.iter().copied().collect();
    for (index, uid) in recipients.into_iter().enumerate() {
        if index > 0 {
            notice = resolve(state, e).await?;
        }
        if !notice.users.contains(&uid) {
            continue;
        }
        let email: Option<String> = sqlx::query_scalar(
            "SELECT email FROM users WHERE id=$1 AND active AND NOT EXISTS
            (SELECT FROM mail_delivered WHERE event_id=$2 AND user_id=$1)",
        )
        .bind(uid)
        .bind(e.id)
        .fetch_optional(&state.db)
        .await?;
        let Some(to) = email else { continue };
        let Some(row) = sender(state, None).await? else { return Ok(false) };
        if send(state, &row, &to, &e.kind, notice.title, &notice.body).await.is_ok() {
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
