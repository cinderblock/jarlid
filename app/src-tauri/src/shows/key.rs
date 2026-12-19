//! The listener's own JamBase key, in the Windows Credential Manager beside their Pandora login
//! (`engine::credentials`). It never goes to the page, a settings file, or a log.

/// Shown to the listener in Windows' credential UI.
const SERVICE: &str = "Jarlid (JamBase)";
const ACCOUNT: &str = "api-key";

fn entry() -> Result<keyring::Entry, String> {
    keyring::Entry::new(SERVICE, ACCOUNT).map_err(failed)
}

fn failed(e: keyring::Error) -> String {
    format!("Windows' credential store isn't available: {e}")
}

/// `None` until one is saved, which is the normal state.
pub fn load() -> Result<Option<String>, String> {
    match entry()?.get_password() {
        Ok(key) => Ok(Some(key)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(failed(e)),
    }
}

pub fn store(key: &str) -> Result<(), String> {
    entry()?.set_password(key).map_err(failed)
}

pub fn clear() -> Result<(), String> {
    match entry()?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(failed(e)),
    }
}
