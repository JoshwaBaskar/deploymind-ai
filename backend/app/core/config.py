import os
from pydantic_settings import BaseSettings


class Settings(BaseSettings):
    app_name: str = "DeployMind AI"
    database_url: str = os.getenv("DATABASE_URL", "sqlite:///./deploymind_backend.db")
    workspace_dir: str = os.getenv("DEPLOYMIND_WORKSPACE_DIR", "./data/workspaces")
    llm_provider: str = os.getenv("LLM_PROVIDER", "ollama")
    ollama_base_url: str = os.getenv("OLLAMA_BASE_URL", "http://localhost:11434")
    ollama_model: str = os.getenv("OLLAMA_MODEL", "qwen2.5-coder:7b")
    gemini_model: str = os.getenv("GEMINI_MODEL", "gemini-2.5-flash")
    max_repair_attempts: int = int(os.getenv("MAX_REPAIR_ATTEMPTS", "3"))
    command_timeout_sec: int = int(os.getenv("COMMAND_TIMEOUT_SEC", "20"))
    jwt_algorithm: str = "HS256"


settings = Settings()
