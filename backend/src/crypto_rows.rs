//! Canonical storage layout shared by CRUD, joined views, migration and key rotation.
use crate::{
    crypto::Cipher,
    error::{ApiError, ApiResult},
};
use serde::de::DeserializeOwned;
use serde_json::Value;

pub(crate) struct Layout {
    pub table: &'static str,
    pub keys: &'static [&'static str],
    pub text: &'static [&'static str],
    pub json: &'static [&'static str],
    pub indexes: &'static [&'static str],
}

pub(crate) const TABLES: &[Layout] = &[
    Layout {
        table: "completeness_marks",
        keys: &["id"],
        text: &["reason"],
        json: &[],
        indexes: &[],
    },
    Layout {
        table: "mailboxes",
        keys: &["id"],
        text: &["password"],
        json: &["config"],
        indexes: &[],
    },
    Layout {
        table: "mail_logs",
        keys: &["id"],
        text: &["recipient", "subject", "sender_email", "actor_name"],
        json: &[],
        indexes: &[],
    },
    Layout {
        table: "account_requests",
        keys: &["id"],
        text: &[],
        json: &["details"],
        indexes: &[],
    },
    Layout {
        table: "servers",
        keys: &["id"],
        text: &[
            "name",
            "vmid",
            "os",
            "services",
            "access",
            "note",
            "bandwidth",
            "vip_ip",
            "elastic_ip",
            "elastic_ip_id",
            "zone",
        ],
        json: &[],
        indexes: &["vmid"],
    },
    Layout {
        table: "server_disks",
        keys: &["id"],
        text: &["disk_id", "partition", "note"],
        json: &[],
        indexes: &[],
    },
    Layout {
        table: "server_services",
        keys: &["id"],
        text: &["name", "version", "port", "config_path", "note"],
        json: &[],
        indexes: &[],
    },
    Layout {
        table: "server_ports",
        keys: &["server_id", "port", "protocol"],
        text: &["service", "allowed_from"],
        json: &[],
        indexes: &[],
    },
    Layout {
        table: "server_dependencies",
        keys: &["server_id", "depends_on_id"],
        text: &["note"],
        json: &[],
        indexes: &[],
    },
    Layout {
        table: "project_server_groups",
        keys: &["id"],
        text: &["name", "note"],
        json: &[],
        indexes: &["name"],
    },
    Layout {
        table: "projects",
        keys: &["id"],
        text: &["code", "name", "description", "summary", "category", "icon_data"],
        json: &["links"],
        indexes: &["code"],
    },
    Layout {
        table: "project_vpcs",
        keys: &["id"],
        text: &["name", "provider", "region", "vpc_id", "cidr", "subnets", "note"],
        json: &[],
        indexes: &[],
    },
    Layout {
        table: "project_peerings",
        keys: &["id"],
        text: &["name", "local_vpc", "remote_vpc", "remote_cidr", "note"],
        json: &[],
        indexes: &[],
    },
    Layout {
        table: "project_security_groups",
        keys: &["id"],
        text: &["name", "sg_id", "vpc_name", "description"],
        json: &["rules"],
        indexes: &[],
    },
    Layout {
        table: "project_services",
        keys: &["id"],
        text: &["name", "external_id", "region", "endpoint", "public_ip", "note"],
        json: &["details"],
        indexes: &["name"],
    },
    Layout {
        table: "rule_exceptions",
        keys: &["id"],
        text: &["identity_key", "reason", "accepted_by"],
        json: &[],
        indexes: &["identity_key"],
    },
    Layout {
        table: "firewall_rules",
        keys: &["id"],
        text: &[
            "source",
            "destination",
            "port",
            "nat_public",
            "nat_private",
            "ticket",
            "requester",
            "note",
        ],
        json: &[],
        indexes: &[],
    },
    Layout {
        table: "domains",
        keys: &["id"],
        text: &["name", "target", "provider", "note"],
        json: &[],
        indexes: &[],
    },
    Layout {
        table: "tls_monitors",
        keys: &["id"],
        text: &["username", "password", "origin"],
        json: &["live", "config", "origin_cert"],
        indexes: &[],
    },
    Layout {
        table: "domain_files",
        keys: &["id"],
        text: &["name", "uploaded_by"],
        json: &["certificate"],
        indexes: &[],
    },
    Layout {
        table: "vulnerabilities",
        keys: &["id"],
        text: &[
            "title",
            "cvss_vector",
            "cve",
            "cwe",
            "owasp",
            "rule_id",
            "assessment",
            "affected_target",
            "description",
            "poc",
            "impact",
            "remediation",
        ],
        json: &[],
        indexes: &["fingerprint"],
    },
    Layout {
        table: "vulnerability_activities",
        keys: &["id"],
        text: &["actor_name", "body"],
        json: &["meta"],
        indexes: &[],
    },
    Layout {
        table: "attachments",
        keys: &["id"],
        text: &["name", "mime", "uploaded_by"],
        json: &[],
        indexes: &[],
    },
    Layout { table: "maps", keys: &["id"], text: &["name"], json: &[], indexes: &["name"] },
    Layout {
        table: "map_versions",
        keys: &["map_id", "version"],
        text: &["saved_by"],
        json: &["data"],
        indexes: &[],
    },
    Layout {
        table: "contacts",
        keys: &["id"],
        text: &["name", "email", "phone", "department", "employee_code", "avatar_mime"],
        json: &["avatar_crop"],
        indexes: &["name_email", "name", "email"],
    },
    Layout {
        table: "assets",
        keys: &["id"],
        text: &["tag", "model", "serial", "supplier", "note"],
        json: &[],
        indexes: &["tag", "serial"],
    },
    Layout {
        table: "asset_assignments",
        keys: &["id"],
        text: &["note", "assigned_by", "returned_by", "return_note"],
        json: &[],
        indexes: &[],
    },
    Layout {
        table: "networks",
        keys: &["id"],
        text: &["name", "note"],
        json: &[],
        indexes: &["name"],
    },
    Layout {
        table: "prefixes",
        keys: &["id"],
        text: &["name", "external_id", "note"],
        json: &[],
        indexes: &[],
    },
    Layout {
        table: "ip_addresses",
        keys: &["id"],
        text: &["mac", "external_id", "note"],
        json: &[],
        indexes: &[],
    },
    Layout {
        table: "internet_links",
        keys: &["id"],
        text: &["name", "provider", "public_ips", "bandwidth", "note"],
        json: &[],
        indexes: &["name"],
    },
    Layout {
        table: "alert_settings",
        keys: &["id"],
        text: &["smtp_host", "smtp_from", "smtp_to", "webhook_url"],
        json: &[],
        indexes: &[],
    },
    Layout {
        table: "secrets",
        keys: &["id"],
        text: &[
            "label",
            "username",
            "db_engine",
            "database_name",
            "host",
            "port",
            "file_name",
            "note",
            "passphrase",
        ],
        json: &[],
        indexes: &[],
    },
    Layout {
        table: "users",
        keys: &["id"],
        text: &["name", "avatar_mime"],
        json: &["avatar_crop"],
        indexes: &[],
    },
    Layout {
        table: "sessions",
        keys: &["id"],
        text: &["ip", "user_agent"],
        json: &[],
        indexes: &[],
    },
    Layout { table: "api_tokens", keys: &["id"], text: &["name"], json: &[], indexes: &[] },
    Layout {
        table: "report_templates",
        keys: &["id"],
        text: &["name"],
        json: &["definition"],
        indexes: &["name"],
    },
    Layout {
        table: "audit_log",
        keys: &["id"],
        text: &["actor_email"],
        json: &["detail"],
        indexes: &[],
    },
    Layout {
        table: "secret_access_log",
        keys: &["id"],
        text: &["label", "user_email", "ip"],
        json: &[],
        indexes: &[],
    },
    Layout {
        table: "inventories",
        keys: &["id"],
        text: &["name", "created_by"],
        json: &[],
        indexes: &[],
    },
    Layout {
        table: "inventory_items",
        keys: &["inventory_id", "asset_id"],
        text: &["note", "checked_by"],
        json: &[],
        indexes: &[],
    },
    Layout { table: "catalog", keys: &["id"], text: &["name"], json: &[], indexes: &["name"] },
    Layout {
        table: "permission_groups",
        keys: &["id"],
        text: &["name"],
        json: &[],
        indexes: &["name"],
    },
    Layout {
        table: "login_attempts",
        keys: &["id"],
        text: &["account", "ip"],
        json: &[],
        indexes: &["account", "ip"],
    },
    Layout {
        table: "project_docs",
        keys: &["id"],
        text: &["title", "category", "content", "created_by", "updated_by"],
        json: &["tags"],
        indexes: &[],
    },
    Layout {
        table: "project_doc_revisions",
        keys: &["id"],
        text: &["title", "category", "content", "summary", "edited_by"],
        json: &["tags"],
        indexes: &[],
    },
    Layout {
        table: "project_doc_files",
        keys: &["id"],
        text: &["name", "mime", "uploaded_by"],
        json: &[],
        indexes: &[],
    },
    Layout {
        table: "project_doc_file_versions",
        keys: &["id"],
        text: &["uploaded_by"],
        json: &[],
        indexes: &[],
    },
    Layout {
        table: "wikihub_settings",
        keys: &["id"],
        text: &["public_url", "api_url", "api_token", "site_name"],
        json: &[],
        indexes: &[],
    },
    Layout {
        table: "project_wikihub_links",
        keys: &["project_id"],
        text: &["space_key", "space_name", "root_page_id", "root_page_title", "updated_by"],
        json: &["pinned_pages"],
        indexes: &[],
    },
];

fn string(v: &Value) -> ApiResult<&str> {
    v.as_str().ok_or_else(|| ApiError::internal("expected a text field"))
}

pub(crate) fn layout(table: &str) -> &'static Layout {
    TABLES.iter().find(|l| l.table == table).expect("unknown encrypted table")
}

impl Layout {
    pub fn key(&self, row: &Value) -> ApiResult<String> {
        let mut keys = Vec::new();
        for k in self.keys {
            keys.push(match &row[k] {
                Value::Number(n) => n.to_string(),
                v => string(v)?.to_owned(),
            });
        }
        Ok(keys.join(":"))
    }

    pub fn index_values(&self, cipher: &Cipher, row: &Value) -> ApiResult<Value> {
        let mut values = serde_json::json!({});
        for &field in self.indexes {
            let value = if field == "fingerprint" {
                crate::vulnerabilities::fingerprint(
                    string(&row["rule_id"])?,
                    string(&row["title"])?,
                    string(&row["affected_target"])?,
                )
            } else if field == "name_email" {
                format!(
                    "{}\0{}",
                    string(&row["name"])?.to_lowercase(),
                    string(&row["email"])?.to_lowercase()
                )
            } else {
                string(&row[field])?.to_owned()
            };
            // jsonb_populate_record accepts PostgreSQL's hex bytea syntax.
            values[format!("{field}_bidx")] =
                if value.is_empty() && matches!(field, "vmid" | "serial") {
                    Value::Null
                } else {
                    Value::String(format!(
                        "\\x{}",
                        hex::encode(cipher.index(self.table, field, &value))
                    ))
                };
        }
        Ok(values)
    }
}

impl Cipher {
    pub(crate) fn index(&self, table: &str, field: &str, value: &str) -> Vec<u8> {
        let context = format!("{table}.{field}");
        let exact = matches!(table, "project_server_groups" | "login_attempts")
            || matches!(field, "vmid" | "name_email");
        if exact {
            self.blind_index(&context, value)
        } else {
            self.blind_index(&context, &value.to_lowercase())
        }
        .to_vec()
    }

    pub(crate) fn seal_record(
        &self,
        table: &str,
        id: uuid::Uuid,
        mut row: Value,
    ) -> ApiResult<Value> {
        let spec = layout(table);
        let indexes = spec.index_values(self, &row)?;
        for &field in spec.text {
            // Prefix edits intentionally omit cloud-only fields.
            if let Some(value) = row.get_mut(field) {
                *value = Value::String(
                    self.encrypt_text(&format!("{table}.{field}:{id}"), string(value)?)?,
                );
            }
        }
        for &field in spec.json {
            row[field] = self.encrypt_json(&format!("{table}.{field}:{id}"), &row[field])?;
        }
        row.as_object_mut().unwrap().extend(indexes.as_object().unwrap().clone());
        Ok(row)
    }

    /// View columns authenticate against the source row, including outer joins.
    pub(crate) fn open_record(&self, table: &str, mut row: Value) -> ApiResult<Value> {
        let spec = layout(table);
        let key = spec.key(&row)?;
        for &field in spec.text {
            if let Some(value) = row.get_mut(field).filter(|v| !v.is_null()) {
                *value = Value::String(
                    self.decrypt_text(&format!("{table}.{field}:{key}"), string(value)?)?,
                );
            }
        }
        for &field in spec.json {
            if let Some(value) = row.get_mut(field).filter(|v| !v.is_null()) {
                *value = self.decrypt_json(&format!("{table}.{field}:{key}"), value)?;
            }
        }
        row.as_object_mut().unwrap().retain(|k, _| !k.ends_with("_bidx"));
        let joins: &[(&str, &str, &str)] = match table {
            "projects" => &[
                ("owner", "contacts.name", "owner_id"),
                ("bo", "contacts.name", "bo_id"),
                ("pm", "contacts.name", "pm_id"),
                ("app_bo", "contacts.name", "app_bo_id"),
                ("deploy_dev", "contacts.name", "deploy_dev_id"),
                ("project_dev", "contacts.name", "project_dev_id"),
            ],
            "vulnerabilities" => &[
                ("project", "projects.code", "project_id"),
                ("project_name", "projects.name", "project_id"),
                ("assignee_user_name", "users.name", "assignee_user_id"),
                ("assignee_contact_name", "contacts.name", "assignee_contact_id"),
                ("reporter_name", "users.name", "reporter_user_id"),
                ("verified_by_name", "users.name", "verified_by"),
            ],
            "servers" => &[
                ("project_code", "projects.code", "project_id"),
                ("project", "projects.code", "project_id"),
                ("project_name", "projects.name", "project_id"),
                ("source", "catalog.name", "source_id"),
                ("role", "catalog.name", "role_id"),
                ("location", "catalog.name", "location_id"),
                ("owner", "contacts.name", "owner_id"),
                ("bo", "contacts.name", "bo_id"),
                ("vpc_name", "project_vpcs.name", "vpc_id"),
                ("server_group_name", "project_server_groups.name", "server_group_id"),
            ],
            "assets" => &[
                ("asset_type", "catalog.name", "type_id"),
                ("type", "catalog.name", "type_id"),
                ("location", "catalog.name", "location_id"),
                ("holder", "contacts.name", "holder_id"),
                ("department", "contacts.department", "holder_id"),
            ],
            "asset_assignments" => &[("contact", "contacts.name", "contact_id")],
            "inventory_items" => &[
                ("tag", "assets.tag", "asset_id"),
                ("model", "assets.model", "asset_id"),
                ("type", "catalog.name", "type_id"),
                ("holder", "contacts.name", "holder_id"),
                ("location", "catalog.name", "location_id"),
            ],
            "domains" | "firewall_rules" => &[
                ("project", "projects.code", "project_id"),
                ("project_name", "projects.name", "project_id"),
                ("server", "servers.name", "server_id"),
            ],
            "ip_addresses" => &[
                ("network", "networks.name", "network_id"),
                ("server", "servers.name", "server_id"),
                ("project", "projects.code", "project_id"),
                ("asset", "assets.tag", "asset_id"),
                ("contact", "contacts.name", "contact_id"),
                ("contact_code", "contacts.employee_code", "contact_id"),
                ("contact_department", "contacts.department", "contact_id"),
            ],
            "prefixes" => &[("vpc_name", "project_vpcs.name", "vpc_id")],
            _ => &[],
        };
        for &(field, source, id) in joins {
            if !row[field].is_null() {
                row[field] = Value::String(self.decrypt_text(
                    &format!("{source}:{}", string(&row[id])?),
                    string(&row[field])?,
                )?);
            }
        }
        Ok(row)
    }

    pub(crate) fn decode<T: DeserializeOwned>(&self, table: &str, row: Value) -> ApiResult<T> {
        let id = row["id"].as_str().and_then(|id| id.parse::<uuid::Uuid>().ok());
        let row = self.open_record(table, row).inspect_err(|_| {
            tracing::error!(table, record_id = ?id, "cannot decrypt record");
        })?;
        serde_json::from_value(row).map_err(|error| {
            tracing::error!(table, record_id = ?id, category = ?error.classify(), "cannot decode record");
            // A deserialization error may quote a decrypted value.
            ApiError::internal("invalid stored record")
        })
    }

    pub(crate) fn decode_all<T: DeserializeOwned>(
        &self,
        table: &str,
        rows: Vec<Value>,
    ) -> ApiResult<Vec<T>> {
        rows.into_iter().map(|row| self.decode(table, row)).collect()
    }
}
