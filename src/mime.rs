//! File type detection. The MIME type is always derived server-side from the
//! extension; the client-provided Content-Type is never trusted.

pub struct FileKind {
    pub mime: &'static str,
    pub category: &'static str,
    /// Safe to render inline in the browser (still served with a sandbox CSP).
    pub inline: bool,
    /// Plain-text document that can be edited in the browser.
    pub text: bool,
}

pub fn extension(name: &str) -> String {
    match name.rsplit_once('.') {
        Some((stem, ext)) if !stem.is_empty() => ext.to_ascii_lowercase(),
        _ => String::new(),
    }
}

pub fn detect(name: &str) -> FileKind {
    let ext = extension(name);
    let k = |mime, category, inline, text| FileKind { mime, category, inline, text };
    match ext.as_str() {
        // Images
        "png" => k("image/png", "image", true, false),
        "jpg" | "jpeg" => k("image/jpeg", "image", true, false),
        "gif" => k("image/gif", "image", true, false),
        "webp" => k("image/webp", "image", true, false),
        "avif" => k("image/avif", "image", true, false),
        "bmp" => k("image/bmp", "image", true, false),
        "ico" => k("image/x-icon", "image", true, false),
        "svg" => k("image/svg+xml", "image", true, false),
        // Audio / video
        "mp4" | "m4v" => k("video/mp4", "media", true, false),
        "webm" => k("video/webm", "media", true, false),
        "mov" => k("video/quicktime", "media", true, false),
        "ogv" => k("video/ogg", "media", true, false),
        "mp3" => k("audio/mpeg", "media", true, false),
        "wav" => k("audio/wav", "media", true, false),
        "ogg" | "oga" => k("audio/ogg", "media", true, false),
        "m4a" => k("audio/mp4", "media", true, false),
        "aac" => k("audio/aac", "media", true, false),
        "flac" => k("audio/flac", "media", true, false),
        "mkv" => k("video/x-matroska", "media", false, false),
        "avi" => k("video/x-msvideo", "media", false, false),
        // Documents
        "pdf" => k("application/pdf", "document", true, false),
        "doc" => k("application/msword", "document", false, false),
        "docx" => {
            k("application/vnd.openxmlformats-officedocument.wordprocessingml.document", "document", false, false)
        }
        "ppt" => k("application/vnd.ms-powerpoint", "document", false, false),
        "pptx" => {
            k("application/vnd.openxmlformats-officedocument.presentationml.presentation", "document", false, false)
        }
        "odt" => k("application/vnd.oasis.opendocument.text", "document", false, false),
        "rtf" => k("application/rtf", "document", false, false),
        // Data & archives
        "xls" => k("application/vnd.ms-excel", "data", false, false),
        "xlsx" => k("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "data", false, false),
        "ods" => k("application/vnd.oasis.opendocument.spreadsheet", "data", false, false),
        "zip" => k("application/zip", "data", false, false),
        "rar" => k("application/vnd.rar", "data", false, false),
        "7z" => k("application/x-7z-compressed", "data", false, false),
        "tar" => k("application/x-tar", "data", false, false),
        "gz" | "tgz" => k("application/gzip", "data", false, false),
        "sqlite" | "db" => k("application/vnd.sqlite3", "data", false, false),
        "csv" | "tsv" => k("text/plain; charset=utf-8", "data", true, true),
        "json" | "xml" | "sql" | "yml" | "yaml" | "toml" => k("text/plain; charset=utf-8", "data", true, true),
        // Text / code — always served as text/plain so it can never execute.
        "txt" | "md" | "markdown" | "log" | "ini" | "conf" | "cfg" | "env" | "js" | "mjs" | "ts" | "tsx" | "jsx"
        | "html" | "htm" | "css" | "scss" | "py" | "rb" | "go" | "rs" | "java" | "kt" | "c" | "h" | "cpp" | "hpp"
        | "cs" | "php" | "sh" | "bash" | "zsh" | "ps1" | "bat" | "dockerfile" | "gitignore" => {
            k("text/plain; charset=utf-8", "document", true, true)
        }
        _ => k("application/octet-stream", "document", false, false),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn html_is_never_served_as_html() {
        let k = detect("evil.html");
        assert!(k.mime.starts_with("text/plain"));
        assert!(k.text);
    }

    #[test]
    fn unknown_is_download_only() {
        let k = detect("program.exe");
        assert_eq!(k.mime, "application/octet-stream");
        assert!(!k.inline);
    }

    #[test]
    fn extension_parsing() {
        assert_eq!(extension("Foto.JPG"), "jpg");
        assert_eq!(extension(".bashrc"), "");
        assert_eq!(extension("noext"), "");
    }
}
