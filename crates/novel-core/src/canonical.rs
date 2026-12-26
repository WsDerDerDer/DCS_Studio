use sha2::{Digest, Sha256};
use unicode_normalization::UnicodeNormalization;

/// Canonicalize novel text per DCS v1.2 contract:
/// 1. Strip zero-width space (\u{200B}) and BOM (\u{FEFF})
/// 2. Normalize to UTF-8 NFC
/// 3. Normalize CRLF/CR to LF (\n)
/// 4. Trim trailing spaces/tabs per line
pub fn canonicalize(input: &str) -> String {
    let cleaned: String = input
        .chars()
        .filter(|&c| c != '\u{200B}' && c != '\u{FEFF}')
        .collect();
    let nfc: String = cleaned.nfc().collect();
    let lf = nfc.replace("\r\n", "\n").replace('\r', "\n");
    lf.split('\n')
        .map(|line| line.trim_end_matches(|c| c == ' ' || c == '\t'))
        .collect::<Vec<_>>()
        .join("\n")
}

/// Full 64-char lowercase hex SHA-256 over canonical text (DB SSOT hash).
pub fn sha256_hex(canonical_text: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(canonical_text.as_bytes());
    hex::encode(hasher.finalize())
}

/// 12-char prefix used strictly for human-readable Markdown export anchors.
pub fn md_anchor_hash(full_sha256: &str) -> &str {
    &full_sha256[..full_sha256.len().min(12)]
}

/// Count CJK + non-whitespace word count (for novel chapter metrics).
pub fn count_novel_words(canonical_text: &str) -> usize {
    canonical_text
        .chars()
        .filter(|c| !c.is_whitespace())
        .count()
}

/// Map Unicode Code Point half-open interval [start_cp, end_cp) to UTF-8 byte range.
pub fn cp_range_to_utf8_bytes(s: &str, start_cp: usize, end_cp: usize) -> Option<(usize, usize)> {
    if start_cp > end_cp {
        return None;
    }
    let mut start_byte = None;
    let mut end_byte = None;
    for (cp_idx, (byte_idx, _)) in s.char_indices().enumerate() {
        if cp_idx == start_cp {
            start_byte = Some(byte_idx);
        }
        if cp_idx == end_cp {
            end_byte = Some(byte_idx);
            break;
        }
    }
    let total_cp = s.chars().count();
    if start_cp == total_cp {
        start_byte = Some(s.len());
    }
    if end_cp == total_cp {
        end_byte = Some(s.len());
    }
    Some((start_byte?, end_byte?))
}

/// Map Unicode Code Point index to UTF-16 code unit index (for JS/ProseMirror interop).
pub fn cp_to_utf16_unit(s: &str, target_cp: usize) -> Option<usize> {
    let mut utf16_units = 0usize;
    for (cp_idx, ch) in s.chars().enumerate() {
        if cp_idx == target_cp {
            return Some(utf16_units);
        }
        utf16_units += ch.len_utf16();
    }
    if target_cp == s.chars().count() {
        Some(utf16_units)
    } else {
        None
    }
}

/// Map UTF-16 code unit index to Unicode Code Point index (returns None if inside surrogate pair).
pub fn utf16_unit_to_cp(s: &str, target_utf16: usize) -> Option<usize> {
    let mut utf16_units = 0usize;
    for (cp_idx, ch) in s.chars().enumerate() {
        if utf16_units == target_utf16 {
            return Some(cp_idx);
        }
        if utf16_units > target_utf16 {
            return None; // Split inside surrogate pair
        }
        utf16_units += ch.len_utf16();
    }
    if utf16_units == target_utf16 {
        Some(s.chars().count())
    } else {
        None
    }
}

/// Extract 16-code-point prefix_ctx and suffix_ctx around [start_cp, end_cp).
pub fn extract_context_16cp(s: &str, start_cp: usize, end_cp: usize) -> Option<(String, String)> {
    let chars: Vec<char> = s.chars().collect();
    if start_cp > end_cp || end_cp > chars.len() {
        return None;
    }
    let pre_start = start_cp.saturating_sub(16);
    let suf_end = (end_cp + 16).min(chars.len());
    let prefix: String = chars[pre_start..start_cp].iter().collect();
    let suffix: String = chars[end_cp..suf_end].iter().collect();
    Some((prefix, suffix))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_canonicalize_strips_zero_width_and_normalizes_newlines() {
        let raw = "\u{FEFF}林渊拔出\u{200B}玄铁剑   \r\n剑气如虹\t\r";
        let canon = canonicalize(raw);
        assert_eq!(canon, "林渊拔出玄铁剑\n剑气如虹\n");
        assert_eq!(sha256_hex(&canon).len(), 64);
    }

    #[test]
    fn test_cp_utf16_surrogate_roundtrip() {
        // Contains Emoji (🔥 = 2 UTF-16 units) and CJK Ext-B (𠀀 = 2 UTF-16 units)
        let s = "剑🔥𠀀气";
        assert_eq!(cp_to_utf16_unit(s, 0), Some(0));
        assert_eq!(cp_to_utf16_unit(s, 1), Some(1));
        assert_eq!(cp_to_utf16_unit(s, 2), Some(3)); // after 🔥
        assert_eq!(cp_to_utf16_unit(s, 3), Some(5)); // after 𠀀
        assert_eq!(utf16_unit_to_cp(s, 3), Some(2));
        assert_eq!(utf16_unit_to_cp(s, 2), None); // inside surrogate pair
        let (b0, b1) = cp_range_to_utf8_bytes(s, 1, 3).unwrap();
        assert_eq!(&s[b0..b1], "🔥𠀀");
    }
}
