//! Parsers for security vulnerability imports: Excel (.xlsx/.xls), CSV, SARIF,
//! Nuclei (JSON/JSONL), Nessus (.nessus XML), Burp Suite (XML), and OpenVAS/Greenbone (XML).

use std::{collections::HashMap, io::Cursor};

use calamine::{Data, Reader as _, Sheets};
use chrono::{Days, NaiveDate};
use quick_xml::{
    Reader, XmlVersion,
    escape::{resolve_predefined_entity, unescape},
    events::{BytesStart, Event},
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "types.ts")]
pub enum ImportFormat {
    Auto,
    Excel,
    Csv,
    Sarif,
    Nuclei,
    Nessus,
    Burp,
    Openvas,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct ParsedFinding {
    pub title: String,
    /// Canonical lowercase severity: "critical" | "high" | "medium" | "low" | "info"
    pub severity: String,
    pub cvss_score: Option<f32>,
    pub cvss_vector: String,
    pub cve: String,
    pub cwe: String,
    pub owasp: String,
    /// Stable scanner rule / template / plugin ID (used for dedup fingerprint when present)
    pub rule_id: String,
    /// Detected source label: "excel" | "csv" | "sarif" | "nuclei" | "nessus" | "burp" | "openvas"
    pub source: String,
    pub assessment: String,
    pub affected_target: String,
    pub description: String,
    pub poc: String,
    pub impact: String,
    pub remediation: String,
    /// Optional assignee hint (email, username, or display name) from Excel/CSV
    pub assignee_hint: String,
    /// Optional due date string (YYYY-MM-DD) from Excel/CSV
    pub due_date: Option<String>,
    /// 1-based item/row number in the source file
    pub row_number: usize,
}

#[derive(Clone, Debug)]
pub struct ParseOutput {
    pub detected_format: ImportFormat,
    pub findings: Vec<ParsedFinding>,
    pub warnings: Vec<String>,
}

const MAX_INPUT: usize = 16 * 1024 * 1024;
const MAX_OUTPUT: usize = 32 * 1024 * 1024;
const MAX_FINDINGS: usize = 10_000;
const MAX_TEXT: usize = 16_000;
const MAX_POC: usize = 4_000;

pub fn parse_findings(
    format: ImportFormat,
    filename: &str,
    data: &[u8],
) -> Result<ParseOutput, String> {
    if data.len() > MAX_INPUT {
        return Err("Import file exceeds 16 MiB".into());
    }
    let data = data.strip_prefix(b"\xef\xbb\xbf").unwrap_or(data);
    let format = if format == ImportFormat::Auto { detect(filename, data)? } else { format };
    let mut parser = Parser {
        output: ParseOutput { detected_format: format, findings: vec![], warnings: vec![] },
        remaining: MAX_OUTPUT,
    };
    if format == ImportFormat::Excel {
        // Isolate failures inside the binary workbook decoder on corrupt files.
        std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| parser.excel(data)))
            .map_err(|_| "Corrupt workbook")??;
    } else {
        let text = utf8(data)?;
        match format {
            ImportFormat::Csv => parser.csv(text)?,
            ImportFormat::Sarif => parser.sarif(text)?,
            ImportFormat::Nuclei => parser.nuclei(text)?,
            ImportFormat::Nessus | ImportFormat::Burp | ImportFormat::Openvas => {
                parser.xml(text)?
            }
            _ => return Err("Unsupported import format".into()),
        }
    }
    Ok(parser.output)
}

fn utf8(data: &[u8]) -> Result<&str, String> {
    let text = std::str::from_utf8(data).map_err(|_| "Expected UTF-8 text")?;
    if text.trim().is_empty() || text.contains('\0') {
        return Err("Empty or binary import file".into());
    }
    Ok(text)
}

fn detect(filename: &str, data: &[u8]) -> Result<ImportFormat, String> {
    use ImportFormat::*;
    let ext = filename.rsplit_once('.').map_or(String::new(), |(_, s)| s.to_ascii_lowercase());
    if data.starts_with(b"PK\x03\x04")
        || data.starts_with(b"\xd0\xcf\x11\xe0")
        || matches!(ext.as_str(), "xlsx" | "xls" | "ods")
    {
        return Ok(Excel);
    }
    let text = utf8(data)?.trim_start();
    if text.starts_with(['{', '[']) {
        if (text.contains("\"$schema\"") && text.to_ascii_lowercase().contains("sarif"))
            || (text.contains("\"runs\"")
                && text.contains("\"version\"")
                && text.contains("\"2.1.0\""))
        {
            return Ok(Sarif);
        }
        if ["\"template-id\"", "\"templateID\"", "\"matched-at\""]
            .iter()
            .any(|key| text.contains(key))
        {
            return Ok(Nuclei);
        }
    }
    if text.starts_with('<') {
        if text.contains("<NessusClientData") || text.contains("<ReportHost") {
            return Ok(Nessus);
        }
        if text.contains("<issues")
            && (text.contains("burpVersion")
                || text.contains("<issue>")
                || text.contains("<issue/")
                || text.contains("<issue "))
        {
            return Ok(Burp);
        }
        if text.contains("<report") && (text.contains("<results") || text.contains("<nvt")) {
            return Ok(Openvas);
        }
    }
    Ok(match ext.as_str() {
        "sarif" => Sarif,
        "jsonl" | "ndjson" => Nuclei,
        "nessus" => Nessus,
        _ => Csv,
    })
}

fn clipped(s: &str, chars: usize) -> &str {
    if s.len() > chars
        && let Some((end, _)) = s.char_indices().nth(chars)
    {
        return &s[..end];
    }
    s
}

fn normalized(value: &str) -> String {
    value
        .chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .map(|c| match c {
            'à' | 'á' | 'ạ' | 'ả' | 'ã' | 'â' | 'ầ' | 'ấ' | 'ậ' | 'ẩ' | 'ẫ' | 'ă' | 'ằ' | 'ắ'
            | 'ặ' | 'ẳ' | 'ẵ' => 'a',
            'è' | 'é' | 'ẹ' | 'ẻ' | 'ẽ' | 'ê' | 'ề' | 'ế' | 'ệ' | 'ể' | 'ễ' => {
                'e'
            }
            'ì' | 'í' | 'ị' | 'ỉ' | 'ĩ' => 'i',
            'ò' | 'ó' | 'ọ' | 'ỏ' | 'õ' | 'ô' | 'ồ' | 'ố' | 'ộ' | 'ổ' | 'ỗ' | 'ơ' | 'ờ' | 'ớ'
            | 'ợ' | 'ở' | 'ỡ' => 'o',
            'ù' | 'ú' | 'ụ' | 'ủ' | 'ũ' | 'ư' | 'ừ' | 'ứ' | 'ự' | 'ử' | 'ữ' => {
                'u'
            }
            'ỳ' | 'ý' | 'ỵ' | 'ỷ' | 'ỹ' => 'y',
            'đ' => 'd',
            _ => c,
        })
        .collect()
}

fn severity(value: &str) -> Option<&'static str> {
    match normalized(value).as_str() {
        "critical" | "nghiemtrong" => Some("critical"),
        "high" | "cao" | "error" => Some("high"),
        "medium" | "moderate" | "trungbinh" | "warning" => Some("medium"),
        "low" | "thap" => Some("low"),
        "info" | "informational" | "information" | "note" | "none" | "log" | "thongtin" => {
            Some("info")
        }
        _ => None,
    }
}

fn score(value: &str) -> Option<f32> {
    value.trim().replace(',', ".").parse().ok().filter(|n| (0.0..=10.0).contains(n))
}

fn rating(score: f32) -> &'static str {
    if score >= 9.0 {
        "critical"
    } else if score >= 7.0 {
        "high"
    } else if score >= 4.0 {
        "medium"
    } else if score > 0.0 {
        "low"
    } else {
        "info"
    }
}

struct Parser {
    output: ParseOutput,
    remaining: usize,
}

impl Parser {
    fn warn(&mut self, row: usize, message: &str) {
        let warnings = &mut self.output.warnings;
        if warnings.len() < 100 {
            warnings.push(format!("Row {row}: {}", clipped(message, 256)));
        } else if warnings.len() == 100 {
            warnings.push("Additional import warnings omitted".into());
        }
    }

    fn push(&mut self, mut f: ParsedFinding) -> Result<(), String> {
        if f.title.trim().is_empty() {
            self.warn(f.row_number, "Skipped finding with no title");
            return Ok(());
        }
        if self.output.findings.len() >= MAX_FINDINGS {
            return Err(format!("Import exceeds {MAX_FINDINGS} findings"));
        }
        f.source = match self.output.detected_format {
            ImportFormat::Excel => "excel",
            ImportFormat::Csv => "csv",
            ImportFormat::Sarif => "sarif",
            ImportFormat::Nuclei => "nuclei",
            ImportFormat::Nessus => "nessus",
            ImportFormat::Burp => "burp",
            ImportFormat::Openvas => "openvas",
            ImportFormat::Auto => return Err("Unknown format".into()),
        }
        .into();
        f.severity = severity(&f.severity)
            .unwrap_or_else(|| {
                if !f.severity.is_empty() {
                    self.warn(f.row_number, "Unknown severity, using CVSS or info");
                }
                f.cvss_score.map_or("info", rating)
            })
            .into();
        for (value, limit) in [
            (&mut f.title, 1024),
            (&mut f.rule_id, 1024),
            (&mut f.cvss_vector, 1024),
            (&mut f.cve, 4096),
            (&mut f.cwe, 4096),
            (&mut f.owasp, 4096),
            (&mut f.assessment, 1024),
            (&mut f.assignee_hint, 512),
            (&mut f.affected_target, 4096),
            (&mut f.description, MAX_TEXT),
            (&mut f.impact, MAX_TEXT),
            (&mut f.remediation, MAX_TEXT),
            (&mut f.poc, MAX_POC),
        ] {
            // Decoded HTTP bodies and JSON escapes can contain NUL, which
            // PostgreSQL text columns cannot represent.
            if value.contains('\0') {
                *value = value.replace('\0', "�");
            }
            let len = clipped(value, limit).len();
            if len < value.len() {
                value.truncate(len);
                value.shrink_to_fit();
            }
            self.remaining =
                self.remaining.checked_sub(len).ok_or("Import exceeds 32 MiB of findings")?;
        }
        self.output.findings.push(f);
        Ok(())
    }
}

// Both spreadsheet formats use the same column mapping and validation.
fn column(name: &str) -> &'static str {
    match normalized(name).as_str() {
        "title" | "tieude" | "tenlohong" | "vulnerability" | "finding" | "name" => "title",
        "severity" | "mucdo" | "risk" | "ruiro" => "severity",
        "cvss" | "cvssscore" | "diemcvss" => "score",
        "cvssvector" | "vector" => "vector",
        "cve" | "cveid" => "cve",
        "cwe" | "cweid" => "cwe",
        "owasp" | "owaspcategory" => "owasp",
        "ruleid" => "rule",
        "assessment" | "dotdanhgia" | "source" | "nguon" | "campaign" => "assessment",
        "affectedtarget" | "target" | "endpoint" | "url" | "host" | "phamvianhhuong"
        | "taisananhhuong" => "target",
        "description" | "mota" | "chitiet" => "description",
        "poc" | "steps" | "reproduce" | "buoctaihien" | "bangchung" => "poc",
        "impact" | "anhhuong" | "tacdong" => "impact",
        "remediation" | "recommendation" | "fix" | "solution" | "khacphuc" | "huongdankhacphuc" => {
            "remediation"
        }
        "assignee" | "nguoixuly" | "nguoinhan" | "owner" | "pic" => "assignee",
        "duedate" | "deadline" | "hanxuly" => "due",
        _ => "",
    }
}

fn date(s: &str) -> Option<String> {
    for fmt in ["%Y-%m-%d", "%d/%m/%Y"] {
        if let Ok(day) = NaiveDate::parse_from_str(s, fmt)
            && day.format(fmt).to_string() == s
        {
            return Some(day.to_string());
        }
    }
    let serial: f64 = s.parse().ok()?;
    if !(1.0..2_958_466.0).contains(&serial) || serial.floor() == 60.0 {
        return None;
    }
    // Excel's 1900 calendar includes a fictitious leap day at serial 60.
    NaiveDate::from_ymd_opt(1899, 12, 31)?
        .checked_add_days(Days::new(serial as u64 - u64::from(serial > 60.0)))
        .map(|d| d.to_string())
}

fn excel_value(cell: &Data) -> String {
    match cell {
        Data::DateTime(d) if (0.0..2_958_466.0).contains(&d.as_f64()) => {
            let (y, m, d, ..) = d.to_ymd_hms_milli();
            format!("{y:04}-{m:02}-{d:02}")
        }
        Data::DateTimeIso(s) => s.split('T').next().unwrap_or_default().to_owned(),
        _ => cell.to_string(),
    }
}

impl Parser {
    fn table_row<'a>(
        &mut self,
        headers: &mut Vec<&'static str>,
        number: usize,
        cells: impl IntoIterator<Item = &'a str>,
    ) -> Result<(), String> {
        let cells = cells.into_iter().map(str::trim);
        if headers.is_empty() {
            let names: Vec<_> = cells.map(column).collect();
            if names.contains(&"title") {
                *headers = names;
            }
            return Ok(());
        }
        let mut f = ParsedFinding { row_number: number, ..Default::default() };
        let mut blank = true;
        for (i, value) in cells.enumerate() {
            if value.is_empty() {
                continue;
            }
            blank = false;
            match headers.get(i).copied().unwrap_or_default() {
                "title" => f.title = value.into(),
                "severity" => f.severity = value.into(),
                "score" => {
                    f.cvss_score = score(value);
                    if f.cvss_score.is_none() {
                        self.warn(number, "Ignored invalid CVSS score (expected 0–10)");
                    }
                }
                "vector" => f.cvss_vector = value.into(),
                "cve" => f.cve = value.into(),
                "cwe" => f.cwe = value.into(),
                "owasp" => f.owasp = value.into(),
                "rule" => f.rule_id = value.into(),
                "assessment" => f.assessment = value.into(),
                "target" => f.affected_target = value.into(),
                "description" => f.description = value.into(),
                "poc" => f.poc = value.into(),
                "impact" => f.impact = value.into(),
                "remediation" => f.remediation = value.into(),
                "assignee" => f.assignee_hint = value.into(),
                "due" => {
                    f.due_date = date(value);
                    if f.due_date.is_none() {
                        self.warn(number, "Ignored invalid due date");
                    }
                }
                _ => {}
            }
        }
        if blank { Ok(()) } else { self.push(f) }
    }

    fn csv(&mut self, text: &str) -> Result<(), String> {
        let text = text.replace("\r\n", "\n");
        let first = text.lines().find(|s| !s.trim().is_empty()).unwrap_or_default();
        let delimiter = (*b"\t;,")
            .into_iter()
            .max_by_key(|&c| first.matches(c as char).count())
            .unwrap_or(b',');
        let mut reader = csv::ReaderBuilder::new()
            .delimiter(delimiter)
            .has_headers(false)
            .flexible(true)
            .from_reader(text.as_bytes());
        let mut headers = vec![];
        for record in reader.records() {
            let record = record.map_err(|e| format!("Invalid CSV: {e}"))?;
            if record.len() > 16_384 {
                return Err("Too many CSV columns".into());
            }
            let number = record.position().map_or(1, |p| {
                // csv includes preceding empty lines in the record position.
                p.line() as usize
                    + text[p.byte() as usize..].bytes().take_while(|&b| b == b'\n').count()
            });
            if headers.is_empty() && record.iter().all(|s| s.trim().is_empty()) {
                continue;
            }
            if !headers.is_empty()
                && record.iter().skip(headers.len()).any(|s| !s.trim().is_empty())
            {
                self.warn(number, "Skipped CSV row with more fields than the header");
                continue;
            }
            self.table_row(&mut headers, number, record.iter())?;
            if headers.is_empty() {
                return Err("CSV is missing a title column".into());
            }
        }
        if headers.is_empty() {
            return Err("Missing CSV header".into());
        }
        Ok(())
    }

    fn excel(&mut self, data: &[u8]) -> Result<(), String> {
        const MAX_CELLS: usize = 1_000_000;
        let mut book = if data.starts_with(b"\xd0\xcf\x11\xe0") {
            let mut options = calamine::XlsOptions::default();
            options.max_cells = MAX_CELLS;
            Sheets::Xls(
                calamine::Xls::new_with_options(Cursor::new(data), options)
                    .map_err(|e| format!("Invalid XLS: {e}"))?,
            )
        } else {
            calamine::open_workbook_auto_from_rs(Cursor::new(data))
                .map_err(|e| format!("Invalid workbook: {e}"))?
        };
        let mut found_header = false;
        let mut cells_left = MAX_CELLS;
        let mut bytes_left = 64 * 1024 * 1024usize;
        for name in book.sheet_names() {
            let mut headers = vec![];
            if let Sheets::Xlsx(sheet) = &mut book {
                // Stream sparse sheets so a single far-away cell cannot allocate a huge rectangle.
                let mut reader = sheet.worksheet_cells_reader(&name).map_err(|e| e.to_string())?;
                let mut row = Vec::<String>::new();
                let mut number = 0;
                while let Some(cell) = reader.next_cell().map_err(|e| e.to_string())? {
                    let (r, c) = cell.get_position();
                    if number != r as usize + 1 {
                        self.table_row(&mut headers, number, row.iter().map(String::as_str))?;
                        row.clear();
                        number = r as usize + 1;
                    }
                    let col = c as usize;
                    if col >= 16_384 {
                        return Err("Invalid Excel column".into());
                    }
                    if row.len() <= col {
                        row.resize_with(col + 1, String::new);
                    }
                    cells_left = cells_left.checked_sub(1).ok_or("Too many spreadsheet cells")?;
                    row[col] = excel_value(&Data::from(cell.get_value().clone()));
                    bytes_left = bytes_left
                        .checked_sub(row[col].len())
                        .ok_or("Too much spreadsheet text")?;
                }
                self.table_row(&mut headers, number, row.iter().map(String::as_str))?;
            } else {
                let sheet = book.worksheet_range(&name).map_err(|e| e.to_string())?;
                cells_left = cells_left
                    .checked_sub(sheet.width().saturating_mul(sheet.height()))
                    .ok_or("Too many spreadsheet cells")?;
                let first = sheet.start().map_or(1, |(row, _)| row as usize + 1);
                for (i, cells) in sheet.rows().enumerate() {
                    let row: Vec<_> = cells.iter().map(excel_value).collect();
                    self.table_row(&mut headers, first + i, row.iter().map(String::as_str))?;
                }
            }
            found_header |= !headers.is_empty();
        }
        if !found_header {
            return Err("Workbook is missing a title column".into());
        }
        Ok(())
    }
}

fn string(value: &Value) -> &str {
    value.as_str().unwrap_or_default().trim()
}

fn first<'a>(values: &[&'a str]) -> &'a str {
    values.iter().copied().find(|s| !s.is_empty()).unwrap_or_default()
}

fn strings(value: &Value, separator: &str) -> String {
    match value.as_array() {
        Some(items) => {
            items.iter().map(string).filter(|s| !s.is_empty()).collect::<Vec<_>>().join(separator)
        }
        None => string(value).into(),
    }
}

fn json_score(value: &Value) -> Option<f32> {
    if let Some(n) = value.as_f64() {
        return (0.0..=10.0).contains(&n).then_some(n as f32);
    }
    score(string(value))
}

fn message(value: &Value) -> &str {
    first(&[string(&value["text"]), string(&value["markdown"]), string(value)])
}

fn append(to: &mut String, value: &str, separator: &str) {
    if value.is_empty() || to.len() >= MAX_TEXT * 4 {
        return;
    }
    if !to.is_empty() {
        to.push_str(separator);
    }
    to.push_str(clipped(value, MAX_TEXT));
}

// Scanner tags include forms like "external/cwe/cwe-079" and "CWE-79: ...".
fn classifications(f: &mut ParsedFinding, text: &str) {
    let upper = text.to_ascii_uppercase();
    for token in upper.split(|c: char| !c.is_ascii_alphanumeric() && c != '-') {
        if let Some(id) = token.strip_prefix("CWE-")
            && !id.is_empty()
            && id.bytes().all(|b| b.is_ascii_digit())
        {
            append(&mut f.cwe, token, ", ");
        }
        if let Some(id) = token.strip_prefix("CVE-")
            && id.contains('-')
            && id.bytes().all(|b| b.is_ascii_digit() || b == b'-')
        {
            append(&mut f.cve, token, ", ");
        }
    }
    if let Some(start) = upper.find("OWASP") {
        append(&mut f.owasp, clipped(text[start..].lines().next().unwrap_or_default(), 256), ", ");
    }
}

fn sarif_rule(rule: &Value) -> ParsedFinding {
    let properties = &rule["properties"];
    let mut f = ParsedFinding {
        rule_id: clipped(string(&rule["id"]), 1024).into(),
        title: clipped(first(&[message(&rule["shortDescription"]), string(&rule["name"])]), 1024)
            .into(),
        description: clipped(message(&rule["fullDescription"]), MAX_TEXT).into(),
        remediation: clipped(first(&[message(&rule["help"]), string(&rule["helpUri"])]), MAX_TEXT)
            .into(),
        cvss_score: json_score(&properties["security-severity"]),
        severity: clipped(string(&rule["defaultConfiguration"]["level"]), 64).into(),
        ..Default::default()
    };
    if let Some(tags) = properties["tags"].as_array() {
        for tag in tags {
            classifications(&mut f, string(tag));
        }
    }
    f
}

fn sarif_target(result: &Value) -> String {
    let mut target = String::new();
    if let Some(locations) = result["locations"].as_array() {
        for location in locations {
            let physical = &location["physicalLocation"];
            let uri = string(&physical["artifactLocation"]["uri"]);
            if !uri.is_empty() {
                append(&mut target, uri, ", ");
                if let Some(line) = physical["region"]["startLine"].as_u64() {
                    target.push_str(&format!(":{line}"));
                }
            } else if let Some(logical) = location["logicalLocations"].as_array() {
                for loc in logical {
                    append(
                        &mut target,
                        first(&[string(&loc["fullyQualifiedName"]), string(&loc["name"])]),
                        ", ",
                    );
                }
            }
            if target.len() >= 4096 {
                break;
            }
        }
    }
    target
}

impl Parser {
    fn sarif(&mut self, text: &str) -> Result<(), String> {
        let report: Value =
            serde_json::from_str(text).map_err(|e| format!("Invalid SARIF: {e}"))?;
        let runs = report["runs"].as_array().ok_or("SARIF is missing runs")?;
        let mut number = 0;
        for run in runs {
            let rules =
                run["tool"]["driver"]["rules"].as_array().map(Vec::as_slice).unwrap_or_default();
            let by_id: HashMap<_, _> = rules
                .iter()
                .enumerate()
                .map(|(i, r)| (string(&r["id"]), i))
                .filter(|(id, _)| !id.is_empty())
                .collect();
            // Cache only rules used by results. Many results may point to a single rule.
            let mut cache = HashMap::new();
            let Some(results) = run["results"].as_array() else {
                if !run["results"].is_null() {
                    return Err("Expected a SARIF results array".into());
                }
                continue;
            };
            for result in results {
                number += 1;
                let id = first(&[string(&result["ruleId"]), string(&result["rule"]["id"])]);
                let index = by_id
                    .get(id)
                    .copied()
                    .or_else(|| usize::try_from(result["ruleIndex"].as_u64()?).ok());
                let mut f = if let Some(i) = index
                    && let Some(rule) = rules.get(i)
                {
                    cache.entry(i).or_insert_with(|| sarif_rule(rule)).clone()
                } else {
                    ParsedFinding::default()
                };
                if !id.is_empty() {
                    f.rule_id = id.into();
                }
                let msg = message(&result["message"]);
                if f.title.is_empty() {
                    f.title = first(&[msg, &f.rule_id]).into();
                }
                if !msg.is_empty() && msg != f.description {
                    append(&mut f.description, msg, "\n\n");
                }
                f.cvss_score =
                    json_score(&result["properties"]["security-severity"]).or(f.cvss_score);
                f.severity = match f.cvss_score {
                    Some(n) => rating(n),
                    None => first(&[string(&result["level"]), &f.severity, "warning"]),
                }
                .into();
                f.affected_target = sarif_target(result);
                f.row_number = number;
                self.push(f)?;
            }
        }
        Ok(())
    }

    fn nuclei(&mut self, text: &str) -> Result<(), String> {
        if text.trim_start().starts_with('[') {
            let items: Vec<Value> =
                serde_json::from_str(text).map_err(|e| format!("Invalid Nuclei array: {e}"))?;
            for (i, item) in items.iter().enumerate() {
                self.nuclei_item(item, i + 1)?;
            }
        } else if let Ok(item) = serde_json::from_str::<Value>(text) {
            self.nuclei_item(&item, 1)?;
        } else {
            let mut decoded = false;
            for (i, line) in text.lines().enumerate() {
                if line.trim().is_empty() {
                    continue;
                }
                match serde_json::from_str::<Value>(line) {
                    Ok(item) => {
                        decoded = true;
                        self.nuclei_item(&item, i + 1)?;
                    }
                    Err(e) => self.warn(i + 1, &format!("Skipped invalid JSON: {e}")),
                }
            }
            if !decoded {
                return Err("No valid Nuclei JSON records".into());
            }
        }
        Ok(())
    }

    fn nuclei_item(&mut self, item: &Value, row_number: usize) -> Result<(), String> {
        let info = &item["info"];
        let class = &info["classification"];
        let rule = first(&[string(&item["template-id"]), string(&item["templateID"])]);
        let mut poc = string(&item["curl-command"]).to_owned();
        append(&mut poc, &strings(&item["extracted-results"], "\n"), "\n");
        append(&mut poc, string(&item["matcher-name"]), "\n");
        self.push(ParsedFinding {
            row_number,
            rule_id: rule.into(),
            title: first(&[string(&info["name"]), rule]).into(),
            severity: string(&info["severity"]).into(),
            description: string(&info["description"]).into(),
            remediation: string(&info["remediation"]).into(),
            cve: strings(&class["cve-id"], ", "),
            cwe: strings(&class["cwe-id"], ", "),
            cvss_score: json_score(&class["cvss-score"]),
            cvss_vector: string(&class["cvss-metrics"]).into(),
            affected_target: first(&[
                string(&item["matched-at"]),
                string(&item["host"]),
                string(&item["url"]),
            ])
            .into(),
            poc,
            ..Default::default()
        })
    }
}

// Keep only one scanner record in memory. Direct text is separate from child
// elements, e.g. Greenbone's <host> address can be followed by <hostname>.
#[derive(Default)]
struct Element {
    name: String,
    attrs: HashMap<String, String>,
    text: String,
    children: Vec<Element>,
}

impl Element {
    fn start(tag: &BytesStart<'_>) -> Result<Self, String> {
        let mut el = Self { name: tag.local_name().into_inner().into(), ..Default::default() };
        for attr in tag.attributes() {
            let attr = attr.map_err(|e| format!("Invalid XML attribute: {e}"))?;
            if el.attrs.len() >= 128 {
                return Err("Too many XML attributes".into());
            }
            let value =
                attr.normalized_value(XmlVersion::Implicit1_0).map_err(|e| e.to_string())?;
            el.attrs.insert(attr.key.0.to_owned(), value.into_owned());
        }
        Ok(el)
    }

    fn attr(&self, name: &str) -> &str {
        self.attrs.get(name).map_or("", |s| s.trim())
    }

    fn children_named<'a>(&'a self, name: &'a str) -> impl Iterator<Item = &'a Element> {
        self.children.iter().filter(move |el| el.name == name)
    }

    fn child(&self, name: &str) -> Option<&Element> {
        self.children.iter().find(|el| el.name == name)
    }

    fn value(&self, name: &str) -> &str {
        self.child(name).map_or("", |el| el.text.trim())
    }

    fn list(&self, name: &str) -> String {
        let mut out = String::new();
        for el in self.children_named(name) {
            append(&mut out, el.text.trim(), ", ");
        }
        out
    }
}

impl Parser {
    fn xml(&mut self, text: &str) -> Result<(), String> {
        use ImportFormat::*;
        let format = self.output.detected_format;
        let (container, item) = match format {
            Nessus => ("ReportHost", "ReportItem"),
            Burp => ("issues", "issue"),
            Openvas => ("results", "result"),
            _ => return Err("Unknown XML format".into()),
        };
        let mut reader = Reader::from_str(text);
        reader.config_mut().expand_empty_elements = true;
        let mut stack: Vec<Element> = vec![];
        let mut record_depth = None;
        let mut nodes = 0;
        let mut row = 0;
        let mut seen_root = false;
        let mut recognized = false;
        loop {
            match reader.read_event().map_err(|e| format!("Invalid XML: {e}"))? {
                Event::Start(tag) => {
                    if stack.len() >= 64 {
                        return Err("XML nesting exceeds 64 levels".into());
                    }
                    if stack.is_empty() {
                        if seen_root {
                            return Err("Multiple XML roots".into());
                        }
                        seen_root = true;
                    }
                    let el = Element::start(&tag)?;
                    recognized |= el.name == container
                        || (format == Nessus && el.name.starts_with("NessusClientData"));
                    if record_depth.is_none()
                        && el.name == item
                        && stack.last().is_some_and(|p| p.name == container)
                    {
                        record_depth = Some(stack.len());
                        nodes = 0;
                    }
                    if record_depth.is_some() {
                        nodes += 1;
                        if nodes > 20_000 {
                            return Err("Too many elements in XML finding".into());
                        }
                    }
                    stack.push(el);
                }
                Event::End(_) => {
                    let el = stack.pop().ok_or("Unexpected closing XML tag")?;
                    if let Some(depth) = record_depth {
                        let finished = stack.len() == depth;
                        let parent = stack.last_mut().ok_or("Missing XML container")?;
                        if finished {
                            row += 1;
                            let finding = match format {
                                Nessus => nessus(&el, parent.attr("name"), row),
                                Burp => self.burp(&el, row),
                                _ => openvas(&el, row),
                            };
                            self.push(finding)?;
                            record_depth = None;
                        } else {
                            // Burp sometimes embeds markup directly rather than in CDATA.
                            if format == Burp
                                && !matches!(parent.name.as_str(), "issue" | "requestresponse")
                            {
                                if matches!(el.name.as_str(), "br" | "p" | "li" | "div") {
                                    parent.text.push('\n');
                                }
                                parent.text.push_str(&el.text);
                                if matches!(el.name.as_str(), "p" | "li" | "div") {
                                    parent.text.push('\n');
                                }
                            } else {
                                parent.children.push(el);
                            }
                        }
                    }
                }
                Event::Text(t) => {
                    if stack.is_empty() && !t.trim().is_empty() {
                        return Err("Text outside XML root".into());
                    }
                    if record_depth.is_some()
                        && let Some(el) = stack.last_mut()
                    {
                        el.text.push_str(&t);
                    }
                }
                Event::CData(t) => {
                    if stack.is_empty() {
                        return Err("CDATA outside XML root".into());
                    }
                    if record_depth.is_some()
                        && let Some(el) = stack.last_mut()
                    {
                        el.text.push_str(&t);
                    }
                }
                Event::GeneralRef(entity) => {
                    // Only resolve predefined and numeric references, never DTD entities.
                    let el = stack.last_mut().ok_or("Entity outside XML root")?;
                    if let Some(c) = entity.resolve_char_ref().map_err(|e| e.to_string())? {
                        if record_depth.is_some() {
                            el.text.push(c);
                        }
                    } else {
                        let value =
                            resolve_predefined_entity(&entity).ok_or("Unknown XML entity")?;
                        if record_depth.is_some() {
                            el.text.push_str(value);
                        }
                    }
                }
                Event::Eof => break,
                _ => {}
            }
        }
        if !stack.is_empty() {
            return Err("Unexpected end of XML document".into());
        }
        if !recognized {
            return Err(format!("Missing {container} in XML report"));
        }
        Ok(())
    }
}

fn nessus(el: &Element, host: &str, row_number: usize) -> ParsedFinding {
    let mut target = clipped(host, 4096).to_owned();
    let port = el.attr("port");
    if !matches!(port, "" | "0") {
        target.push_str(&format!(":{port}"));
        if !el.attr("svc_name").is_empty() {
            target.push_str(&format!(" ({})", el.attr("svc_name")));
        }
    }
    let risk = severity(el.value("risk_factor")).unwrap_or_else(|| match el.attr("severity") {
        "4" => "critical",
        "3" => "high",
        "2" => "medium",
        "1" => "low",
        "0" => "info",
        _ => "",
    });
    ParsedFinding {
        row_number,
        title: el.attr("pluginName").into(),
        rule_id: el.attr("pluginID").into(),
        severity: risk.into(),
        affected_target: target,
        description: first(&[el.value("description"), el.value("synopsis")]).into(),
        impact: el.value("synopsis").into(),
        remediation: el.value("solution").into(),
        poc: el.value("plugin_output").into(),
        cve: el.list("cve"),
        cwe: el.list("cwe"),
        cvss_score: score(el.value("cvss3_base_score"))
            .or_else(|| score(el.value("cvss_base_score"))),
        cvss_vector: first(&[el.value("cvss3_vector"), el.value("cvss_vector")]).into(),
        ..Default::default()
    }
}

fn openvas(el: &Element, row_number: usize) -> ParsedFinding {
    let empty = Element::default();
    let nvt = el.child("nvt").unwrap_or(&empty);
    let mut f = ParsedFinding {
        row_number,
        title: first(&[el.value("name"), nvt.value("name")]).into(),
        rule_id: nvt.attr("oid").into(),
        affected_target: el.value("host").into(),
        cvss_score: score(el.value("severity")).or_else(|| score(nvt.value("cvss_base"))),
        poc: el.value("description").into(),
        ..Default::default()
    };
    f.severity = match f.cvss_score {
        Some(n) => rating(n),
        None => el.value("threat"),
    }
    .into();
    append(&mut f.affected_target, el.value("port"), ":");
    for tag in nvt.value("tags").split('|') {
        let Some((key, value)) = tag.split_once('=') else { continue };
        let value = value.trim();
        match key.trim() {
            "summary" => f.description = value.into(),
            "impact" => f.impact = value.into(),
            "solution" => f.remediation = value.into(),
            "cvss_base_vector" => f.cvss_vector = value.into(),
            _ => {}
        }
    }
    if f.description.is_empty() {
        f.description = f.poc.clone();
    }
    if f.remediation.is_empty() {
        f.remediation = nvt.value("solution").into();
    }
    if let Some(refs) = nvt.child("refs") {
        for r in refs.children_named("ref") {
            if r.attr("type").eq_ignore_ascii_case("cve") {
                append(&mut f.cve, r.attr("id"), ", ");
            }
        }
    }
    if f.cve.is_empty() {
        f.cve = nvt.list("cve");
        if f.cve.is_empty() {
            f.cve = el.list("cve");
        }
        if f.cve == "NOCVE" {
            f.cve.clear();
        }
    }
    f
}

// Burp's rich text fields are typically HTML fragments inside CDATA. Keep
// paragraph boundaries and decode entities after removing markup so encoded
// examples such as "&lt;input&gt;" remain readable.
fn plain_text(mut html: &str) -> String {
    let mut text = String::new();
    while let Some((before, rest)) = html.split_once('<') {
        text.push_str(before);
        if !rest.starts_with(|c: char| c.is_ascii_alphabetic() || matches!(c, '/' | '!' | '?')) {
            text.push('<');
            html = rest;
            continue;
        }
        let Some((tag, tail)) = rest.split_once('>') else {
            text.push('<');
            html = rest;
            break;
        };
        let name = tag
            .split_whitespace()
            .next()
            .unwrap_or_default()
            .trim_matches('/')
            .to_ascii_lowercase();
        if matches!(name.as_str(), "p" | "br" | "li" | "div" | "ul" | "ol" | "pre" | "tr") {
            text.push('\n');
        }
        html = tail;
    }
    text.push_str(html);
    let mut decoded = String::new();
    for part in text.split_inclusive(';') {
        if let Some((prefix, entity)) = part.rsplit_once('&')
            && part.ends_with(';')
        {
            decoded.push_str(prefix);
            if entity == "nbsp;" {
                decoded.push(' ');
            } else {
                let raw = &part[prefix.len()..];
                decoded.push_str(&unescape(raw).unwrap_or_else(|_| raw.into()));
            }
        } else {
            decoded.push_str(part);
        }
    }
    decoded.lines().map(str::trim).filter(|line| !line.is_empty()).collect::<Vec<_>>().join("\n")
}

fn burp_text(el: &Element, background: &str, detail: &str) -> String {
    let mut text = plain_text(el.value(background));
    append(&mut text, &plain_text(el.value(detail)), "\n\n");
    text
}

impl Parser {
    fn burp(&mut self, el: &Element, row_number: usize) -> ParsedFinding {
        let host = el.value("host");
        let path = first(&[el.value("path"), el.value("location")]);
        let target =
            if path.starts_with("http://") || path.starts_with("https://") || host.is_empty() {
                path.into()
            } else if path.is_empty() {
                host.into()
            } else {
                format!("{}/{}", host.trim_end_matches('/'), path.trim_start_matches('/'))
            };
        let mut f = ParsedFinding {
            row_number,
            title: el.value("name").into(),
            severity: el.value("severity").into(),
            rule_id: el.value("type").into(),
            affected_target: target,
            description: burp_text(el, "issueBackground", "issueDetail"),
            remediation: burp_text(el, "remediationBackground", "remediationDetail"),
            ..Default::default()
        };
        classifications(&mut f, &plain_text(el.value("vulnerabilityClassifications")));
        for pair in el.children_named("requestresponse") {
            for msg in &pair.children {
                if !matches!(msg.name.as_str(), "request" | "response") {
                    continue;
                }
                if msg.attr("base64").eq_ignore_ascii_case("true") {
                    let raw: Vec<_> =
                        msg.text.bytes().filter(|b| !b.is_ascii_whitespace()).collect();
                    match data_encoding::BASE64.decode(&raw) {
                        Ok(bytes) => {
                            append(&mut f.poc, String::from_utf8_lossy(&bytes).trim(), "\n\n")
                        }
                        Err(_) => {
                            self.warn(row_number, "Skipped invalid base64 request or response")
                        }
                    }
                } else {
                    append(&mut f.poc, msg.text.trim(), "\n\n");
                }
                if f.poc.len() >= MAX_POC * 4 {
                    return f;
                }
            }
        }
        f
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rust_xlsxwriter::{Format, Workbook};

    fn auto(text: &str, expected: ImportFormat) -> ParseOutput {
        let result = parse_findings(ImportFormat::Auto, "report", text.as_bytes()).unwrap();
        assert_eq!(result.detected_format, expected);
        result
    }

    #[test]
    fn vietnamese_csv_and_source_lines() {
        let out = auto(
            concat!(
                "\u{feff} TÊN LỖ HỔNG ;Mức độ;Điểm CVSS;Vector;CVE ID;CWE_ID;OWASP Category;Đợt đánh giá;",
                "Tài sản ảnh hưởng;Mô tả;Bước tái hiện;Tác động;Hướng dẫn khắc phục;Người xử lý;Hạn xử lý\r\n",
                " A ;Nghiêm trọng;9,1;V;CVE-1;CWE-2;A1;Q1;/api;\"dòng 1\r\ndòng 2\";steps;impact;fix;An;29/02/2024\r\n",
                "\r\n;Cao\r\nB;Trung bình\r\n",
            ),
            ImportFormat::Csv,
        );
        assert_eq!(out.findings.len(), 2);
        let a = &out.findings[0];
        assert_eq!(a.title, "A");
        assert_eq!(a.source, "csv");
        assert_eq!(a.severity, "critical");
        assert_eq!(a.cvss_score, Some(9.1));
        assert_eq!(a.cvss_vector, "V");
        assert_eq!(a.cve, "CVE-1");
        assert_eq!(a.cwe, "CWE-2");
        assert_eq!(a.owasp, "A1");
        assert_eq!(a.assessment, "Q1");
        assert_eq!(a.affected_target, "/api");
        assert_eq!(a.description, "dòng 1\ndòng 2");
        assert_eq!(a.poc, "steps");
        assert_eq!(a.impact, "impact");
        assert_eq!(a.remediation, "fix");
        assert_eq!(a.assignee_hint, "An");
        assert_eq!(a.due_date.as_deref(), Some("2024-02-29"));
        assert_eq!(a.row_number, 2);
        assert_eq!(out.findings[1].row_number, 6);
        assert_eq!(out.findings[1].severity, "medium");
        assert_eq!(out.warnings.len(), 1);
        assert!(out.warnings[0].contains("5"));
    }

    #[test]
    fn english_csv_invalid_optional_values_and_empty_rows() {
        let out = auto(
            "Finding,risk,cvss_score,deadline,source,pic,rule_id\n,,,,,,\nA,unknown,NaN,31/02/2024,q,bob,id\nB,,7.2,2025-01-02\nC,Low,12,45292\n",
            ImportFormat::Csv,
        );
        assert_eq!(out.warnings.len(), 4);
        assert_eq!(out.findings.len(), 3);
        let a = &out.findings[0];
        assert_eq!(a.assignee_hint, "bob");
        assert_eq!(a.assessment, "q");
        assert_eq!(a.rule_id, "id");
        assert_eq!(a.severity, "info");
        assert_eq!(a.cvss_score, None);
        assert_eq!(a.due_date, None);
        assert_eq!(out.findings[1].severity, "high");
        assert_eq!(out.findings[1].due_date.as_deref(), Some("2025-01-02"));
        assert_eq!(out.findings[2].cvss_score, None);
        assert_eq!(out.findings[2].due_date.as_deref(), Some("2024-01-01"));
    }

    #[test]
    fn excel_streams_real_workbook_with_typed_and_serial_dates() {
        let mut book = Workbook::new();
        book.add_worksheet().write_string(0, 0, "Instructions").unwrap();
        let sheet = book.add_worksheet();
        sheet.write_row(2, 1, ["Tiêu đề", "Rủi ro", "CVSS", "Due Date", "endpoint"]).unwrap();
        sheet.write_row(3, 1, ["First", "cao"]).unwrap();
        sheet.write_number(3, 3, 8.3).unwrap();
        sheet
            .write_number_with_format(3, 4, 45292.0, &Format::new().set_num_format("yyyy-mm-dd"))
            .unwrap();
        sheet.write_string(3, 5, "example.test").unwrap();
        sheet.write_string(4, 2, "low").unwrap();
        sheet.write_row(9, 1, ["Second", "thấp"]).unwrap();
        sheet.write_number(9, 4, 45293.5).unwrap();
        let bytes = book.save_to_buffer().unwrap();
        let out = parse_findings(ImportFormat::Auto, "file", &bytes).unwrap();
        assert_eq!(out.detected_format, ImportFormat::Excel);
        assert_eq!(out.findings.len(), 2);
        let a = &out.findings[0];
        assert_eq!(a.source, "excel");
        assert_eq!(a.severity, "high");
        assert_eq!(a.cvss_score, Some(8.3));
        assert_eq!(a.due_date.as_deref(), Some("2024-01-01"));
        assert_eq!(a.affected_target, "example.test");
        assert_eq!(a.row_number, 4);
        assert_eq!(out.findings[1].row_number, 10);
        assert_eq!(out.findings[1].severity, "low");
        assert_eq!(out.findings[1].due_date.as_deref(), Some("2024-01-02"));
        assert_eq!(out.warnings.len(), 1);
    }

    #[test]
    fn sarif_rule_lookup_messages_locations_and_run_scope() {
        let out = auto(
            r#"{"version":"2.1.0","runs":[
            {"tool":{"driver":{"rules":[{"id":"R1","name":"Name","shortDescription":{"text":"Title"},
            "fullDescription":{"text":"Background"},"help":{"markdown":"Patch"},
            "properties":{"security-severity":"9.1","tags":["external/cwe/cwe-079","cve-2025-1234","OWASP A03"]}}]}},
            "results":[{"ruleId":"R1","level":"note","message":{"text":"Details"},
            "locations":[{"physicalLocation":{"artifactLocation":{"uri":"src/lib.rs"},"region":{"startLine":42}}},
            {"logicalLocations":[{"fullyQualifiedName":"app::main"}]}]},
            {"ruleIndex":0,"properties":{"security-severity":0}}]},
            {"results":[{"ruleId":"R1","message":{"text":"Different rule"},"level":"error"},
            {"level":"warning","message":{"text":"Warning"}},{"level":"note","message":{"text":"Note"}}]}]}"#,
            ImportFormat::Sarif,
        );
        let a = &out.findings[0];
        assert_eq!(a.source, "sarif");
        assert_eq!(a.title, "Title");
        assert_eq!(a.rule_id, "R1");
        assert_eq!(a.description, "Background\n\nDetails");
        assert_eq!(a.remediation, "Patch");
        assert_eq!(a.cvss_score, Some(9.1));
        assert_eq!(a.cwe, "CWE-079");
        assert_eq!(a.cve, "CVE-2025-1234");
        assert_eq!(a.owasp, "OWASP A03");
        assert_eq!(a.affected_target, "src/lib.rs:42, app::main");
        assert_eq!(out.findings[1].rule_id, "R1");
        assert_eq!(out.findings[2].title, "Different rule");
        assert_eq!(out.findings[2].row_number, 3);
        assert_eq!(
            out.findings.iter().map(|f| f.severity.as_str()).collect::<Vec<_>>(),
            ["critical", "info", "high", "medium", "info"]
        );
    }

    #[test]
    fn nuclei_array_and_classification_lists() {
        let out = auto(
            r#"[{"template-id":"T1","info":{"name":"Issue","severity":"moderate",
            "description":"Description","remediation":"Patch","classification":{
            "cve-id":["CVE-1","CVE-2"],"cwe-id":"CWE-3","cvss-score":"5.2","cvss-metrics":"V"}},
            "host":"host","matched-at":"host/path","curl-command":"example","extracted-results":["a","b"],"matcher-name":"matcher"},
            {"templateID":"T2","url":"other"}]"#,
            ImportFormat::Nuclei,
        );
        let a = &out.findings[0];
        assert_eq!(a.source, "nuclei");
        assert_eq!(a.title, "Issue");
        assert_eq!(a.severity, "medium");
        assert_eq!(a.rule_id, "T1");
        assert_eq!(a.description, "Description");
        assert_eq!(a.remediation, "Patch");
        assert_eq!(a.affected_target, "host/path");
        assert_eq!(a.cve, "CVE-1, CVE-2");
        assert_eq!(a.cwe, "CWE-3");
        assert_eq!(a.cvss_score, Some(5.2));
        assert_eq!(a.cvss_vector, "V");
        assert_eq!(a.poc, "example\na\nb\nmatcher");
        assert_eq!(out.findings[1].title, "T2");
        assert_eq!(out.findings[1].affected_target, "other");
    }

    #[test]
    fn nuclei_jsonl_recovers_from_broken_lines() {
        let out = auto(
            r#"{"templateID":"a","host":"server"}

            {broken
            {"template-id":"b","info":{"classification":{"cvss-score":3,"cwe-id":["CWE-1","CWE-2"]}}}
            {}"#,
            ImportFormat::Nuclei,
        );
        assert_eq!(out.warnings.len(), 2);
        assert_eq!(out.findings.len(), 2);
        assert_eq!(out.findings[0].affected_target, "server");
        assert_eq!(out.findings[1].row_number, 4);
        assert_eq!(out.findings[1].severity, "low");
        assert_eq!(out.findings[1].cwe, "CWE-1, CWE-2");
    }

    #[test]
    fn nessus_hosts_plugin_fields_and_score_precedence() {
        let out = auto(
            r#"<?xml version="1.0"?><NessusClientData_v2><Report>
            <ReportHost name="server"><ReportItem pluginID="1" pluginName="TLS &amp; SSL" port="443" protocol="tcp" svc_name="https" severity="2">
            <risk_factor>High</risk_factor><description>A &amp; B &#233;</description><synopsis>Impact</synopsis>
            <plugin_output><![CDATA[raw <text>]]></plugin_output><solution>Update</solution>
            <cve>CVE-1</cve><cve>CVE-2</cve><cwe>CWE-3</cwe>
            <cvss3_base_score>8.9</cvss3_base_score><cvss_base_score>6</cvss_base_score>
            <cvss3_vector>V3</cvss3_vector><cvss_vector>V2</cvss_vector></ReportItem></ReportHost>
            <ReportHost name="other"><ReportItem port="0" pluginName="B" severity="4"><cvss_base_score>9</cvss_base_score></ReportItem>
            <ReportItem pluginName="C" severity="3"><risk_factor>None</risk_factor></ReportItem></ReportHost>
            </Report></NessusClientData_v2>"#,
            ImportFormat::Nessus,
        );
        let a = &out.findings[0];
        assert_eq!(a.source, "nessus");
        assert_eq!(a.rule_id, "1");
        assert_eq!(a.title, "TLS & SSL");
        assert_eq!(a.severity, "high");
        assert_eq!(a.affected_target, "server:443 (https)");
        assert_eq!(a.description, "A & B é");
        assert_eq!(a.poc, "raw <text>");
        assert_eq!(a.impact, "Impact");
        assert_eq!(a.remediation, "Update");
        assert_eq!(a.cve, "CVE-1, CVE-2");
        assert_eq!(a.cwe, "CWE-3");
        assert_eq!(a.cvss_score, Some(8.9));
        assert_eq!(a.cvss_vector, "V3");
        assert_eq!(out.findings[1].affected_target, "other");
        assert_eq!(out.findings[1].severity, "critical");
        assert_eq!(out.findings[1].cvss_score, Some(9.0));
        assert_eq!(out.findings[2].severity, "info");
    }

    #[test]
    fn burp_html_entities_and_base64() {
        let out = auto(
            r#"<issues burpVersion="2025"><issue><type>12</type><name>A</name>
            <host>https://site/</host><path>/page</path><severity>Information</severity>
            <issueBackground><![CDATA[<p>A &amp; B<br/>C</p><li>&lt;test&gt; &quot;x&quot;</li>]]></issueBackground>
            <issueDetail>&lt;p&gt;Details&lt;/p&gt;</issueDetail>
            <remediationBackground><p>Patch</p></remediationBackground><remediationDetail>Verify</remediationDetail>
            <vulnerabilityClassifications><![CDATA[<li>CWE-79: Example</li><li>OWASP A03</li>]]></vulnerabilityClassifications>
            <requestresponse><request base64="true">R0VU
            IC8=</request><response base64="false">OK</response></requestresponse></issue>
            <issue><name>B</name><host>site</host><location>other</location><severity>Low</severity>
            <requestresponse><response base64="true">!!!</response></requestresponse></issue></issues>"#,
            ImportFormat::Burp,
        );
        let a = &out.findings[0];
        assert_eq!(a.source, "burp");
        assert_eq!(a.rule_id, "12");
        assert_eq!(a.severity, "info");
        assert_eq!(a.affected_target, "https://site/page");
        assert_eq!(a.description, "A & B\nC\n<test> \"x\"\n\nDetails");
        assert_eq!(a.remediation, "Patch\n\nVerify");
        assert_eq!(a.cwe, "CWE-79");
        assert_eq!(a.owasp, "OWASP A03");
        assert_eq!(a.poc, "GET /\n\nOK");
        assert_eq!(out.findings[1].affected_target, "site/other");
        assert_eq!(out.warnings.len(), 1);
    }

    #[test]
    fn openvas_nested_and_flat_reports() {
        let out = auto(
            r#"<report><report><results><result><host>10.0.0.1<hostname>server</hostname></host>
            <port>80/tcp</port><threat>High</threat><severity>9.0</severity><description>Evidence</description>
            <nvt oid="123"><name>Issue</name><tags>summary=Summary|impact=Impact|solution=Update|cvss_base_vector=V=1</tags>
            <refs><ref type="cve" id="CVE-1"/><ref type="CVE" id="CVE-2"/><ref type="url" id="ignore"/></refs></nvt>
            </result></results></report></report>"#,
            ImportFormat::Openvas,
        );
        let a = &out.findings[0];
        assert_eq!(a.source, "openvas");
        assert_eq!(a.title, "Issue");
        assert_eq!(a.rule_id, "123");
        assert_eq!(a.affected_target, "10.0.0.1:80/tcp");
        assert_eq!(a.severity, "critical");
        assert_eq!(a.cvss_score, Some(9.0));
        assert_eq!(a.cvss_vector, "V=1");
        assert_eq!(a.cve, "CVE-1, CVE-2");
        assert_eq!(a.description, "Summary");
        assert_eq!(a.impact, "Impact");
        assert_eq!(a.remediation, "Update");
        assert_eq!(a.poc, "Evidence");
        let flat = auto(
            "<report><results><result><name>B</name><threat>Log</threat><nvt><cve>CVE-3</cve></nvt><description>Info</description></result></results></report>",
            ImportFormat::Openvas,
        );
        let b = &flat.findings[0];
        assert_eq!(b.cve, "CVE-3");
        assert_eq!(b.severity, "info");
        assert_eq!(b.description, "Info");
    }

    #[test]
    fn detect_and_override() {
        for name in ["file.XLSX", "file.ods", "file.xls"] {
            assert_eq!(detect(name, b"").unwrap(), ImportFormat::Excel);
        }
        assert_eq!(
            detect("a", br#" {"$schema":"https://example.test/sarif.json"}"#).unwrap(),
            ImportFormat::Sarif
        );
        assert_eq!(detect("a", br#"{"matched-at":"url"}"#).unwrap(), ImportFormat::Nuclei);
        assert_eq!(detect("a", b"<ReportHost/>").unwrap(), ImportFormat::Nessus);
        assert_eq!(detect("a", b"<issues><issue/></issues>").unwrap(), ImportFormat::Burp);
        assert_eq!(detect("a", b"<issues><issue></issue></issues>").unwrap(), ImportFormat::Burp);
        let out = parse_findings(ImportFormat::Csv, "a.xlsx", b"name\nOne").unwrap();
        assert_eq!(out.findings[0].title, "One");
    }

    #[test]
    fn invalid_files_return_errors() {
        use ImportFormat::*;
        for (format, data) in [
            (Auto, &b""[..]),
            (Auto, b"\xff"),
            (Csv, b"no,title_here\na,b"),
            (Excel, b"PK\x03\x04bad"),
            (Sarif, b"{"),
            (Sarif, b"{}"),
            (Nuclei, b"[1,"),
            (Nuclei, b"broken"),
            (Burp, b"<issues><issue></issues>"),
            (Burp, b"<issues>"),
            (Nessus, b"<ReportHost>&unknown;</ReportHost>"),
            (Openvas, b"<report/>"),
            (Burp, b"<issues/><issues/>"),
        ] {
            assert!(parse_findings(format, "", data).is_err(), "{format:?}, {data:?}");
        }
        assert!(parse_findings(Burp, "", "<issues>".repeat(65).as_bytes()).is_err());
        assert!(parse_findings(Auto, "", &vec![0; MAX_INPUT + 1]).is_err());
    }

    #[test]
    fn bounded_unicode_and_warnings() {
        let text = format!(
            "title,poc,description\nA,{},{}\n{}",
            "🚀".repeat(5000),
            "ắ".repeat(20000),
            ",invalid\n".repeat(150)
        );
        let out = auto(&text, ImportFormat::Csv);
        assert_eq!(out.findings[0].poc.chars().count(), MAX_POC);
        assert_eq!(out.findings[0].description.chars().count(), MAX_TEXT);
        assert_eq!(out.warnings.len(), 101);
    }

    #[test]
    fn malformed_csv_row_does_not_hide_valid_records() {
        let out = auto("title,severity\nA,high,extra\nB,info\n", ImportFormat::Csv);
        assert_eq!(out.warnings.len(), 1);
        assert_eq!(out.findings.len(), 1);
        assert_eq!(out.findings[0].title, "B");
        assert_eq!(out.findings[0].row_number, 3);
    }

    #[test]
    fn burp_binary_response_is_safe_and_bounded() {
        let payload = format!("a\0{}", "界".repeat(5000));
        let encoded = data_encoding::BASE64.encode(payload.as_bytes());
        let out = auto(
            &format!(
                r#"<issues><issue><name>Example</name><requestresponse><response base64="true">{encoded}</response></requestresponse></issue></issues>"#
            ),
            ImportFormat::Burp,
        );
        assert!(out.findings[0].poc.starts_with("a�界"));
        assert_eq!(out.findings[0].poc.chars().count(), MAX_POC);
    }

    #[test]
    fn severity_and_calendar_boundaries() {
        for (level, expected) in [
            (0., "info"),
            (0.1, "low"),
            (4., "medium"),
            (7., "high"),
            (9., "critical"),
            (10., "critical"),
        ] {
            assert_eq!(rating(level), expected);
        }
        assert_eq!(severity("Thông tin"), Some("info"));
        assert_eq!(severity("trung binh"), Some("medium"));
        assert_eq!(date("1").as_deref(), Some("1900-01-01"));
        assert_eq!(date("60"), None);
        assert_eq!(date("61").as_deref(), Some("1900-03-01"));
        assert_eq!(date("NaN"), None);
        assert_eq!(date("999999999999"), None);
    }
}
