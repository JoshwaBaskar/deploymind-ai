from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from app.core.config import settings
from app.deployment.adapters import analyze_deployment_targets
from app.security.guardrails import resolve_safe_path, validate_safe_monitor_url
from pathlib import Path

app = FastAPI(title=settings.app_name, version="1.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:3000", "http://localhost:5173"],
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Content-Type", "Authorization", "X-CSRF-Token"],
)


@app.get("/api/health")
def health_check():
    return {"status": "ok", "service": "deploymind-fastapi", "llm_provider": settings.llm_provider}


@app.post("/api/projects/{project_id}/deployment/analyze")
def analyze_deployment(project_id: int, workspace_path: str):
    if project_id <= 0:
        raise HTTPException(status_code=400, detail="Invalid project_id")
    try:
        root = resolve_safe_path(settings.workspace_dir, workspace_path)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if not root.is_dir():
        raise HTTPException(status_code=404, detail="Workspace directory not found")
    files = [
        p.relative_to(root).as_posix()
        for p in root.rglob("*")
        if p.is_file() and ".git" not in p.parts
    ]
    return analyze_deployment_targets(root, files, [])


@app.post("/api/monitoring/validate")
def validate_monitor_endpoint(url: str):
    try:
        safe_url = validate_safe_monitor_url(url)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"valid": True, "url": safe_url}


@app.websocket("/ws/agent/{task_id}")
async def agent_stream(websocket: WebSocket, task_id: str):
    token = websocket.query_params.get("token", "")
    if not token or len(token) < 16:
        await websocket.close(code=1008)
        return
    await websocket.accept()
    try:
        await websocket.send_json({"event": "connected", "task_id": task_id})
        while True:
            _ = await websocket.receive_text()
    except WebSocketDisconnect:
        pass
