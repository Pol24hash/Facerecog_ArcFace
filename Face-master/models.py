from pydantic import BaseModel
from typing import Optional

class Box(BaseModel):
    x: int
    y: int
    w: int
    h: int

class FaceRegisterResponse(BaseModel):
    status: str
    name: str
    face_id: str
    type: str  # "user" or "wanted"

class FaceRecognitionResponse(BaseModel):
    name: str
    confidence: float
    match: bool
    box: Optional[Box] = None
    type: str  # "user" or "wanted"

class AlertEmail(BaseModel):
    email: str
