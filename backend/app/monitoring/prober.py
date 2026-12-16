import time
import httpx
from app.security.guardrails import validate_safe_monitor_url


async def probe_http_endpoint(url: str, timeout_ms: int = 5000) -> dict:
    safe_url = validate_safe_monitor_url(url)
    start = time.perf_counter()
    try:
        async with httpx.AsyncClient(timeout=timeout_ms / 1000.0, follow_redirects=False) as client:
            resp = await client.get(safe_url, headers={"User-Agent": "DeployMind-Prober/1.0"})
            elapsed_ms = round((time.perf_counter() - start) * 1000)
            ok = 200 <= resp.status_code < 400
            return {
                "ok": ok,
                "status_code": resp.status_code,
                "response_ms": elapsed_ms,
                "error_message": "" if ok else f"HTTP {resp.status_code}",
            }
    except Exception as exc:
        elapsed_ms = round((time.perf_counter() - start) * 1000)
        return {
            "ok": False,
            "status_code": None,
            "response_ms": elapsed_ms,
            "error_message": str(exc),
        }
