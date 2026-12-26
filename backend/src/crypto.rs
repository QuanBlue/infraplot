//! Encryption of values that must be readable later, such as two-factor secrets.

use aes_gcm::{
    Aes256Gcm, Key, Nonce,
    aead::{Aead, KeyInit, Payload},
};

use crate::{
    error::{ApiError, ApiResult},
    security::random_bytes,
};

use data_encoding::BASE64;
use hmac::{Hmac, Mac};
use serde_json::{Value, json};
use sha2::Sha256;

pub const TEXT_PREFIX: &str = "enc:v1:";

pub fn is_encrypted_text(s: &str) -> bool {
    s.starts_with(TEXT_PREFIX)
}

pub fn is_encrypted_json(v: &Value) -> bool {
    v.as_object().is_some_and(|o| {
        o.len() == 1 && o.get("_enc").and_then(Value::as_str).is_some_and(is_encrypted_text)
    })
}

fn mac(key: &[u8], parts: &[&[u8]]) -> [u8; 32] {
    let mut h = <Hmac<Sha256> as Mac>::new_from_slice(key).expect("HMAC permits any key length");
    for bytes in parts {
        h.update(bytes);
    }
    h.finalize().into_bytes().into()
}

pub(crate) const FORMAT: u8 = 1;
const NONCE: usize = 12;

/// The key lives in its own file: neither the database nor a backup contains it.
#[derive(Clone)]
pub struct Cipher(Aes256Gcm, [u8; 32]);

impl Cipher {
    /// Reads 64 hexadecimal characters, as printed by `infraplot generate-key`.
    pub fn from_hex(text: &str) -> Result<Self, &'static str> {
        let bytes = hex::decode(text.trim()).map_err(|_| "the key is not hexadecimal")?;
        if bytes.len() != 32 {
            return Err("the key must be 64 hexadecimal characters");
        }
        // RFC 5869, absent salt and one SHA-256 output block.
        let prk = mac(&[0; 32], &[&bytes]);
        let index_key = mac(&prk, &[b"infraplot-blind-index-v1", &[1]]);
        Ok(Self(Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(&bytes)), index_key))
    }

    pub fn blind_index(&self, context: &str, normalized_value: &str) -> [u8; 32] {
        mac(&self.1, &[context.as_bytes(), &[0], normalized_value.as_bytes()])
    }

    pub fn encrypt_text(&self, context: &str, plaintext: &str) -> ApiResult<String> {
        Ok(format!("{TEXT_PREFIX}{}", BASE64.encode(&self.encrypt(context, plaintext.as_bytes())?)))
    }

    pub fn decrypt_text(&self, context: &str, stored: &str) -> ApiResult<String> {
        let encoded = stored
            .strip_prefix(TEXT_PREFIX)
            .ok_or_else(|| ApiError::internal("missing encrypted text envelope"))?;
        let bytes = BASE64.decode(encoded.as_bytes()).map_err(ApiError::internal)?;
        String::from_utf8(self.decrypt(context, &bytes)?).map_err(ApiError::internal)
    }

    pub fn decrypt_text_compat(&self, context: &str, stored: &str) -> ApiResult<String> {
        if is_encrypted_text(stored) {
            self.decrypt_text(context, stored)
        } else {
            Ok(stored.to_owned())
        }
    }

    pub fn encrypt_opt(&self, context: &str, value: Option<&str>) -> ApiResult<Option<String>> {
        value.map(|s| self.encrypt_text(context, s)).transpose()
    }

    pub fn decrypt_opt(&self, context: &str, value: Option<&str>) -> ApiResult<Option<String>> {
        value.map(|s| self.decrypt_text(context, s)).transpose()
    }

    pub fn encrypt_json(&self, context: &str, value: &Value) -> ApiResult<Value> {
        let plain = serde_json::to_string(value).map_err(ApiError::internal)?;
        Ok(json!({"_enc": self.encrypt_text(context, &plain)?}))
    }

    pub fn decrypt_json(&self, context: &str, stored: &Value) -> ApiResult<Value> {
        if !is_encrypted_json(stored) {
            return Err(ApiError::internal("invalid encrypted JSON envelope"));
        }
        let plain = self.decrypt_text(context, stored["_enc"].as_str().unwrap())?;
        serde_json::from_str(&plain).map_err(ApiError::internal)
    }

    /// `context` says what the value is and whose it is. Decrypting with another
    /// context fails, so an encrypted value cannot be moved to a different row.
    pub fn encrypt(&self, context: &str, plain: &[u8]) -> ApiResult<Vec<u8>> {
        let nonce = random_bytes::<NONCE>();
        let payload = Payload { msg: plain, aad: context.as_bytes() };
        let sealed = self
            .0
            .encrypt(Nonce::from_slice(&nonce), payload)
            .map_err(|_| ApiError::internal("encryption failed"))?;
        Ok([&[FORMAT][..], &nonce, &sealed].concat())
    }

    pub fn decrypt(&self, context: &str, stored: &[u8]) -> ApiResult<Vec<u8>> {
        let failed = || ApiError::internal("decryption failed: wrong key or damaged data");
        if stored.len() <= 1 + NONCE || stored[0] != FORMAT {
            return Err(failed());
        }
        let (nonce, sealed) = stored[1..].split_at(NONCE);
        let payload = Payload { msg: sealed, aad: context.as_bytes() };
        self.0.decrypt(Nonce::from_slice(nonce), payload).map_err(|_| failed())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn values_are_bound_to_key_and_context() {
        let cipher = Cipher::from_hex(&"ab".repeat(32)).unwrap();
        let sealed = cipher.encrypt("totp:1", b"secret").unwrap();
        assert_eq!(cipher.decrypt("totp:1", &sealed).unwrap(), b"secret");
        assert!(cipher.decrypt("totp:2", &sealed).is_err());
        assert!(cipher.decrypt("totp:1", &sealed[..5]).is_err());
        let other = Cipher::from_hex(&"cd".repeat(32)).unwrap();
        assert!(other.decrypt("totp:1", &sealed).is_err());
        assert!(Cipher::from_hex("abcd").is_err());
    }

    #[test]
    fn envelopes_are_strict_and_bound_to_row_and_field() {
        let c = Cipher::from_hex(&"ab".repeat(32)).unwrap();
        let wrong = Cipher::from_hex(&"cd".repeat(32)).unwrap();
        let ctx = "servers.name:1";
        for plain in ["", "Hà Nội", "enc:v1:plaintext"] {
            let sealed = c.encrypt_text(ctx, plain).unwrap();
            assert!(is_encrypted_text(&sealed));
            assert_ne!(sealed, c.encrypt_text(ctx, plain).unwrap());
            assert_eq!(c.decrypt_text_compat(ctx, &sealed).unwrap(), plain);
            assert!(c.decrypt_text("servers.name:2", &sealed).is_err());
            assert!(c.decrypt_text("servers.note:1", &sealed).is_err());
            assert!(wrong.decrypt_text(ctx, &sealed).is_err());
        }
        assert!(c.decrypt_text(ctx, "legacy").is_err());
        assert_eq!(c.decrypt_text_compat(ctx, "legacy").unwrap(), "legacy");
        assert!(c.decrypt_text_compat(ctx, "enc:v1:!").is_err());
        for v in [None, Some(""), Some("name")] {
            let sealed = c.encrypt_opt(ctx, v).unwrap();
            assert_eq!(c.decrypt_opt(ctx, sealed.as_deref()).unwrap().as_deref(), v);
        }
        for v in [json!(null), json!([1,false,{"name":"test"}]), json!({"_enc":"literal"})] {
            let sealed = c.encrypt_json(ctx, &v).unwrap();
            assert!(is_encrypted_json(&sealed));
            assert_eq!(c.decrypt_json(ctx, &sealed).unwrap(), v);
            assert!(c.decrypt_json("other", &sealed).is_err());
            assert!(wrong.decrypt_json(ctx, &sealed).is_err());
        }
        assert!(c.decrypt_json(ctx, &json!({"_enc":"clear"})).is_err());
    }

    #[test]
    fn indexes_are_deterministic_and_separated() {
        let c = Cipher::from_hex(&"ab".repeat(32)).unwrap();
        let idx = c.blind_index("projects.code", "abc");
        assert_eq!(
            hex::encode(idx),
            "608863262a13dff29ba2a4499078cfea873f428963b27a10fd03fc7fc18de535"
        );
        assert_eq!(idx, c.blind_index("projects.code", "abc"));
        assert_ne!(idx, c.blind_index("projects.code", "abcd"));
        assert_ne!(idx, c.blind_index("assets.tag", "abc"));
        assert_ne!(
            idx,
            Cipher::from_hex(&"cd".repeat(32)).unwrap().blind_index("projects.code", "abc")
        );
    }
}
