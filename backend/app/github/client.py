import asyncio
import hashlib
import hmac
import httpx


GITHUB_API = "https://api.github.com"
GITHUB_API_VERSION = "2022-11-28"
MAX_RETRY_ATTEMPTS = 3
MAX_AUTO_WAIT_SEC = 15.0


class GitHubRateLimitError(RuntimeError):
    def __init__(self, message: str, retry_after: float | None = None):
        super().__init__(message)
        self.retry_after = retry_after


def _parse_retry_after(raw: str | None) -> float | None:
    if not raw:
        return None
    try:
        val = float(raw.strip())
        return max(0.0, val)
    except ValueError:
        return None


async def list_user_repositories(token: str) -> list:
    headers = {
        "Accept": "application/vnd.github+json",
        "Authorization": f"Bearer {token}",
        "User-Agent": "DeployMind-AI/1.0",
        "X-GitHub-Api-Version": GITHUB_API_VERSION,
    }
    async with httpx.AsyncClient(timeout=20.0) as client:
        for attempt in range(1, MAX_RETRY_ATTEMPTS + 1):
            resp = await client.get(
                f"{GITHUB_API}/user/repos?sort=updated&per_page=100",
                headers=headers,
            )
            if resp.status_code < 400:
                return resp.json()

            retry_after = _parse_retry_after(resp.headers.get("retry-after"))
            is_rate_limit = resp.status_code == 429 or (
                resp.status_code == 403 and resp.headers.get("x-ratelimit-remaining") == "0"
            )
            if is_rate_limit:
                if attempt >= MAX_RETRY_ATTEMPTS or (retry_after is not None and retry_after > MAX_AUTO_WAIT_SEC):
                    raise GitHubRateLimitError(
                        f"GitHub rate limit reached (HTTP {resp.status_code}).",
                        retry_after=retry_after,
                    )
                await asyncio.sleep(retry_after if retry_after is not None else min(8.0, 2.0 ** (attempt - 1)))
                continue

            if resp.status_code in {502, 503, 504} and attempt < MAX_RETRY_ATTEMPTS:
                await asyncio.sleep(1.0 * attempt)
                continue

            resp.raise_for_status()
    return []


def verify_webhook_signature(payload: bytes, signature_header: str, secret: str) -> bool:
    if not secret or not signature_header:
        return False
    expected = "sha256=" + hmac.new(secret.encode("utf-8"), payload, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, signature_header)
