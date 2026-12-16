from datetime import datetime
from typing import List, Optional
from pydantic import BaseModel, EmailStr, Field


class UserRegister(BaseModel):
    email: EmailStr
    name: str = Field(min_length=1, max_length=255)
    password: str = Field(min_length=8, max_length=128)


class UserLogin(BaseModel):
    email: EmailStr
    password: str


class ProjectCreate(BaseModel):
    name: str = Field(min_length=1, max_length=255)
    description: str = ""


class ProjectOut(BaseModel):
    id: int
    name: str
    description: str
    source_type: str
    default_branch: str
    status: str
    created_at: datetime

    class Config:
        from_attributes = True


class IssueOut(BaseModel):
    id: int
    project_id: int
    issue_code: str
    title: str
    category: str
    severity: str
    file_path: Optional[str] = None
    line_number: Optional[int] = None
    error_message: str
    root_cause: str
    ai_explanation: str
    suggested_solution: str
    repair_status: str
    verification_status: str

    class Config:
        from_attributes = True


class MonitoringEndpointCreate(BaseModel):
    name: str = Field(min_length=1, max_length=128)
    url: str = Field(min_length=8, max_length=512)
    interval_sec: int = Field(default=60, ge=30, le=3600)
    timeout_ms: int = Field(default=5000, ge=1000, le=15000)


class DiagnosisOutput(BaseModel):
    root_cause: str
    explanation: str
    suggested_solution: str
    confidence: int = Field(ge=0, le=100)
    proposed_code: Optional[str] = None
    affected_files: List[str] = Field(default_factory=list)
