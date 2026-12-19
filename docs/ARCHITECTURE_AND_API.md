# MILITARY-FIT AI — Architecture & API Documentation

## 1. System Architecture

MILITARY-FIT AI is structured as a modular full-stack web platform running on Node.js + Express + Vite (React 19 + TypeScript) with a matching Python FastAPI ML microservice definition under `ml_service/`:

- **Frontend (`src/`)**:
  - `src/types/domain.ts` — Shared strict TypeScript contracts for trainees, assessments, ML inference, clustering, pose sessions, and recommendations.
  - `src/ml/` — Pure, deterministic TypeScript machine learning and biomechanics modules (`randomForest.ts`, `kMeans.ts`, `poseEngine.ts`, `recommendations.ts`, `scoring.ts`), decoupled from React for fast `node:test` verification.
  - `src/components/` — Modular views: `Sidebar`, `TopBar`, `AuthModal`, `OverviewDashboard`, `TraineesView`, `AssessmentsView`, `MlAnalyticsView`, `PoseStudioView`, `RecommendationsReportsView`.
- **Backend (`server.ts`, `server/`)**:
  - `server/auth.ts` — `scrypt` salted password hashing, timing-safe comparison, HMAC-SHA256 Bearer token signing/verification, role-based authorization middleware, and first-run Commander setup bootstrap.
  - `server/repository.ts` — MongoDB-compatible document repository with persistent local JSON backing (`data/military-fit-db.json`) seeded with 18 synthetic trainees and multi-week fitness assessment histories. Supports `MONGODB_URI` configuration for external MongoDB deployments.
  - `server/seedData.ts` — Deterministic synthetic military unit dataset (Alpha, Bravo, Charlie platoons, 72+ longitudinal assessments, initial pose sessions).
  - `server.ts` — Express REST API mounted alongside Vite middleware on port 3000, with optional proxy forwarding to `ML_SERVICE_URL` (Python FastAPI service) and automatic fallback to the in-process TypeScript ML engine.
- **Python AI/ML Service (`ml_service/`)**:
  - `ml_service/app.py` — FastAPI service exposing `/health`, `/predict`, `/cluster`, and `/analyze-pose` endpoints.
  - `ml_service/models.py` — scikit-learn `RandomForestRegressor` + `KMeans` + MediaPipe joint-angle evaluator matching the TypeScript ML API contract.

## 2. REST API Endpoints

### Authentication (`/api/auth`)
- `GET /api/auth/status` — Returns whether a Commander account is configured (`needsSetup`, `hasEnvPasscode`).
- `POST /api/auth/setup` — One-time first-run Commander bootstrap (locks immediately after first claim or when `ADMIN_PASSCODE` is set).
- `POST /api/auth/register` — Registers an Instructor or Trainee account (`scrypt` hashed password).
- `POST /api/auth/login` — Authenticates email + password (or Commander passcode) and returns `{ token, user }`.
- `GET /api/auth/me` — Returns current authenticated user profile for Bearer token.

### Command Overview & Analytics
- `GET /api/overview` — Command KPIs, platoon breakdowns, weekly readiness trends, Random Forest feature importances, and K-Means metrics.
- `GET /api/reports/export?format=csv|json` — Exports full unit readiness report in CSV or JSON.

### Trainees & Assessments
- `GET /api/trainees` — Lists all trainees enriched with latest assessment, Random Forest prediction, and K-Means cluster assignment (supports `?platoon=` and `?q=` filtering).
- `GET /api/trainees/:id` — Detailed trainee record with assessment timeline, pose sessions, and active training recommendations.
- `POST /api/trainees` *(Auth: Commander/Instructor)* — Creates a new trainee with Zod validation.
- `PUT /api/trainees/:id` *(Auth: Commander/Instructor)* — Updates trainee profile/status/notes.
- `DELETE /api/trainees/:id` *(Auth: Commander/Instructor)* — Removes trainee and associated records.
- `GET /api/assessments` — Lists fitness assessments (filterable by `?traineeId=`).
- `POST /api/assessments` *(Auth: Authenticated)* — Logs a new fitness assessment and recalculates composite score & ML metrics.

### Machine Learning (Random Forest & K-Means)
- `GET /api/ml/insights?k=4` — Returns trained Random Forest model stats, feature importances, and K-Means++ clustering results.
- `POST /api/ml/predict` — Runs Random Forest readiness & injury-risk inference on custom What-If physical inputs.
- `POST /api/ml/cluster/retrain` *(Auth: Authenticated)* — Retrains K-Means++ clustering with custom `k` (2–6) and persists the active cluster count.

### MediaPipe Exercise Recognition & Recommendations
- `GET /api/exercises/sessions` — Lists recorded pose-tracked exercise sessions.
- `POST /api/exercises/sessions` *(Auth: Authenticated)* — Persists a completed MediaPipe or simulated pose exercise set.
- `GET /api/recommendations` — Returns ML-generated personalized training prescriptions.
- `PATCH /api/recommendations/:id` *(Auth: Authenticated)* — Marks a training recommendation as completed or active.
