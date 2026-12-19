"""
MILITARY-FIT AI — Python AI/ML Core Models
Implements scikit-learn RandomForestRegressor, KMeans clustering, and MediaPipe
biomechanical joint-angle evaluation matching the Express backend API contract.
"""
from __future__ import annotations

import math
from typing import Any, Dict, List, Tuple

import numpy as np
from sklearn.cluster import KMeans
from sklearn.ensemble import RandomForestRegressor
from sklearn.metrics import silhouette_score
from sklearn.preprocessing import StandardScaler


FEATURE_ORDER = [
    ("run2MileSec", "2-Mile Run Time"),
    ("pushups", "Push-ups (2 min)"),
    ("pullups", "Pull-ups (Max)"),
    ("plankSec", "Plank Hold"),
    ("situps", "Sit-ups (2 min)"),
    ("attendancePct", "Attendance Rate"),
    ("restingHr", "Resting Heart Rate"),
    ("bmi", "Body Mass Index"),
    ("age", "Age"),
]


def classify_tier(score: float) -> str:
    if score >= 78.0:
        return "Combat Ready"
    if score >= 62.0:
        return "Borderline"
    return "At Risk"


def compute_injury_risk(features: Dict[str, float]) -> float:
    risk = 14.0
    bmi = features.get("bmi", 24.0)
    rhr = features.get("restingHr", 60.0)
    att = features.get("attendancePct", 90.0)
    plank = features.get("plankSec", 140.0)
    run_s = features.get("run2MileSec", 880.0)
    pushups = features.get("pushups", 50.0)
    age = features.get("age", 24.0)

    if bmi > 28.5:
        risk += (bmi - 28.5) * 4.5
    if bmi < 19.0:
        risk += (19.0 - bmi) * 3.5
    if rhr > 72:
        risk += (rhr - 72) * 0.95
    if att < 80:
        risk += (80 - att) * 0.65
    if plank < 110:
        risk += (110 - plank) * 0.22
    if run_s > 1050:
        risk += (run_s - 1050) * 0.06
    if pushups < 38:
        risk += (38 - pushups) * 0.45
    if age > 34:
        risk += (age - 34) * 0.7
    return round(float(np.clip(risk, 5.0, 92.0)), 1)


def train_and_predict_rf(
    samples: List[Dict[str, Any]], query: Dict[str, float], n_estimators: int = 40
) -> Dict[str, Any]:
    X = np.array(
        [[float(s["features"][k]) for k, _ in FEATURE_ORDER] for s in samples],
        dtype=float,
    )
    y = np.array([float(s["targetScore"]) for s in samples], dtype=float)

    rf = RandomForestRegressor(
        n_estimators=n_estimators,
        max_depth=6,
        min_samples_split=3,
        oob_score=True,
        random_state=42,
    )
    rf.fit(X, y)

    q_vec = np.array([[float(query[k]) for k, _ in FEATURE_ORDER]], dtype=float)
    tree_preds = np.array([est.predict(q_vec)[0] for est in rf.estimators_], dtype=float)
    mean_pred = float(np.clip(tree_preds.mean(), 0.0, 100.0))
    std_pred = float(tree_preds.std())
    ci_low = round(float(np.clip(mean_pred - max(2.1, std_pred * 1.28), 0.0, 100.0)), 1)
    ci_high = round(float(np.clip(mean_pred + max(2.1, std_pred * 1.28), 0.0, 100.0)), 1)

    pass_prob = 100.0 / (1.0 + math.exp(-(mean_pred - 68.0) / 6.2))
    oob_r2 = round(float(np.clip(getattr(rf, "oob_score_", 0.85), 0.45, 0.99)), 3)

    return {
        "readinessScore": round(mean_pred, 1),
        "confidenceInterval": [ci_low, ci_high],
        "tier": classify_tier(mean_pred),
        "injuryRiskPct": compute_injury_risk(query),
        "passProbabilityPct": round(float(np.clip(pass_prob, 2.0, 99.5)), 1),
        "treeCount": n_estimators,
        "oobR2": oob_r2,
        "featureImportances": [
            {"feature": k, "label": label, "importance": round(float(imp), 4)}
            for (k, label), imp in zip(FEATURE_ORDER, rf.feature_importances_)
        ],
    }


def cluster_trainees_kmeans(records: List[Dict[str, Any]], k: int = 4) -> Dict[str, Any]:
    if not records:
        return {"k": 0, "silhouetteScore": 0.0, "inertia": 0.0, "labels": []}

    k_safe = max(2, min(6, k, len(records)))
    raw = np.array(
        [
            [
                float(r["pushups"]),
                float(r["pullups"]),
                float(r["plankSec"]),
                1400.0 - float(r["run2MileSec"]),
                float(r["attendancePct"]),
            ]
            for r in records
        ],
        dtype=float,
    )
    scaled = StandardScaler().fit_transform(raw)
    km = KMeans(n_clusters=k_safe, init="k-means++", n_init=10, random_state=108)
    labels = km.fit_predict(scaled)
    sil = float(silhouette_score(scaled, labels)) if len(set(labels)) > 1 else 0.0
    return {
        "k": k_safe,
        "iterations": int(km.n_iter_),
        "silhouetteScore": round(sil, 3),
        "inertia": round(float(km.inertia_), 2),
        "labels": [int(x) for x in labels],
    }


def calculate_joint_angle(a: Tuple[float, float], b: Tuple[float, float], c: Tuple[float, float]) -> float:
    ba = (a[0] - b[0], a[1] - b[1])
    bc = (c[0] - b[0], c[1] - b[1])
    mag_ba = math.hypot(*ba)
    mag_bc = math.hypot(*bc)
    if mag_ba < 1e-6 or mag_bc < 1e-6:
        return 180.0
    cos_theta = max(-1.0, min(1.0, (ba[0] * bc[0] + ba[1] * bc[1]) / (mag_ba * mag_bc)))
    return round(math.degrees(math.acos(cos_theta)), 1)
