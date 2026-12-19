import ipaddress
import re
import socket
from pathlib import Path
from urllib.parse import urlparse


SECRET_PATTERNS = [
    (re.compile(r"ghp_[A-Za-z0-9]{20,}"), "[REDACTED_GITHUB_TOKEN]"),
    (re.compile(r"gho_[A-Za-z0-9]{20,}"), "[REDACTED_GITHUB_OAUTH]"),
    (re.compile(r"ghs_[A-Za-z0-9]{20,}"), "[REDACTED_GITHUB_APP_TOKEN]"),
    (re.compile(r"ghu_[A-Za-z0-9]{20,}"), "[REDACTED_GITHUB_USER_TOKEN]"),
    (re.compile(r"ghr_[A-Za-z0-9]{20,}"), "[REDACTED_GITHUB_REFRESH_TOKEN]"),
    (re.compile(r"github_pat_[A-Za-z0-9_]{20,}"), "[REDACTED_GITHUB_PAT]"),
    (re.compile(r"AIza[0-9A-Za-z_-]{20,}"), "[REDACTED_GOOGLE_API_KEY]"),
    (re.compile(r"sk-[A-Za-z0-9_-]{20,}"), "[REDACTED_API_KEY]"),
    (re.compile(r"AKIA[0-9A-Z]{16}"), "[REDACTED_AWS_KEY]"),
    (re.compile(r"Bearer\s+[A-Za-z0-9\-._~+/]+=*", re.IGNORECASE), "Bearer [REDACTED_TOKEN]"),
    (re.compile(r"-----BEGIN [A-Z ]+ PRIVATE KEY-----[\s\S]*?-----END [A-Z ]+ PRIVATE KEY-----"), "[REDACTED_PRIVATE_KEY_BLOCK]"),
]


def redact_secrets(text: str) -> str:
    if not text:
        return ""
    result = text
    for pattern, replacement in SECRET_PATTERNS:
        result = pattern.sub(replacement, result)
    return result


def resolve_safe_path(base_dir: str | Path, relative_target: str) -> Path:
    if "\x00" in relative_target:
        raise ValueError("Path traversal blocked: null byte in target path")
    base = Path(base_dir).resolve()
    cleaned = relative_target.lstrip("/\\")
    candidate = (base / cleaned).resolve()
    if candidate != base and base not in candidate.parents:
        raise ValueError(f"Path traversal blocked: {relative_target}")
    return candidate


def sanitize_for_llm(untrusted_text: str, source_label: str, max_chars: int = 6000) -> str:
    redacted = redact_secrets(untrusted_text)
    if len(redacted) > max_chars:
        redacted = f"{redacted[:max_chars]}\n... [truncated]"
    redacted = re.sub(r"</?untrusted_data[^>]*>", "[TAG_STRIPPED]", redacted, flags=re.IGNORECASE)
    safe_label = source_label.replace('"', "")
    return f'<untrusted_data source="{safe_label}">\n{redacted}\n</untrusted_data>'


def validate_safe_monitor_url(raw_url: str) -> str:
    parsed = urlparse(raw_url.strip())
    if parsed.scheme not in {"http", "https"}:
        raise ValueError("Only http and https URLs are permitted")
    host = (parsed.hostname or "").lower()
    if not host or host in {"localhost", "metadata.google.internal"} or host.endswith((".local", ".internal")):
        raise ValueError("Loopback and internal hostnames are blocked")

    try:
        infos = socket.getaddrinfo(host, None)
        for info in infos:
            ip_obj = ipaddress.ip_address(info[4][0])
            if ip_obj.is_private or ip_obj.is_loopback or ip_obj.is_link_local or ip_obj.is_multicast:
                raise ValueError(f"Blocked private or metadata IP address: {ip_obj}")
    except socket.gaierror as exc:
        raise ValueError(f"DNS lookup failed for {host}: {exc}") from exc

    return parsed.geturl()
