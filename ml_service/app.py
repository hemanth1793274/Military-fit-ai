"""
MILITARY-FIT AI — Python FastAPI Microservice
Start locally with: uvicorn ml_service.app:app --host 127.0.0.1 --port 8001
"""
from __future__ import annotations

from typing import Any, Dict, List

from fastapi import FastAPI
from pydantic import BaseModel, Field

from .models import calculate_joint_angle, cluster_trainees_kmeans, train_and_predict_rf

app = FastAPI(title="MILITARY-FIT AI ML Service", version="1.0.0")


class PredictRequest(BaseModel):
    samples: List[Dict[str, Any]]
    query: Dict[str, float]
    n_estimators: int = Field(default=40, ge=10, le=200)


class ClusterRequest(BaseModel):
    records: List[Dict[str, Any]]
    k: int = Field(default=4, ge=2, le=6)


class PoseAngleRequest(BaseModel):
    a: List[float]
    b: List[float]
    c: List[float]


@app.get("/health")
def health() -> Dict[str, str]:
    return {"status": "ok", "service": "military-fit-ml"}


@app.post("/predict")
def predict(req: PredictRequest) -> Dict[str, Any]:
    return train_and_predict_rf(req.samples, req.query, n_estimators=req.n_estimators)


@app.post("/cluster")
def cluster(req: ClusterRequest) -> Dict[str, Any]:
    return cluster_trainees_kmeans(req.records, k=req.k)


@app.post("/analyze-pose")
def analyze_pose(req: PoseAngleRequest) -> Dict[str, float]:
    angle = calculate_joint_angle(
        (req.a[0], req.a[1]),
        (req.b[0], req.b[1]),
        (req.c[0], req.c[1]),
    )
    return {"angleDegrees": angle}
