use std::collections::HashMap;
use std::fmt;
use std::sync::RwLock;

use thiserror::Error;

const KEYRING_SERVICE: &str = "com.dcs.studio";

#[derive(Debug, Error)]
pub enum SecretStoreError {
    #[error("invalid secret slot id: {0}")]
    InvalidSlotId(String),
    #[error("secret value must not be empty")]
    EmptySecret,
    #[error("secret store lock poisoned")]
    LockPoisoned,
    #[error("missing api key for slot: {0}")]
    MissingSecret(String),
}

/// Validates slot identifiers (`writing_pro`, `logic_fast`, `utility_lite`, etc.)
/// so they are safe for environment variable lookup and OS Keychain account names.
pub fn validate_slot_id(slot_id: &str) -> Result<String, SecretStoreError> {
    let trimmed = slot_id.trim();
    if trimmed.is_empty()
        || !trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        return Err(SecretStoreError::InvalidSlotId(trimmed.to_string()));
    }
    Ok(trimmed.to_ascii_lowercase())
}

fn env_var_name(normalized_slot: &str) -> String {
    format!(
        "DCS_API_KEY_{}",
        normalized_slot.replace('-', "_").to_ascii_uppercase()
    )
}

fn keyring_account(normalized_slot: &str) -> String {
    format!("slot:{normalized_slot}")
}

/// Abstract BYOK secret store.
/// API keys MUST NEVER be returned to the frontend WebView or written into `.nproj` / SQLite.
pub trait SecretStore: Send + Sync {
    fn set_secret(&self, slot_id: &str, secret: &str) -> Result<(), SecretStoreError>;
    fn get_secret(&self, slot_id: &str) -> Result<Option<String>, SecretStoreError>;
    fn delete_secret(&self, slot_id: &str) -> Result<(), SecretStoreError>;

    fn has_secret(&self, slot_id: &str) -> Result<bool, SecretStoreError> {
        Ok(self.get_secret(slot_id)?.is_some())
    }
}

/// Local isolated secret store backed by OS Keychain + in-memory cache:
/// - Writes persist to both OS Keychain (`com.dcs.studio` / `slot:<id>`) and memory cache.
/// - Reads check memory cache -> OS Keychain -> `DCS_API_KEY_<SLOT>` env var.
/// - Deletes remove from both OS Keychain and memory cache.
/// - Headless Linux CI / unavailable keyring gracefully degrades to in-memory without panicking.
///
/// `Debug` is manually implemented to guarantee plaintext keys are never logged.
pub struct LocalIsolatedSecretStore {
    vault: RwLock<HashMap<String, String>>,
}

impl Default for LocalIsolatedSecretStore {
    fn default() -> Self {
        Self::new()
    }
}

impl fmt::Debug for LocalIsolatedSecretStore {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let count = self.vault.read().map(|v| v.len()).unwrap_or(0);
        f.debug_struct("LocalIsolatedSecretStore")
            .field("stored_slots", &count)
            .finish()
    }
}

impl LocalIsolatedSecretStore {
    pub fn new() -> Self {
        Self {
            vault: RwLock::new(HashMap::new()),
        }
    }
}

impl SecretStore for LocalIsolatedSecretStore {
    fn set_secret(&self, slot_id: &str, secret: &str) -> Result<(), SecretStoreError> {
        let normalized = validate_slot_id(slot_id)?;
        let trimmed = secret.trim();
        if trimmed.is_empty() {
            return Err(SecretStoreError::EmptySecret);
        }
        // Persist to OS Keychain best-effort; never panic or log plaintext secret on headless CI.
        let account = keyring_account(&normalized);
        if let Ok(entry) = keyring::Entry::new(KEYRING_SERVICE, &account) {
            let _ = entry.set_password(trimmed);
        }
        let mut guard = self
            .vault
            .write()
            .map_err(|_| SecretStoreError::LockPoisoned)?;
        guard.insert(normalized, trimmed.to_string());
        Ok(())
    }

    fn get_secret(&self, slot_id: &str) -> Result<Option<String>, SecretStoreError> {
        let normalized = validate_slot_id(slot_id)?;
        {
            let guard = self
                .vault
                .read()
                .map_err(|_| SecretStoreError::LockPoisoned)?;
            if let Some(val) = guard.get(&normalized) {
                return Ok(Some(val.clone()));
            }
        }

        // Check OS Keychain next; cache back in memory if found.
        let account = keyring_account(&normalized);
        if let Ok(entry) = keyring::Entry::new(KEYRING_SERVICE, &account) {
            if let Ok(pw) = entry.get_password() {
                let trimmed = pw.trim();
                if !trimmed.is_empty() {
                    if let Ok(mut guard) = self.vault.write() {
                        guard.insert(normalized.clone(), trimmed.to_string());
                    }
                    return Ok(Some(trimmed.to_string()));
                }
            }
        }

        // Fall back to process environment variable `DCS_API_KEY_<SLOT>`.
        let key_name = env_var_name(&normalized);
        match std::env::var(&key_name) {
            Ok(v) if !v.trim().is_empty() => Ok(Some(v.trim().to_string())),
            _ => Ok(None),
        }
    }

    fn delete_secret(&self, slot_id: &str) -> Result<(), SecretStoreError> {
        let normalized = validate_slot_id(slot_id)?;
        let account = keyring_account(&normalized);
        if let Ok(entry) = keyring::Entry::new(KEYRING_SERVICE, &account) {
            let _ = entry.delete_credential();
        }
        let mut guard = self
            .vault
            .write()
            .map_err(|_| SecretStoreError::LockPoisoned)?;
        guard.remove(&normalized);
        Ok(())
    }
}

/// Convenience helper for removing a stored API key by slot identifier.
pub fn delete_api_key(store: &dyn SecretStore, slot_id: &str) -> Result<(), SecretStoreError> {
    store.delete_secret(slot_id)
}
