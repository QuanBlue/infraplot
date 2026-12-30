//! Reads the hidden inputs of a sign-in page, such as CSRF tokens. No scripts run, and nothing else
//! of the page is interpreted.

#[derive(Default)]
struct Form {
    hidden: Vec<(String, String)>,
    names: Vec<String>,
    password: bool,
}

/// Hidden inputs of the form that has the password field; without one, of the whole page.
pub(super) fn hidden(page: &str, password_field: &str) -> Vec<(String, String)> {
    // The first entry collects inputs outside any form.
    let mut forms = vec![Form::default()];
    let mut current = 0;
    let mut rest = page;
    while let Some(at) = rest.find('<') {
        rest = &rest[at..];
        if let Some(comment) = rest.strip_prefix("<!--") {
            rest = comment.split_once("-->").map_or("", |(_, after)| after);
            continue;
        }
        let Some((name, attributes, after)) = tag(rest) else {
            rest = &rest[1..];
            continue;
        };
        rest = after;
        match name.as_str() {
            "script" | "style" | "textarea" | "title" => {
                let end = format!("</{name}");
                let bytes = rest.as_bytes();
                let close = bytes
                    .windows(end.len())
                    .position(|w| w.eq_ignore_ascii_case(end.as_bytes()))
                    .unwrap_or(rest.len());
                rest = &rest[close..];
            }
            "form" => {
                forms.push(Form::default());
                current = forms.len() - 1;
            }
            "/form" => current = 0,
            "input" => {
                let get = |key: &str| {
                    attributes.iter().find(|(k, _)| k == key).map_or("", |(_, v)| v.as_str())
                };
                let kind = get("type").to_ascii_lowercase();
                let form = &mut forms[current];
                form.password |= kind == "password";
                if !get("name").is_empty() {
                    form.names.push(get("name").to_owned());
                    if kind == "hidden" {
                        form.hidden.push((get("name").to_owned(), get("value").to_owned()));
                    }
                }
            }
            _ => {}
        }
    }
    let chosen = forms
        .iter()
        .position(|f| f.names.iter().any(|n| n == password_field))
        .or_else(|| forms.iter().position(|f| f.password));
    match chosen {
        Some(index) => forms.swap_remove(index).hidden,
        None => forms.into_iter().flat_map(|f| f.hidden).collect(),
    }
}

type Tag<'a> = (String, Vec<(String, String)>, &'a str);

/// `text` starts with "<". Returns the lower-case name, the attributes and what follows the tag.
fn tag(text: &str) -> Option<Tag<'_>> {
    let mut rest = &text[1..];
    let end = rest.find(|c: char| c.is_ascii_whitespace() || c == '>').unwrap_or(rest.len());
    let name = rest[..end].trim_end_matches('/').to_ascii_lowercase();
    if !name.starts_with(|c: char| c.is_ascii_alphabetic() || c == '/') {
        return None;
    }
    rest = &rest[end..];
    let mut attributes = vec![];
    loop {
        rest = rest.trim_start_matches(|c: char| c.is_ascii_whitespace() || c == '/');
        if let Some(after) = rest.strip_prefix('>') {
            return Some((name, attributes, after));
        }
        if rest.is_empty() {
            return None;
        }
        let end = rest
            .find(|c: char| c.is_ascii_whitespace() || matches!(c, '=' | '>' | '/'))
            .unwrap_or(rest.len());
        let key = rest[..end].to_ascii_lowercase();
        // A stray "=" would otherwise never be passed.
        rest = if end == 0 { &rest[1..] } else { &rest[end..] };
        let mut value = "";
        if let Some(after) = rest.trim_start().strip_prefix('=') {
            let after = after.trim_start();
            if let Some(quote) = after.chars().next().filter(|c| matches!(c, '"' | '\'')) {
                (value, rest) = after[1..].split_once(quote)?;
            } else {
                let end = after
                    .find(|c: char| c.is_ascii_whitespace() || c == '>')
                    .unwrap_or(after.len());
                (value, rest) = after.split_at(end);
            }
        }
        attributes.push((key, decode(value)));
    }
}

/// The character references that appear in attribute values.
fn decode(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    let mut rest = value;
    while let Some(at) = rest.find('&') {
        out.push_str(&rest[..at]);
        rest = &rest[at..];
        let known = rest.get(1..).and_then(|r| r.split_once(';')).and_then(|(name, after)| {
            let c = match name {
                "amp" => '&',
                "lt" => '<',
                "gt" => '>',
                "quot" => '"',
                "apos" => '\'',
                _ => {
                    let number = name.strip_prefix('#')?;
                    let code = match number.strip_prefix(['x', 'X']) {
                        Some(hex) => u32::from_str_radix(hex, 16),
                        None => number.parse(),
                    };
                    char::from_u32(code.ok()?)?
                }
            };
            Some((c, after))
        });
        match known {
            Some((c, after)) => {
                out.push(c);
                rest = after;
            }
            None => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out + rest
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pairs(list: &[(&str, &str)]) -> Vec<(String, String)> {
        list.iter().map(|(a, b)| (a.to_string(), b.to_string())).collect()
    }

    #[test]
    fn takes_only_the_sign_in_form() {
        let page = r#"<!doctype html><title><input type=hidden name=t value=1></title>
            <!-- <input type="hidden" name="comment" value="1"> -->
            <script>if (a<b) document.write('<input type="hidden" name="script" value="1">')</script>
            <form action=/search><input type="hidden" name="q" value="1"><input name=term></form>
            <FORM method=post>
              <INPUT TYPE='hidden' NAME='_token' VALUE='a&amp;b&#43;c&#x3D;&unknown; >'/>
              <input type=hidden name=next value=/home>
              <input type="hidden" value="no name"><input disabled name="user">
              <input type="password" name="pass">
            </FORM>"#;
        let expected = pairs(&[("_token", "a&b+c=&unknown; >"), ("next", "/home")]);
        assert_eq!(hidden(page, "pass"), expected);
        // An unknown field name falls back to the form with a password input.
        assert_eq!(hidden(page, "other"), expected);
        assert_eq!(
            hidden(
                "<input type=hidden name=a value=1><form><input type=hidden name=b></form>",
                "p"
            ),
            pairs(&[("a", "1"), ("b", "")])
        );
    }

    #[test]
    fn broken_markup_ends() {
        for page in [
            "<",
            "<input",
            "<input name=\"x",
            "< input>",
            "<input = = >",
            "<!--",
            "<script>",
            "a < b <input type=hidden name=đ value=ệ",
            "<form =\"\"><é>",
        ] {
            assert!(hidden(page, "p").is_empty(), "{page}");
        }
    }
}
