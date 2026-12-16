from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from app.core.config import settings
from app.deployment.adapters import analyze_deployment_targets
from app.security.guardrails import validate_safe_monitor_url
from pathlib import Path

app = FastAPI(title=settings.app_name, version="1.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:3000"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/api/health")
def health_check():
    return {"status": "ok", "service": "deploymind-fastapi", "llm_provider": settings.llm_provider}


@app.post("/api/projects/{project_id}/deployment/analyze")
def analyze_deployment(project_id: int, workspace_path: str):
    root = Path(workspace_path).resolve()
    files = [str(p.relative_to(root)) for p in root.rglob("*") if p.is_file() and ".git" not in p.parts]
    return analyze_deployment_targets(root, files, [])


@app.post("/api/monitoring/validate")
def validate_monitor_endpoint(url: str):
    safe_url = validate_safe_monitor_url(url)
    return {"valid": True, "url": safe_url}


@app.websocket("/ws/agent/{task_id}")
async def agent_stream(websocket: WebSocket, task_id: str):
    await websocket.accept()
    try:
        await websocket.send_json({"event": "connected", "task_id": task_id})
        while True:
            _ = await websocket.receive_text()
    except WebSocketDisconnect:
        pass
