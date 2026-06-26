//! API key resolution for providers.
//!
//! `flown_ai::get_env_api_key` only knows Anthropic + OpenAI. For every other
//! provider we read a convention-named env var (`{PROVIDER_UPPER}_API_KEY`),
//! matching the existing agent example (`DEEPSEEK_API_KEY`). Settings-stored
//! keys are a follow-up; this module is the single seam.
use flown_ai::{Model, Provider, get_env_api_key};
use std::collections::HashMap;

/// Resolve an API key (+ optional extra headers) for a model's provider.
///
/// Returns `(api_key, headers)`. `headers` is currently always `None`; it
/// exists so a future settings store can inject provider-specific auth
/// headers without changing the `GetApiKeyAndHeadersFn` signature.
pub fn get_api_key_and_headers(model: &Model) -> Option<(String, Option<HashMap<String, String>>)> {
    // 1. Built-in lookup (Anthropic / OpenAI).
    if let Some(key) = get_env_api_key(&model.provider) {
        return Some((key, None));
    }
    // 2. Convention env var: uppercase provider id + _API_KEY.
    let provider_name = match &model.provider {
        Provider::Known(k) => k.to_string(),
        Provider::Custom(s) => s.clone(),
    };
    let var = convention_env_var(&provider_name);
    if let Ok(value) = std::env::var(&var) {
        if !value.trim().is_empty() {
            return Some((value, None));
        }
    }
    None
}

/// Compute the convention env-var name for a provider id.
/// e.g. "deepseek" -> "DEEPSEEK_API_KEY", "zai-coding-cn" -> "ZAI_CODING_CN_API_KEY".
pub fn convention_env_var(provider: &str) -> String {
    let upper: String = provider
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() {
                c.to_ascii_uppercase()
            } else {
                '_'
            }
        })
        .collect();
    format!("{upper}_API_KEY")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn convention_var_normalizes() {
        assert_eq!(convention_env_var("deepseek"), "DEEPSEEK_API_KEY");
        assert_eq!(convention_env_var("zai-coding-cn"), "ZAI_CODING_CN_API_KEY");
    }
}
