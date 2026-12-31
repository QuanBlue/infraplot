//! How completely each project's inventory is filled in: a to-do aid, not a rating of people.
//!
//! # Formula
//!
//! Every check that applies is one vote, passed or missing. Votes are grouped in three
//! sections: the project itself, its servers, and its domain, SSL and license records.
//! The score is the plain average of `passed / applicable` over the sections that have
//! at least one applicable vote, so a hundred servers cannot drown out a missing owner.
//! It is rounded to a whole percent, but only a project with nothing missing shows 100.
//! With nothing applicable there is no score at all.
//!
//! Marking a check "not applicable", for one record or the whole project, removes its votes.
use std::collections::{HashMap, HashSet};

use axum::{
    Json, Router,
    extract::{Path, State},
    http::StatusCode,
    routing::get,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use ts_rs::TS;
use uuid::Uuid;

use crate::{
    AppState, audit,
    auth::User,
    error::{ApiError, ApiResult, Body, text},
    projects,
};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/completeness", get(list))
        .route("/projects/{id}/completeness", get(read).put(mark))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, sqlx::Type, TS)]
#[serde(rename_all = "snake_case")]
#[sqlx(type_name = "text", rename_all = "snake_case")]
#[ts(export, export_to = "types.ts")]
pub enum CompletenessField {
    Owner,
    Bo,
    Map,
    Docs,
    Contacts,
    Ip,
    CloudNetwork,
    Os,
    Cpu,
    Ram,
    Disk,
    Ports,
    Expiry,
}
use CompletenessField as Field;

/// In the order the queries below return them.
const PROJECT: [Field; 5] = [Field::Owner, Field::Bo, Field::Map, Field::Docs, Field::Contacts];
const SERVER: [Field; 7] =
    [Field::Ip, Field::CloudNetwork, Field::Os, Field::Cpu, Field::Ram, Field::Disk, Field::Ports];

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "types.ts")]
pub enum CompletenessSection {
    Project,
    Servers,
    Domains,
}

impl Field {
    fn section(self) -> CompletenessSection {
        if PROJECT.contains(&self) {
            CompletenessSection::Project
        } else if SERVER.contains(&self) {
            CompletenessSection::Servers
        } else {
            CompletenessSection::Domains
        }
    }
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct CompletenessSummary {
    /// Percent, or null when nothing applies.
    score: Option<u8>,
    missing: u32,
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct CompletenessTotal {
    section: CompletenessSection,
    passed: u32,
    applicable: u32,
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct CompletenessGap {
    field: Field,
    /// The server or domain record. Null means the project itself.
    record: Option<Uuid>,
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct CompletenessMark {
    field: Field,
    /// Null means the whole project.
    record: Option<Uuid>,
    /// Empty for people who cannot edit the project.
    reason: String,
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct CompletenessReport {
    /// Percent, or null when nothing applies.
    score: Option<u8>,
    sections: Vec<CompletenessTotal>,
    missing: Vec<CompletenessGap>,
    marks: Vec<CompletenessMark>,
}

#[derive(Default)]
struct Checks {
    votes: Vec<(Field, Option<Uuid>, bool)>,
    marks: Vec<CompletenessMark>,
}

impl Checks {
    /// `None` is a check that does not apply to this record.
    fn add(&mut self, record: Option<Uuid>, fields: &[Field], values: &[Option<bool>]) {
        assert_eq!(fields.len(), values.len());
        self.votes.extend(
            fields
                .iter()
                .zip(values)
                .filter_map(|(&field, value)| Some((field, record, (*value)?))),
        );
    }

    /// Applies the formula at the top of this file.
    fn report(self) -> CompletenessReport {
        let skipped: HashSet<_> = self.marks.iter().map(|m| (m.field, m.record)).collect();
        let mut missing = Vec::new();
        let mut sections = [
            CompletenessSection::Project,
            CompletenessSection::Servers,
            CompletenessSection::Domains,
        ]
        .map(|section| CompletenessTotal { section, passed: 0, applicable: 0 });
        for (field, record, passed) in self.votes {
            if skipped.contains(&(field, None)) || skipped.contains(&(field, record)) {
                continue;
            }
            let total = &mut sections[field.section() as usize];
            total.applicable += 1;
            if passed {
                total.passed += 1;
            } else {
                missing.push(CompletenessGap { field, record });
            }
        }
        let sections: Vec<_> = sections.into_iter().filter(|s| s.applicable > 0).collect();
        let score = (!sections.is_empty()).then(|| {
            let sum: f64 =
                sections.iter().map(|s| f64::from(s.passed) / f64::from(s.applicable)).sum();
            let percent = (100. * sum / sections.len() as f64).round() as u8;
            if missing.is_empty() { percent } else { percent.min(99) }
        });
        CompletenessReport { score, sections, missing, marks: self.marks }
    }
}

/// Runs a fixed number of queries whatever the number of projects or servers.
async fn reports(
    state: &AppState,
    user: &User,
    only: Option<Uuid>,
) -> ApiResult<HashMap<Uuid, CompletenessReport>> {
    let mut tx = state.db.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        .execute(&mut *tx)
        .await?;
    let mut projects: HashMap<Uuid, Checks> = HashMap::new();
    // Restricted documents never count, not even for people who may read them. Otherwise
    // two people comparing scores, or one person's score moving, would reveal that one exists.
    let rows: Vec<(Uuid, Vec<Option<bool>>)> = sqlx::query_as(
        "SELECT p.id, ARRAY[
            p.owner_id IS NOT NULL,
            p.bo_id IS NOT NULL,
            EXISTS (SELECT FROM maps WHERE project_id = p.id AND NOT archived),
            -- An empty folder is not documentation.
            EXISTS (SELECT FROM project_docs d
                    WHERE d.project_id = p.id AND d.status = 'published' AND NOT d.restricted
                      AND (d.kind = 'markdown' OR EXISTS (SELECT FROM project_doc_files WHERE doc_id = d.id))),
            (SELECT bool_and(active) FROM contacts WHERE id IN
                (p.owner_id, p.bo_id, p.pm_id, p.app_bo_id, p.deploy_dev_id, p.project_dev_id))]
         FROM projects p
         WHERE NOT p.archived AND p.deleted_at IS NULL AND ($3::uuid IS NULL OR p.id = $3)
           AND ($1 OR p.id IN (SELECT project_id FROM project_members WHERE user_id = $2))",
    )
    .bind(user.sees_all_projects())
    .bind(user.id)
    .bind(only)
    .fetch_all(&mut *tx)
    .await?;
    for (id, values) in rows {
        projects.entry(id).or_default().add(None, &PROJECT, &values);
    }
    let ids: Vec<_> = projects.keys().copied().collect();

    let security_groups: Vec<(Uuid, Uuid, Value)> = sqlx::query_as(
        "SELECT project_id, id, rules FROM project_security_groups WHERE project_id = ANY($1)",
    )
    .bind(&ids)
    .fetch_all(&mut *tx)
    .await?;

    #[derive(sqlx::FromRow)]
    struct Server {
        project_id: Uuid,
        id: Uuid,
        os: String,
        cloud: bool,
        security_group_ids: Vec<Uuid>,
        has_vpc: bool,
        has_ip: bool,
        has_cpu: bool,
        has_ram: bool,
        has_disk: bool,
        has_ports: bool,
    }
    let servers: Vec<Server> = sqlx::query_as(
        "SELECT s.project_id, s.id, s.os, source.cloud, s.security_group_ids,
                s.vpc_id IS NOT NULL AS has_vpc,
                EXISTS (SELECT 1 FROM ip_addresses ip WHERE ip.server_id = s.id) AS has_ip,
                s.cpu IS NOT NULL AS has_cpu, s.ram_gb IS NOT NULL AS has_ram,
                s.disk_gb IS NOT NULL AS has_disk,
                EXISTS (SELECT 1 FROM server_ports port WHERE port.server_id = s.id) AS has_ports
         FROM servers s JOIN catalog source ON source.id = s.source_id
         WHERE s.project_id = ANY($1) AND s.status <> 'retired'
         ORDER BY s.created_at, s.id",
    )
    .bind(&ids)
    .fetch_all(&mut *tx)
    .await?;

    let domains: Vec<(Uuid, Uuid, bool)> = sqlx::query_as(
        "SELECT project_id, id, expires_on IS NOT NULL FROM domains
         WHERE kind <> 'domain' AND project_id = ANY($1) ORDER BY created_at, id",
    )
    .bind(&ids)
    .fetch_all(&mut *tx)
    .await?;
    // A retired server keeps its marks in case it comes back, but they are not listed.
    let rows: Vec<(Uuid, Uuid, Field, Option<Uuid>, String)> = sqlx::query_as(
        "SELECT m.project_id, m.id, m.field, coalesce(m.server_id, m.domain_id), m.reason
         FROM completeness_marks m LEFT JOIN servers s ON s.id = m.server_id
         LEFT JOIN domains d ON d.id = m.domain_id
         WHERE m.project_id = ANY($1) AND m.field <> 'review' AND s.status IS DISTINCT FROM 'retired'
           AND d.kind IS DISTINCT FROM 'domain'
         ORDER BY m.id",
    )
    .bind(&ids)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;

    // Whether each security group has any rule.
    let mut groups = HashMap::new();
    for (project, id, rules) in security_groups {
        let rules =
            state.cipher.decrypt_json(&format!("project_security_groups.rules:{id}"), &rules)?;
        groups.insert((project, id), rules.as_array().is_some_and(|rules| !rules.is_empty()));
    }

    for server in servers {
        let Some(checks) = projects.get_mut(&server.project_id) else { continue };
        let mut rules =
            server.security_group_ids.iter().filter_map(|&g| groups.get(&(server.project_id, g)));
        let has_group = rules.clone().next().is_some();
        let has_rules = rules.any(|&has_rules| has_rules);
        let os = state.cipher.decrypt_text(&format!("servers.os:{}", server.id), &server.os)?;
        let values = [
            Some(server.has_ip),
            server.cloud.then_some(server.has_vpc || has_group),
            Some(!os.trim().is_empty()),
            Some(server.has_cpu),
            Some(server.has_ram),
            Some(server.has_disk),
            Some(server.has_ports || has_rules),
        ];
        checks.add(Some(server.id), &SERVER, &values);
    }

    for (project, id, has_expiry) in domains {
        if let Some(checks) = projects.get_mut(&project) {
            checks.add(Some(id), &[Field::Expiry], &[Some(has_expiry)]);
        }
    }

    for (project, id, field, record, reason) in rows {
        // A reason is free text and may mention what only editors know, such as a restricted doc.
        let reason = if user.can_manage_project(project) {
            state.cipher.decrypt_text(&format!("completeness_marks.reason:{id}"), &reason)?
        } else {
            String::new()
        };
        if let Some(checks) = projects.get_mut(&project) {
            checks.marks.push(CompletenessMark { field, record, reason });
        }
    }
    Ok(projects.into_iter().map(|(id, checks)| (id, checks.report())).collect())
}

/// Scores of the active projects this person can see.
async fn list(
    user: User,
    State(state): State<AppState>,
) -> ApiResult<Json<HashMap<Uuid, CompletenessSummary>>> {
    let reports = reports(&state, &user, None).await?;
    Ok(Json(
        reports
            .into_iter()
            .map(|(id, r)| {
                (id, CompletenessSummary { score: r.score, missing: r.missing.len() as u32 })
            })
            .collect(),
    ))
}

async fn read(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<CompletenessReport>> {
    reports(&state, &user, Some(id)).await?.remove(&id).map(Json).ok_or(ApiError::NotFound)
}

#[derive(Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct CompletenessMarkInput {
    field: Field,
    /// Null means the whole project.
    record: Option<Uuid>,
    /// False takes the mark away again.
    not_applicable: bool,
    #[serde(default)]
    reason: String,
}

async fn mark(
    user: User,
    State(state): State<AppState>,
    Path(project): Path<Uuid>,
    Body(input): Body<CompletenessMarkInput>,
) -> ApiResult<StatusCode> {
    let reason = text("reason", &input.reason, 0, 500)?;
    let mut tx = state.db.begin().await?;
    projects::require_visible(&mut tx, &user, project).await?;
    if !user.can_manage_project(project) {
        return Err(ApiError::Forbidden);
    }
    let name: String = sqlx::query_scalar(
        "SELECT name FROM projects
         WHERE id = $1 AND NOT archived AND deleted_at IS NULL FOR UPDATE",
    )
    .bind(project)
    .fetch_one(&mut *tx)
    .await?;
    let name = state.cipher.decrypt_text(&format!("projects.name:{project}"), &name)?;

    let (mut server, mut domain, mut record_name) = (None, None, None);
    if let Some(id) = input.record {
        let (table, sql) = match input.field.section() {
            CompletenessSection::Servers => {
                server = Some(id);
                (
                    "servers",
                    "SELECT name FROM servers
                     WHERE id = $1 AND project_id = $2 AND status <> 'retired' FOR SHARE",
                )
            }
            CompletenessSection::Domains => {
                domain = Some(id);
                ("domains", "SELECT name FROM domains WHERE id = $1 AND project_id = $2 FOR SHARE")
            }
            CompletenessSection::Project => {
                return Err(ApiError::invalid("record", "Mục này thuộc về dự án."));
            }
        };
        let stored: String =
            sqlx::query_scalar(sql).bind(id).bind(project).fetch_one(&mut *tx).await?;
        record_name = Some(state.cipher.decrypt_text(&format!("{table}.name:{id}"), &stored)?);
    }

    let old: Option<(Uuid, String)> = sqlx::query_as(
        "DELETE FROM completeness_marks WHERE project_id = $1 AND field = $2
           AND server_id IS NOT DISTINCT FROM $3 AND domain_id IS NOT DISTINCT FROM $4
         RETURNING id, reason",
    )
    .bind(project)
    .bind(input.field)
    .bind(server)
    .bind(domain)
    .fetch_optional(&mut *tx)
    .await?;
    let old = old
        .map(|(id, reason)| {
            state.cipher.decrypt_text(&format!("completeness_marks.reason:{id}"), &reason)
        })
        .transpose()?;
    let new = input.not_applicable.then_some(reason);
    if old == new {
        // Nothing changes, so the delete above is rolled back.
        return Ok(StatusCode::NO_CONTENT);
    }
    if let Some(reason) = &new {
        let id = Uuid::now_v7();
        sqlx::query(
            "INSERT INTO completeness_marks (id, project_id, server_id, domain_id, field, reason)
             VALUES ($1, $2, $3, $4, $5, $6)",
        )
        .bind(id)
        .bind(project)
        .bind(server)
        .bind(domain)
        .bind(input.field)
        .bind(state.cipher.encrypt_text(&format!("completeness_marks.reason:{id}"), reason)?)
        .execute(&mut *tx)
        .await?;
    }
    let snapshot = |reason: Option<String>| {
        json!({
            "name": name,
            "record": input.record,
            "record_name": record_name,
            "not_applicable": reason.is_some().then_some(input.field),
            "reason": reason,
        })
    };
    let detail = json!({ "before": snapshot(old), "after": snapshot(new) });
    audit::record(&state.cipher, &mut tx, Some(&user), "update", "project", project, detail)
        .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mark(field: Field, record: Option<Uuid>) -> CompletenessMark {
        CompletenessMark { field, record, reason: String::new() }
    }

    fn score(votes: &[(Field, Option<Uuid>, bool)], marks: Vec<CompletenessMark>) -> Option<u8> {
        Checks { votes: votes.to_vec(), marks }.report().score
    }

    #[test]
    fn sections_weigh_the_same() {
        let mut votes = vec![(Field::Owner, None, false)];
        votes.extend((0..100).map(|_| (Field::Ip, Some(Uuid::now_v7()), true)));
        assert_eq!(score(&votes, vec![]), Some(50));
        votes.push((Field::Expiry, Some(Uuid::now_v7()), true));
        assert_eq!(score(&votes, vec![]), Some(67));
    }

    #[test]
    fn only_a_complete_project_reaches_100() {
        let mut votes: Vec<_> = (0..999).map(|_| (Field::Ip, Some(Uuid::now_v7()), true)).collect();
        assert_eq!(score(&votes, vec![]), Some(100));
        votes.push((Field::Ip, Some(Uuid::now_v7()), false));
        assert_eq!(score(&votes, vec![]), Some(99));
    }

    #[test]
    fn nothing_applicable_has_no_score() {
        let mut checks = Checks::default();
        checks.add(None, &[Field::Contacts], &[None]);
        let report = checks.report();
        assert_eq!(report.score, None);
        assert!(report.sections.is_empty() && report.missing.is_empty());
        assert_eq!(
            score(&[(Field::Owner, None, false)], vec![mark(Field::Owner, None)]),
            None,
            "marking the last check leaves nothing to score"
        );
    }

    #[test]
    fn marks_leave_the_denominator() {
        let (a, b) = (Uuid::now_v7(), Uuid::now_v7());
        let votes =
            [(Field::Os, Some(a), true), (Field::Ip, Some(a), false), (Field::Ip, Some(b), false)];
        assert_eq!(score(&votes, vec![]), Some(33));
        assert_eq!(score(&votes, vec![mark(Field::Ip, Some(a))]), Some(50));
        assert_eq!(score(&votes, vec![mark(Field::Ip, None)]), Some(100));
        let report = Checks { votes: votes.to_vec(), marks: vec![mark(Field::Ip, Some(a))] };
        let missing = report.report().missing;
        assert_eq!(missing.iter().map(|g| g.record).collect::<Vec<_>>(), [Some(b)]);
    }
}
