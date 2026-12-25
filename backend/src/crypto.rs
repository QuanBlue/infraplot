//! Encryption of values that must be readable later, such as two-factor secrets.

use aes_gcm::{
    Aes256Gcm, Key, Nonce,
    aead::{Aead, KeyInit, Payload},
};

use crate::{
    error::{ApiError, ApiResult},
    security::random_bytes,
};

const FORMAT: u8 = 1;
const NONCE: usize = 12;

/// The key lives in its own file: neither the database nor a backup contains it.
#[derive(Clone)]
pub struct Cipher(Aes256Gcm);

impl Cipher {
    /// Reads 64 hexadecimal characters, as printed by `infraplot generate-key`.
    pub fn from_hex(text: &str) -> Result<Self, &'static str> {
        let bytes = hex::decode(text.trim()).map_err(|_| "the key is not hexadecimal")?;
        if bytes.len() != 32 {
            return Err("the key must be 64 hexadecimal characters");
        }
        Ok(Self(Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(&bytes))))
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
}
