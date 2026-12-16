import hashlib
import hmac
import httpx


GITHUB_API = "https://api.github.com"


async def list_user_repositories(token: str) -> list:
    async with httpx.AsyncClient(timeout=15.0) as client:
        resp = await client.get(
            f"{GITHUB_API}/user/repos?sort=updated&per_page=30",
            headers={
                "Accept": "application/vnd.github+json",
                "Authorization": f"Bearer {token}",
                "User-Agent": "DeployMind-AI/1.0",
            },
        )
        resp.raise_for_status()
        return resp.json()


def verify_webhook_signature(payload: bytes, signature_header: str, secret: str) -> bool:
    if not secret or not signature_header:
        return False
    expected = "sha256=" + hmac.new(secret.encode("utf-8"), payload, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, signature_header)
