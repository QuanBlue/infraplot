//! WikiHub-style transactional email templates (plain text + corporate-safe HTML).
//!
//! Design constraints for corporate mail clients:
//! - Table-based layout with inline styles only (no `<style>` block, no `<svg>`).
//! - No quotes inside any `style="..."` attribute (some corporate filters drop elements
//!   whose inline style contains `'Segoe UI'` or similar quoted font names).
//! - Fixed `560px` card width with tinted outer page, solid brand header bar,
//!   table-based monogram badge, key-value detail rows, monospace credential/OTP box,
//!   triple-styled CTA button with plain-text URL fallback, and corporate signature block.

pub(super) const LOGO_CID: &str = "infraplot-logo";
pub(super) const DEFAULT_LOGO_PNG: &[u8] = include_bytes!("logo.png");

const BACKGROUND: &str = "#f7f8fa";
const SURFACE: &str = "#ffffff";
const BORDER: &str = "#e2e5eb";
const TEXT: &str = "#161b24";
const MUTED: &str = "#6b7484";
const FONT: &str =
    "-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,Helvetica Neue,Arial,Noto Sans,sans-serif";
const MONO: &str = "SFMono-Regular,Consolas,Liberation Mono,Menlo,monospace";

#[derive(Clone, Debug)]
pub(super) struct Brand {
    pub primary: String,
    pub dark: String,
    pub tint: String,
    pub logo_src: Option<String>,
}

fn mix(rgb: (u8, u8, u8), base: u8, weight: f32) -> String {
    let ch = |c: u8| -> u8 {
        ((c as f32) * weight + (base as f32) * (1.0 - weight) + 0.5).clamp(0.0, 255.0) as u8
    };
    format!("#{:02x}{:02x}{:02x}", ch(rgb.0), ch(rgb.1), ch(rgb.2))
}

fn parse_hex(hex: &str) -> Option<(u8, u8, u8)> {
    let digits = hex.strip_prefix('#')?;
    if digits.len() != 6 {
        return None;
    }
    Some((
        u8::from_str_radix(&digits[0..2], 16).ok()?,
        u8::from_str_radix(&digits[2..4], 16).ok()?,
        u8::from_str_radix(&digits[4..6], 16).ok()?,
    ))
}

impl Brand {
    /// Resolves `app_settings.theme_color` (preset name or `#RRGGBB`)
    /// into email-safe `(primary, dark, tint)` colours matching `appearance.ts`,
    /// where `tint` is a clearly tinted, soft pastel wash of the chosen theme colour.
    pub fn from_theme(theme_color: &str, logo_src: Option<String>) -> Self {
        let key = theme_color.trim().to_lowercase();
        let preset = match key.as_str() {
            "monochrome" => Some(("#18181b", "#09090b", "#eceef2")),
            "slate" => Some(("#475569", "#334155", "#e8edf4")),
            "navy" => Some(("#1e40af", "#1e3a8a", "#e6ecfa")),
            "cobalt" => Some(("#2563eb", "#1d4ed8", "#e7f0fd")),
            "sky" => Some(("#0284c7", "#0369a1", "#e4f4fc")),
            "cyan" => Some(("#0891b2", "#0e7490", "#e4f6f9")),
            "teal" => Some(("#0d9488", "#0f766e", "#e5f6f4")),
            "emerald" => Some(("#059669", "#047857", "#e5f6f0")),
            "forest" => Some(("#15803d", "#166534", "#e7f4ec")),
            "indigo" => Some(("#4f46e5", "#4338ca", "#ecebfd")),
            "violet" => Some(("#7c3aed", "#6d28d9", "#f1eafd")),
            "purple" => Some(("#9333ea", "#7e22ce", "#f4eafd")),
            "fuchsia" => Some(("#c026d3", "#a21caf", "#f9eafb")),
            "rose" => Some(("#e11d48", "#be123c", "#fde8ed")),
            "crimson" => Some(("#dc2626", "#b91c1c", "#fceaea")),
            "orange" => Some(("#ea580c", "#c2410c", "#fdf0e7")),
            "amber" => Some(("#d97706", "#b45309", "#fcf3e4")),
            "bronze" => Some(("#a16207", "#854d0e", "#f7f1e3")),
            _ => None,
        };
        if let Some((primary, dark, tint)) = preset {
            return Self {
                primary: primary.into(),
                dark: dark.into(),
                tint: tint.into(),
                logo_src,
            };
        }
        if let Some(rgb) = parse_hex(&key) {
            return Self {
                primary: mix(rgb, 0, 0.88),
                dark: mix(rgb, 0, 0.72),
                tint: mix(rgb, 255, 0.11),
                logo_src,
            };
        }
        Self { primary: "#18181b".into(), dark: "#09090b".into(), tint: "#eceef2".into(), logo_src }
    }
}

#[derive(Clone, Debug)]
pub(super) struct Row {
    pub label: String,
    pub value: String,
    pub href: Option<String>,
}

impl Row {
    pub fn new(label: impl Into<String>, value: impl Into<String>) -> Self {
        Self { label: label.into(), value: value.into(), href: None }
    }

    pub fn mailto(label: impl Into<String>, email: impl Into<String>) -> Self {
        let email = email.into();
        let href = if email.is_empty() { None } else { Some(format!("mailto:{email}")) };
        Self { label: label.into(), value: email, href }
    }
}

#[derive(Clone, Debug)]
pub(super) struct Signature {
    pub name: String,
    pub title: String,
    pub email: Option<String>,
    pub url: Option<String>,
}

#[derive(Clone, Debug, Default)]
pub(super) struct EmailContent {
    pub preheader: String,
    pub title: String,
    pub paragraphs: Vec<String>,
    pub rows: Vec<Row>,
    pub credentials: Vec<Row>,
    pub quote_label: Option<String>,
    pub quote: Option<String>,
    pub notice: Option<String>,
    pub button: Option<(String, String)>,
    pub signature: Option<Signature>,
    pub footer: String,
}

fn escape(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for ch in value.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#x27;"),
            _ => out.push(ch),
        }
    }
    out
}

fn icon_html(brand: &Brand, size: u32, invert: bool) -> String {
    let radius = (size / 4).max(4);
    if let Some(src) = &brand.logo_src {
        let img = format!(
            r#"<img src="{}" width="{size}" height="{size}" alt="InfraPlot" style="display:block;width:{size}px;height:{size}px;border-radius:{radius}px;object-fit:cover;">"#,
            escape(src)
        );
        if invert {
            return format!(
                r##"<table role="presentation" width="{size}" height="{size}" cellpadding="0" cellspacing="0" style="width:{size}px;height:{size}px;"><tr><td align="center" valign="middle" width="{size}" height="{size}" bgcolor="#ffffff" style="background:#ffffff;border-radius:{radius}px;padding:2px;">{img}</td></tr></table>"##
            );
        }
        return img;
    }
    let (box_bg, text_color) = if invert {
        ("#ffffff", brand.primary.as_str())
    } else {
        (brand.primary.as_str(), "#ffffff")
    };
    let font_size = ((size as f32) * 0.42).round().max(11.0) as u32;
    format!(
        r#"<table role="presentation" width="{size}" height="{size}" cellpadding="0" cellspacing="0" style="width:{size}px;height:{size}px;"><tr><td align="center" valign="middle" width="{size}" height="{size}" bgcolor="{box_bg}" style="background:{box_bg};border-radius:{radius}px;font-family:{FONT};font-size:{font_size}px;font-weight:700;line-height:1;letter-spacing:-0.03em;color:{text_color};">IP</td></tr></table>"#
    )
}

fn logo_html(brand: &Brand) -> String {
    let icon = icon_html(brand, 28, true);
    format!(
        r#"<table role="presentation" cellpadding="0" cellspacing="0"><tr><td width="28" height="28">{icon}</td><td style="padding-left:9px;font-family:{FONT};font-size:15px;font-weight:700;letter-spacing:-0.01em;color:#ffffff;">InfraPlot</td></tr></table>"#
    )
}

fn rows_html(brand: &Brand, rows: &[Row]) -> String {
    let primary = &brand.primary;
    let mut cells = String::new();
    for (index, row) in rows.iter().enumerate() {
        let escaped = escape(&row.value);
        let value = match &row.href {
            Some(href) => format!(
                r#"<a href="{}" style="font-family:{FONT};color:{primary};text-decoration:none;">{escaped}</a>"#,
                escape(href)
            ),
            None => escaped,
        };
        let border = if index + 1 == rows.len() {
            String::new()
        } else {
            format!("border-bottom:1px solid {BORDER};")
        };
        cells.push_str(&format!(
            r#"<tr><td valign="top" width="128" style="padding:7px 12px 7px 0;{border}font-family:{FONT};font-size:13px;line-height:20px;color:{MUTED};">{}</td><td valign="top" style="padding:7px 0;{border}font-family:{FONT};font-size:14px;line-height:20px;color:{TEXT};">{value}</td></tr>"#,
            escape(&row.label)
        ));
    }
    format!(
        r#"<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:4px 0 14px;border-top:1px solid {BORDER};border-bottom:1px solid {BORDER};">{cells}</table>"#
    )
}

fn credentials_html(rows: &[Row]) -> String {
    let mut lines = String::new();
    for row in rows {
        lines.push_str(&format!(
            r#"<tr><td width="136" style="padding:4px 12px 4px 0;font-family:{FONT};font-size:13px;color:{MUTED};">{}</td><td style="padding:4px 0;font-family:{MONO};font-size:15px;font-weight:700;letter-spacing:0.02em;color:{TEXT};">{}</td></tr>"#,
            escape(&row.label),
            escape(&row.value),
        ));
    }
    format!(
        r#"<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:4px 0 14px;background:{BACKGROUND};border:1px solid {BORDER};border-radius:8px;border-collapse:separate;"><tr><td style="padding:10px 14px;"><table role="presentation" cellpadding="0" cellspacing="0" width="100%">{lines}</table></td></tr></table>"#
    )
}

fn signature_html(brand: &Brand, sig: &Signature) -> String {
    let primary = &brand.primary;
    let mut contact_html = String::new();
    if let Some(email) = &sig.email
        && !email.is_empty()
    {
        contact_html.push_str(&format!(
            r#"<div style="margin-top:2px;font-family:{FONT};font-size:12px;line-height:18px;"><span style="font-weight:700;color:{primary};">Email:</span> <a href="mailto:{e}" style="font-family:{FONT};color:{TEXT};text-decoration:none;">{e}</a></div>"#,
            e = escape(email)
        ));
    }
    if let Some(url) = &sig.url
        && !url.is_empty()
    {
        let host = url
            .strip_prefix("https://")
            .or_else(|| url.strip_prefix("http://"))
            .unwrap_or(url)
            .trim_end_matches('/');
        contact_html.push_str(&format!(
            r#"<div style="margin-top:2px;font-family:{FONT};font-size:12px;line-height:18px;"><span style="font-weight:700;color:{primary};">Web:</span> <a href="{}" style="font-family:{FONT};color:{TEXT};text-decoration:none;">{}</a></div>"#,
            escape(url),
            escape(host)
        ));
    }
    let icon = icon_html(brand, 34, false);
    format!(
        r#"<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:14px;border-top:1px solid {BORDER};"><tr><td style="padding-top:14px;"><div style="font-family:{FONT};font-size:12px;line-height:18px;color:{MUTED};margin-bottom:6px;">Trân trọng,</div><table role="presentation" cellpadding="0" cellspacing="0"><tr><td width="34" valign="top" style="padding-right:10px;">{icon}</td><td valign="top"><div style="font-family:{FONT};font-size:14px;line-height:19px;font-weight:700;letter-spacing:0.01em;color:{primary};">{}</div><div style="margin-top:1px;font-family:{FONT};font-size:12px;line-height:18px;font-weight:600;color:{TEXT};">{}</div>{contact_html}</td></tr></table></td></tr></table>"#,
        escape(&sig.name),
        escape(&sig.title),
    )
}

pub(super) fn render(brand: &Brand, content: &EmailContent) -> (String, String) {
    (render_text(content), render_html(brand, content))
}

fn render_html(brand: &Brand, content: &EmailContent) -> String {
    let primary = &brand.primary;
    let dark = &brand.dark;
    let tint = &brand.tint;
    let mut card = String::new();
    card.push_str(&format!(
        r#"<h1 style="margin:0 0 10px;font-family:{FONT};font-size:20px;line-height:28px;font-weight:700;letter-spacing:-0.01em;color:{TEXT};">{}</h1>"#,
        escape(&content.title)
    ));
    for p in &content.paragraphs {
        card.push_str(&format!(
            r#"<p style="margin:0 0 10px;font-family:{FONT};font-size:14px;line-height:22px;color:{TEXT};">{}</p>"#,
            escape(p)
        ));
    }
    if !content.rows.is_empty() {
        card.push_str(&rows_html(brand, &content.rows));
    }
    if !content.credentials.is_empty() {
        card.push_str(&credentials_html(&content.credentials));
    }
    if let Some(quote) = &content.quote {
        if let Some(label) = &content.quote_label {
            card.push_str(&format!(
                r#"<div style="margin:0 0 6px;font-family:{FONT};font-size:12px;font-weight:600;color:{MUTED};">{}</div>"#,
                escape(label)
            ));
        }
        card.push_str(&format!(
            r#"<div style="margin:0 0 14px;padding:10px 14px;background:{BACKGROUND};border-radius:8px;font-family:{FONT};font-size:14px;line-height:22px;color:{TEXT};">{}</div>"#,
            escape(quote).replace('\n', "<br>")
        ));
    }
    if let Some(notice) = &content.notice {
        card.push_str(&format!(
            r#"<p style="margin:0 0 12px;font-family:{FONT};font-size:12px;line-height:18px;color:{MUTED};">{}</p>"#,
            escape(notice)
        ));
    }
    if let Some((label, url)) = &content.button {
        let escaped_url = escape(url);
        let escaped_label = escape(label);
        card.push_str(&format!(
            r#"<table role="presentation" cellpadding="0" cellspacing="0" style="margin:2px 0 14px;"><tr><td bgcolor="{primary}" style="background:{primary};border-radius:8px;"><a href="{escaped_url}" style="display:inline-block;padding:9px 21px;font-family:{FONT};font-size:14px;font-weight:700;line-height:20px;color:#ffffff;text-decoration:none;border-radius:8px;background:{primary};border:1px solid {dark};">{escaped_label}</a></td></tr></table>"#
        ));
        card.push_str(&format!(
            r#"<p style="margin:-6px 0 14px;font-family:{FONT};font-size:12px;line-height:18px;color:{MUTED};word-break:break-all;">Nút không hiển thị? <a href="{escaped_url}" style="color:{primary};">{escaped_url}</a></p>"#
        ));
    }
    if let Some(sig) = &content.signature {
        card.push_str(&signature_html(brand, sig));
    }

    let logo = logo_html(brand);
    let preheader = if content.preheader.is_empty() { &content.title } else { &content.preheader };
    let footer_row = if content.footer.is_empty() {
        String::new()
    } else {
        format!(
            r#"<tr><td align="center" style="padding:12px 8px 0;font-family:{FONT};font-size:12px;line-height:18px;color:{MUTED};text-align:center;">{}</td></tr>"#,
            escape(&content.footer)
        )
    };

    format!(
        r#"<!doctype html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light"><title>{title}</title></head><body bgcolor="{tint}" style="margin:0;padding:0;background:{tint};font-family:{FONT};"><div style="display:none;max-height:0;overflow:hidden;opacity:0;color:{tint};">{preheader}</div><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:{tint};"><tr><td align="center" bgcolor="{tint}" style="background:{tint};padding:28px 12px;"><table role="presentation" width="560" cellpadding="0" cellspacing="0" style="width:560px;max-width:560px;"><tr><td bgcolor="{primary}" style="background:{primary};border-radius:12px 12px 0 0;padding:16px 24px;">{logo}</td></tr><tr><td bgcolor="{SURFACE}" style="background:{SURFACE};border-radius:0 0 12px 12px;padding:22px 24px 18px;font-family:{FONT};">{card}</td></tr>{footer_row}</table></td></tr></table></body></html>"#,
        title = escape(&content.title),
        preheader = escape(preheader),
    )
}

fn render_text(content: &EmailContent) -> String {
    let mut lines: Vec<String> = vec![content.title.clone(), String::new()];
    for p in &content.paragraphs {
        lines.push(p.clone());
        lines.push(String::new());
    }
    if !content.rows.is_empty() {
        for r in &content.rows {
            lines.push(format!("{}: {}", r.label, r.value));
        }
        lines.push(String::new());
    }
    if !content.credentials.is_empty() {
        for r in &content.credentials {
            lines.push(format!("{}: {}", r.label, r.value));
        }
        lines.push(String::new());
    }
    if let Some(quote) = &content.quote {
        if let Some(label) = &content.quote_label {
            lines.push(format!("{label}:"));
        }
        lines.push(quote.clone());
        lines.push(String::new());
    }
    if let Some(notice) = &content.notice {
        lines.push(notice.clone());
        lines.push(String::new());
    }
    if let Some((label, url)) = &content.button {
        lines.push(format!("{label}: {url}"));
        lines.push(String::new());
    }
    if let Some(sig) = &content.signature {
        lines.push("--".into());
        lines.push("Trân trọng,".into());
        lines.push(sig.name.clone());
        lines.push(sig.title.clone());
        let contact: Vec<&str> = [sig.email.as_deref(), sig.url.as_deref()]
            .into_iter()
            .flatten()
            .filter(|s| !s.is_empty())
            .collect();
        if !contact.is_empty() {
            lines.push(contact.join(" · "));
        }
    }
    if !content.footer.is_empty() {
        lines.push(String::new());
        lines.push(content.footer.clone());
    }
    lines.join("\n").trim_end().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn no_style_attribute_contains_quotes_and_no_svg() {
        let content = EmailContent {
            preheader: "Mã xác thực đăng nhập".into(),
            title: "Mã xác thực đăng nhập".into(),
            paragraphs: vec!["Xin chào <script>alert(1)</script>.".into()],
            rows: vec![
                Row::new("Tài khoản", "quannt39"),
                Row::mailto("Email", "quannt39@example.com"),
            ],
            credentials: vec![Row::new("Mã xác thực", "265240"), Row::new("Hiệu lực", "5 phút")],
            quote_label: Some("Lời nhắn".into()),
            quote: Some("Cần cấp tài khoản\ncho dự án mới".into()),
            notice: Some("Mã chỉ dùng được một lần.".into()),
            button: Some(("Mở InfraPlot".into(), "https://infra.example.com/login".into())),
            signature: Some(Signature {
                name: "InfraPlot Security".into(),
                title: "Xác thực đăng nhập tự động".into(),
                email: Some("admin@example.com".into()),
                url: Some("https://infra.example.com".into()),
            }),
            footer: "Email tự động từ InfraPlot.".into(),
        };
        let brand = Brand::from_theme("#7c3aed", Some(format!("cid:{LOGO_CID}")));
        let (text, html) = render(&brand, &content);
        assert!(html.contains(&brand.primary));
        assert!(html.contains("cid:infraplot-logo"));
        assert_eq!(Brand::from_theme("crimson", None).primary, "#dc2626");
        assert_eq!(Brand::from_theme("crimson", None).tint, "#fceaea");
        assert!(text.contains("265240"));
        assert!(html.contains("265240"));
        assert!(!html.contains("<script>"));
        assert!(html.contains("&lt;script&gt;"));
        assert!(!html.to_lowercase().contains("<svg"));
        // Verify no single quote inside any style="..." attribute.
        let mut rest = html.as_str();
        while let Some(pos) = rest.find("style=\"") {
            let after = &rest[pos + 7..];
            let end = after.find('"').expect("closing quote for style");
            let style = &after[..end];
            assert!(!style.contains('\''), "style contains quote: {style}");
            rest = &after[end + 1..];
        }
    }
}
