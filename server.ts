import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import {
  hashPassword,
  signAuthToken,
  stripPassword,
  timingSafeEqualString,
  verifyAuthToken,
  verifyPassword,
} from './server/auth.ts';
import { MilitaryFitRepository } from './server/repository.ts';
import { generateAutonomousAgentPlan } from './server/geminiAgent.ts';
import {
  synthesizeAgentReplySpeech,
  transcribeAgentVoiceCommand,
} from './server/geminiVoice.ts';
import {
  attachTraineeVoiceCallWebSocket,
  generatePostCallSummary,
} from './server/voiceCallBridge.ts';
import {
  attachTwilioMediaStreamWebSocket,
  createMobileCallSession,
  getMobileCallSession,
  hangupMobileCallSession,
  mapTwilioStatus,
  resolveTwilioCredentials,
  serializeMobileCallSession,
  updateMobileCallStatus,
  verifyMobileSessionSignature,
} from './server/twilioVoiceBridge.ts';
import { buildCacheKey, cacheStore, computeWeakEtag } from './server/cache.ts';
import { buildTraineeCallBriefing } from './src/utils/traineeCallBriefing.ts';
import {
  buildTwilioStreamTwiml,
  normalizeE164PhoneNumber,
} from './src/utils/telephonyAudio.ts';
import {
  FACE_DESCRIPTOR_LENGTH,
  compareFaceDescriptors,
  identifyBestFaceMatch,
  isValidFaceDescriptor,
  l2Normalize,
} from './src/ml/faceRecognition.ts';
import { runKMeansClustering, type ClusterInputRecord } from './src/ml/kMeans.ts';
import { RandomForestReadinessModel, type TrainingSample } from './src/ml/randomForest.ts';
import { generateRecommendationsForTrainee } from './src/ml/recommendations.ts';
import {
  calculateBmi,
  calculateCompositeScore,
  estimateVo2Max,
  formatRunTime,
} from './src/ml/scoring.ts';
import type {
  AuthUser,
  FitnessAssessment,
  OverviewAnalytics,
  PlatoonName,
  Trainee,
  TraineeEnriched,
  UserRole,
} from './src/types/domain.ts';

interface AuthenticatedRequest extends Request {
  authUser?: AuthUser;
}

const repo = new MilitaryFitRepository();

function csvSafeCell(value: string | number): string {
  const str = String(value);
  const safe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  return `"${safe.replace(/"/g, '""')}"`;
}

function buildMlPipeline(requestedK?: number) {
  const trainees = repo.getTrainees();
  const assessments = repo.getAssessments();
  const traineeMap = new Map(trainees.map((t) => [t.id, t]));

  const samples: TrainingSample[] = [];
  for (const asm of assessments) {
    const tr = traineeMap.get(asm.traineeId);
    if (!tr) continue;
    samples.push({
      features: {
        pushups: asm.pushups,
        situps: asm.situps,
        pullups: asm.pullups,
        plankSec: asm.plankSec,
        run2MileSec: asm.run2MileSec,
        bmi: tr.bmi,
        restingHr: tr.restingHr,
        attendancePct: tr.attendancePct,
        age: tr.age,
      },
      targetScore: asm.compositeScore,
    });
  }

  const rf = new RandomForestReadinessModel({ treeCount: 35 });
  if (samples.length >= 4) {
    rf.fit(samples, 42);
  }

  const latestByTrainee = new Map<string, FitnessAssessment>();
  const assessmentsByTrainee = new Map<string, FitnessAssessment[]>();

  for (const asm of assessments) {
    const arr = assessmentsByTrainee.get(asm.traineeId) ?? [];
    arr.push(asm);
    assessmentsByTrainee.set(asm.traineeId, arr);
    const existing = latestByTrainee.get(asm.traineeId);
    if (!existing || asm.assessedAt > existing.assessedAt) {
      latestByTrainee.set(asm.traineeId, asm);
    }
  }

  const clusterInputs: ClusterInputRecord[] = trainees.map((t) => {
    const latest = latestByTrainee.get(t.id);
    return {
      traineeId: t.id,
      traineeName: t.fullName,
      platoon: t.platoon,
      pushups: latest?.pushups ?? 45,
      situps: latest?.situps ?? 55,
      pullups: latest?.pullups ?? 8,
      plankSec: latest?.plankSec ?? 130,
      run2MileSec: latest?.run2MileSec ?? 940,
      attendancePct: t.attendancePct,
      compositeScore: latest?.compositeScore ?? 65,
    };
  });

  const k = requestedK ?? repo.getPreferredClusterCount();
  const clustering = runKMeansClustering(clusterInputs, k, 108);
  const clusterMap = new Map(clustering.assignments.map((a) => [a.traineeId, a]));

  const enrichedTrainees: TraineeEnriched[] = trainees.map((t) => {
    const history = (assessmentsByTrainee.get(t.id) ?? []).sort((a, b) =>
      a.assessedAt.localeCompare(b.assessedAt)
    );
    const latest = history.length > 0 ? history[history.length - 1] : null;
    const prev = history.length > 1 ? history[history.length - 2] : null;
    const trendDelta =
      latest && prev ? Number((latest.compositeScore - prev.compositeScore).toFixed(1)) : 0;

    const featureVec = {
      pushups: latest?.pushups ?? 45,
      situps: latest?.situps ?? 55,
      pullups: latest?.pullups ?? 8,
      plankSec: latest?.plankSec ?? 130,
      run2MileSec: latest?.run2MileSec ?? 940,
      bmi: t.bmi,
      restingHr: t.restingHr,
      attendancePct: t.attendancePct,
      age: t.age,
    };

    const prediction = rf.predict(featureVec);
    const assignment = clusterMap.get(t.id);

    return {
      ...t,
      latestAssessment: latest,
      assessmentCount: history.length,
      prediction,
      clusterId: assignment?.clusterId ?? 0,
      clusterName: assignment?.clusterName ?? 'Foundational Conditioning',
      trendDelta,
    };
  });

  return { rf, clustering, enrichedTrainees, assessments, assessmentsByTrainee };
}

function getEnvAdminPasscode(): string {
  return (process.env.ADMIN_PASSCODE ?? '').trim();
}

function requireAuth(allowedRoles?: UserRole[]) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Authentication required. Please sign in.' });
      return;
    }

    const token = authHeader.slice(7).trim();
    const payload = verifyAuthToken(token);
    if (!payload) {
      res.status(401).json({ error: 'Invalid or expired session token. Please sign in again.' });
      return;
    }

    if (payload.sub === 'env-commander') {
      req.authUser = {
        id: 'env-commander',
        name: payload.name,
        email: payload.email,
        role: 'commander',
        rank: payload.rank,
        createdAt: new Date().toISOString(),
      };
    } else {
      const user = repo.findUserById(payload.sub);
      if (!user) {
        res.status(401).json({ error: 'Account no longer exists.' });
        return;
      }
      req.authUser = stripPassword(user);
    }

    if (allowedRoles && !allowedRoles.includes(req.authUser.role)) {
      res.status(403).json({
        error: `Access restricted to ${allowedRoles.join(' or ')} accounts.`,
      });
      return;
    }

    next();
  };
}

// Zod validation schemas
const SetupSchema = z.object({
  name: z.string().trim().min(2).max(80),
  email: z.string().trim().email().max(120),
  rank: z.string().trim().min(2).max(20).default('O-3'),
  password: z.string().min(8).max(128),
});

const RegisterSchema = z.object({
  name: z.string().trim().min(2).max(80),
  email: z.string().trim().email().max(120),
  rank: z.string().trim().min(2).max(20).default('E-6'),
  role: z.enum(['instructor', 'trainee']).default('instructor'),
  platoon: z.enum(['Alpha', 'Bravo', 'Charlie']).optional(),
  password: z.string().min(8).max(128),
});

const LoginSchema = z.object({
  email: z.string().trim().min(1).max(120),
  password: z.string().min(1).max(128),
});

const FaceDescriptorSchema = z
  .array(z.number().finite())
  .length(FACE_DESCRIPTOR_LENGTH)
  .refine((vec) => isValidFaceDescriptor(vec), {
    message: 'Invalid facial biometric descriptor.',
  });

const FaceEnrollSchema = z.object({
  descriptor: FaceDescriptorSchema,
});

const FaceLoginSchema = z.object({
  email: z.string().trim().email().max(120).optional().or(z.literal('')),
  descriptor: FaceDescriptorSchema,
});

// Sliding-window rate limiter for biometric login attempts (max 10 per 5 minutes per IP)
const faceLoginAttempts = new Map<string, number[]>();
const FACE_LOGIN_WINDOW_MS = 5 * 60 * 1000;
const FACE_LOGIN_MAX_ATTEMPTS = 10;

function checkFaceLoginRateLimit(ipKey: string): boolean {
  const now = Date.now();
  if (faceLoginAttempts.size > 500) {
    for (const [key, timestamps] of faceLoginAttempts.entries()) {
      const valid = timestamps.filter((ts) => now - ts < FACE_LOGIN_WINDOW_MS);
      if (valid.length === 0) faceLoginAttempts.delete(key);
      else faceLoginAttempts.set(key, valid);
    }
  }
  const recent = (faceLoginAttempts.get(ipKey) ?? []).filter(
    (ts) => now - ts < FACE_LOGIN_WINDOW_MS
  );
  if (recent.length >= FACE_LOGIN_MAX_ATTEMPTS) {
    faceLoginAttempts.set(ipKey, recent);
    return false;
  }
  recent.push(now);
  faceLoginAttempts.set(ipKey, recent);
  return true;
}

const AgentPlanRequestSchema = z.object({
  prompt: z.string().trim().min(1).max(1000),
  currentSection: z
    .enum(['overview', 'trainees', 'assessments', 'ml', 'pose', 'reports'])
    .default('overview'),
});

const AgentVoiceTranscribeSchema = z.object({
  audioBase64: z
    .string()
    .trim()
    .min(16)
    .max(6_000_000)
    .regex(/^[A-Za-z0-9+/=]+$/, 'Invalid base64 audio payload.'),
  mimeType: z.string().trim().min(3).max(80).default('audio/webm'),
});

const AgentVoiceSpeakSchema = z.object({
  text: z.string().trim().min(1).max(1200),
  voiceName: z.enum(['Charon', 'Kore', 'Zephyr', 'Fenrir', 'Puck']).optional(),
});

const agentPlanAttempts = new Map<string, number[]>();
const AGENT_PLAN_WINDOW_MS = 60 * 1000;
const AGENT_PLAN_MAX_ATTEMPTS = 20;

function checkAgentRateLimit(ipKey: string): boolean {
  const now = Date.now();
  if (agentPlanAttempts.size > 500) {
    for (const [key, timestamps] of agentPlanAttempts.entries()) {
      const valid = timestamps.filter((ts) => now - ts < AGENT_PLAN_WINDOW_MS);
      if (valid.length === 0) agentPlanAttempts.delete(key);
      else agentPlanAttempts.set(key, valid);
    }
  }
  const recent = (agentPlanAttempts.get(ipKey) ?? []).filter(
    (ts) => now - ts < AGENT_PLAN_WINDOW_MS
  );
  if (recent.length >= AGENT_PLAN_MAX_ATTEMPTS) {
    agentPlanAttempts.set(ipKey, recent);
    return false;
  }
  recent.push(now);
  agentPlanAttempts.set(ipKey, recent);
  return true;
}

const CreateTraineeSchema = z.object({
  serviceId: z.string().trim().min(3).max(24),
  fullName: z.string().trim().min(2).max(100),
  rank: z.string().trim().min(2).max(20),
  platoon: z.enum(['Alpha', 'Bravo', 'Charlie']),
  specialty: z.string().trim().min(2).max(80),
  age: z.coerce.number().int().min(18).max(55),
  heightCm: z.coerce.number().min(140).max(220),
  weightKg: z.coerce.number().min(42).max(160),
  restingHr: z.coerce.number().int().min(40).max(110),
  attendancePct: z.coerce.number().min(0).max(100).default(90),
  status: z.enum(['Active', 'Modified Duty', 'Recovery']).default('Active'),
  email: z.string().trim().email().max(160).optional().or(z.literal('')),
  whatsappNumber: z
    .string()
    .trim()
    .max(24)
    .regex(/^$|^\+?[\d\s\-()]{7,24}$/, 'Enter a valid WhatsApp phone number with country code.')
    .optional(),
  notes: z.string().trim().max(500).default(''),
});

const UpdateTraineeSchema = CreateTraineeSchema.partial();

const WhatsAppReportSchema = z.object({
  to: z
    .string()
    .trim()
    .min(10)
    .max(24)
    .regex(/^\+?[\d\s\-()]{10,24}$/),
  message: z.string().trim().min(1).max(4000),
});

const CreateAssessmentSchema = z.object({
  traineeId: z.string().trim().min(1),
  assessedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  pushups: z.coerce.number().int().min(0).max(150),
  situps: z.coerce.number().int().min(0).max(150),
  pullups: z.coerce.number().int().min(0).max(50),
  plankSec: z.coerce.number().int().min(10).max(600),
  run2MileSec: z.coerce.number().int().min(540).max(1800),
  evaluator: z.string().trim().min(2).max(80).default('Duty Instructor'),
  notes: z.string().trim().max(400).default(''),
});

const PredictSchema = z.object({
  pushups: z.coerce.number().min(0).max(150),
  situps: z.coerce.number().min(0).max(150),
  pullups: z.coerce.number().min(0).max(50),
  plankSec: z.coerce.number().min(10).max(600),
  run2MileSec: z.coerce.number().min(540).max(1800),
  bmi: z.coerce.number().min(15).max(42),
  restingHr: z.coerce.number().min(38).max(115),
  attendancePct: z.coerce.number().min(0).max(100),
  age: z.coerce.number().min(18).max(55),
});

const ExerciseSessionSchema = z.object({
  traineeId: z.string().trim().min(1),
  exercise: z.enum(['pushups', 'squats', 'plank', 'pullups']),
  reps: z.coerce.number().int().min(0).max(500),
  durationSec: z.coerce.number().int().min(1).max(3600),
  avgFormScore: z.coerce.number().min(0).max(100),
  cues: z.array(z.string().max(160)).max(6).default([]),
  mode: z.enum(['camera', 'simulation']),
});

async function sendCachedJson<T>(
  req: Request,
  res: Response,
  options: {
    cacheKey: string;
    ttlSec: number;
    maxAgeSec: number;
    staleWhileRevalidateSec: number;
    compute: () => T;
  }
): Promise<void> {
  const cached = await cacheStore.get<T>(options.cacheKey);
  let payload: T;
  let cacheHeader: string;

  if (cached.hit && cached.value !== null) {
    payload = cached.value;
    cacheHeader = `HIT (${cached.source})`;
  } else {
    payload = options.compute();
    cacheHeader = 'MISS';
    await cacheStore.set(options.cacheKey, payload, options.ttlSec);
  }

  const etag = computeWeakEtag(payload);
  res.setHeader(
    'Cache-Control',
    `public, max-age=${options.maxAgeSec}, stale-while-revalidate=${options.staleWhileRevalidateSec}`
  );
  res.setHeader('Vary', 'Accept-Encoding');
  res.setHeader('ETag', etag);
  res.setHeader('X-Cache', cacheHeader);

  if (req.headers['if-none-match'] === etag) {
    res.status(304).end();
    return;
  }

  res.json(payload);
}

async function startServer() {
  // Initialize MongoDB permanent database and Redis cache (graceful fallback when env vars unset)
  await Promise.all([repo.initMongo(), cacheStore.init()]);

  const app = express();
  app.set('trust proxy', 1);
  app.use('/api/agent/voice/transcribe', express.json({ limit: '6mb' }));
  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: false, limit: '256kb' }));

  // Security headers + default Cache-Control policy for private/mutating API routes
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    if (req.path.startsWith('/api/')) {
      if (req.method !== 'GET' || req.path.startsWith('/api/auth/')) {
        res.setHeader('Cache-Control', 'private, no-store');
      }
    }
    next();
  });

  // --- Health ---
  app.get('/api/health', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const cacheStatus = cacheStore.getStatus();
    res.json({
      status: 'ok',
      datastore: repo.getDatastoreName(),
      cache: cacheStatus.engine,
      mlEngine: process.env.ML_SERVICE_URL ? 'python-proxy-ready' : 'in-process-typescript-ml',
      timestamp: new Date().toISOString(),
    });
  });

  // --- Auth Routes ---
  app.get('/api/auth/status', (_req, res) => {
    const hasEnvPasscode = getEnvAdminPasscode().length > 0;
    const hasCommander = repo.hasCommander();
    res.json({
      needsSetup: !hasEnvPasscode && !hasCommander,
      hasEnvPasscode,
      enrolledFaceCount: repo.countFaceEnrolledUsers(),
    });
  });

  app.post('/api/auth/setup', (req, res) => {
    const envPasscode = getEnvAdminPasscode();
    if (envPasscode.length > 0 || repo.hasCommander()) {
      res.status(409).json({ error: 'Commander account is already configured.' });
      return;
    }

    const parsed = SetupSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Please provide a valid name, email, and password (8+ chars).' });
      return;
    }

    const { name, email, rank, password } = parsed.data;
    if (repo.findUserByEmail(email)) {
      res.status(409).json({ error: 'An account with this email already exists.' });
      return;
    }

    const stored = repo.createUser({
      id: `usr-${crypto.randomUUID().slice(0, 8)}`,
      name,
      email: email.toLowerCase(),
      role: 'commander',
      rank,
      passwordHash: hashPassword(password),
      createdAt: new Date().toISOString(),
    });

    const user = stripPassword(stored);
    const token = signAuthToken(user);
    res.status(201).json({ token, user });
  });

  app.post('/api/auth/register', (req, res) => {
    const parsed = RegisterSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid registration details. Password must be 8+ characters.' });
      return;
    }

    const { name, email, rank, role, platoon, password } = parsed.data;
    if (repo.findUserByEmail(email)) {
      res.status(409).json({ error: 'An account with this email already exists.' });
      return;
    }

    const stored = repo.createUser({
      id: `usr-${crypto.randomUUID().slice(0, 8)}`,
      name,
      email: email.toLowerCase(),
      role,
      rank,
      platoon,
      passwordHash: hashPassword(password),
      createdAt: new Date().toISOString(),
    });

    const user = stripPassword(stored);
    const token = signAuthToken(user);
    res.status(201).json({ token, user });
  });

  app.post('/api/auth/login', (req, res) => {
    const parsed = LoginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Email and password are required.' });
      return;
    }

    const { email, password } = parsed.data;
    const envPasscode = getEnvAdminPasscode();

    // Configured ADMIN_PASSCODE overrides any claimed Commander hash
    if (
      envPasscode.length > 0 &&
      (email.toLowerCase() === 'commander' || email.toLowerCase() === 'commander@militaryfit.local') &&
      timingSafeEqualString(password, envPasscode)
    ) {
      const envCommander: AuthUser = {
        id: 'env-commander',
        name: 'Unit Commander',
        email: 'commander@militaryfit.local',
        role: 'commander',
        rank: 'O-3',
        createdAt: new Date().toISOString(),
      };
      const token = signAuthToken(envCommander);
      res.json({ token, user: envCommander });
      return;
    }

    const stored = repo.findUserByEmail(email);
    if (!stored || !verifyPassword(password, stored.passwordHash)) {
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    const user = stripPassword(stored);
    const token = signAuthToken(user);
    res.json({ token, user });
  });

  app.get('/api/auth/me', requireAuth(), (req: AuthenticatedRequest, res) => {
    res.json({ user: req.authUser });
  });

  app.post('/api/auth/face/enroll', requireAuth(), (req: AuthenticatedRequest, res) => {
    const authUser = req.authUser!;
    if (authUser.id === 'env-commander') {
      res.status(400).json({
        error: 'Face ID enrollment requires a persisted staff or commander account.',
      });
      return;
    }

    const parsed = FaceEnrollSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid face scan data. Please center your face and try again.',
      });
      return;
    }

    const normalized = l2Normalize(parsed.data.descriptor);
    if (!normalized) {
      res.status(400).json({ error: 'Unable to normalize facial biometric signature.' });
      return;
    }

    const updated = repo.updateUserFace(authUser.id, normalized);
    if (!updated) {
      res.status(404).json({ error: 'Account not found.' });
      return;
    }

    res.json({ user: stripPassword(updated) });
  });

  app.delete('/api/auth/face', requireAuth(), (req: AuthenticatedRequest, res) => {
    const authUser = req.authUser!;
    if (authUser.id === 'env-commander') {
      res.status(400).json({ error: 'No face profile is stored for environment passcode login.' });
      return;
    }

    const updated = repo.updateUserFace(authUser.id, null);
    if (!updated) {
      res.status(404).json({ error: 'Account not found.' });
      return;
    }

    res.json({ user: stripPassword(updated) });
  });

  app.post('/api/auth/face/login', (req, res) => {
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    if (!checkFaceLoginRateLimit(clientIp)) {
      res.status(429).json({
        error: 'Too many face authentication attempts. Wait a few minutes or sign in with password.',
      });
      return;
    }

    const parsed = FaceLoginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid face capture payload. Please scan your face again.',
      });
      return;
    }

    const normalizedProbe = l2Normalize(parsed.data.descriptor);
    if (!normalizedProbe) {
      res.status(400).json({ error: 'Invalid facial biometric descriptor.' });
      return;
    }

    const requestedEmail = parsed.data.email?.trim().toLowerCase() || '';

    if (requestedEmail) {
      const candidate = repo.findUserByEmail(requestedEmail);
      if (!candidate || !candidate.faceDescriptor || candidate.faceDescriptor.length !== FACE_DESCRIPTOR_LENGTH) {
        res.status(401).json({
          error: 'Face verification failed. Check lighting or sign in with password.',
        });
        return;
      }

      const result = compareFaceDescriptors(normalizedProbe, candidate.faceDescriptor);
      if (!result.matched) {
        res.status(401).json({
          error: 'Face verification failed. Check lighting or sign in with password.',
        });
        return;
      }

      const user = stripPassword(candidate);
      const token = signAuthToken(user);
      res.json({ token, user, matchConfidencePct: result.confidencePct });
      return;
    }

    const enrolledUsers = repo.getUsersWithFaceEnrolled();
    if (enrolledUsers.length === 0) {
      res.status(401).json({
        error: 'No Face ID profiles are enrolled yet. Sign in with password first to enroll your face.',
      });
      return;
    }

    const best = identifyBestFaceMatch(
      normalizedProbe,
      enrolledUsers.map((u) => ({ id: u.id, descriptor: u.faceDescriptor! }))
    );

    if (!best) {
      res.status(401).json({
        error: 'Face not recognized. Center your face in clear lighting or sign in with password.',
      });
      return;
    }

    const matchedUser = enrolledUsers.find((u) => u.id === best.candidateId);
    if (!matchedUser) {
      res.status(401).json({ error: 'Face verification failed.' });
      return;
    }

    const user = stripPassword(matchedUser);
    const token = signAuthToken(user);
    res.json({ token, user, matchConfidencePct: best.match.confidencePct });
  });

  // --- Command Overview Analytics ---
  app.get('/api/overview', async (req, res) => {
    await sendCachedJson<OverviewAnalytics>(req, res, {
      cacheKey: buildCacheKey('overview'),
      ttlSec: 90,
      maxAgeSec: 15,
      staleWhileRevalidateSec: 60,
      compute: () => {
        const { rf, clustering, enrichedTrainees, assessments } = buildMlPipeline();
        const totalTrainees = enrichedTrainees.length;
        const combatReadyCount = enrichedTrainees.filter(
          (t) => t.prediction.tier === 'Combat Ready'
        ).length;
        const borderlineCount = enrichedTrainees.filter(
          (t) => t.prediction.tier === 'Borderline'
        ).length;
        const atRiskCount = enrichedTrainees.filter((t) => t.prediction.tier === 'At Risk').length;

        const avgReadiness =
          totalTrainees > 0
            ? Number(
                (
                  enrichedTrainees.reduce(
                    (s, t) => s + (t.latestAssessment?.compositeScore ?? t.prediction.readinessScore),
                    0
                  ) / totalTrainees
                ).toFixed(1)
              )
            : 0;

        const avgAttendancePct =
          totalTrainees > 0
            ? Number(
                (
                  enrichedTrainees.reduce((s, t) => s + t.attendancePct, 0) / totalTrainees
                ).toFixed(1)
              )
            : 0;

        const avgRun2MileSec =
          totalTrainees > 0
            ? Math.round(
                enrichedTrainees.reduce(
                  (s, t) => s + (t.latestAssessment?.run2MileSec ?? 920),
                  0
                ) / totalTrainees
              )
            : 0;

        const avgPushups =
          totalTrainees > 0
            ? Math.round(
                enrichedTrainees.reduce((s, t) => s + (t.latestAssessment?.pushups ?? 48), 0) /
                  totalTrainees
              )
            : 0;

        const platoons: PlatoonName[] = ['Alpha', 'Bravo', 'Charlie'];
        const platoonBreakdown = platoons.map((platoon) => {
          const members = enrichedTrainees.filter((t) => t.platoon === platoon);
          const count = members.length || 1;
          const ready = members.filter((m) => m.prediction.tier === 'Combat Ready').length;
          return {
            platoon,
            traineeCount: members.length,
            avgReadiness: Number(
              (
                members.reduce(
                  (s, m) => s + (m.latestAssessment?.compositeScore ?? m.prediction.readinessScore),
                  0
                ) / count
              ).toFixed(1)
            ),
            avgRun2MileSec: Math.round(
              members.reduce((s, m) => s + (m.latestAssessment?.run2MileSec ?? 920), 0) / count
            ),
            avgPushups: Math.round(
              members.reduce((s, m) => s + (m.latestAssessment?.pushups ?? 48), 0) / count
            ),
            combatReadyPct: members.length > 0 ? Math.round((ready / members.length) * 100) : 0,
          };
        });

        const traineePlatoon = new Map(enrichedTrainees.map((t) => [t.id, t.platoon]));
        const weekNums = Array.from(new Set(assessments.map((a) => a.weekNumber))).sort(
          (a, b) => a - b
        );
        const weeklyTrend = weekNums.map((w) => {
          const rows = assessments.filter((a) => a.weekNumber === w);
          const avg = (list: FitnessAssessment[]) =>
            list.length > 0
              ? Number((list.reduce((s, a) => s + a.compositeScore, 0) / list.length).toFixed(1))
              : 0;
          return {
            week: `Cycle ${w}`,
            avgScore: avg(rows),
            alpha: avg(rows.filter((r) => traineePlatoon.get(r.traineeId) === 'Alpha')),
            bravo: avg(rows.filter((r) => traineePlatoon.get(r.traineeId) === 'Bravo')),
            charlie: avg(rows.filter((r) => traineePlatoon.get(r.traineeId) === 'Charlie')),
          };
        });

        const rfMetrics = rf.getMetrics();
        return {
          totalTrainees,
          combatReadyCount,
          borderlineCount,
          atRiskCount,
          avgReadiness,
          avgAttendancePct,
          avgRun2MileSec,
          avgPushups,
          totalAssessments: assessments.length,
          totalPoseSessions: repo.getExerciseSessions().length,
          platoonBreakdown,
          weeklyTrend,
          featureImportances: rf.getFeatureImportances(),
          modelMetrics: {
            treeCount: rfMetrics.treeCount,
            oobR2: rfMetrics.oobR2,
            rmse: rfMetrics.rmse,
            kClusters: clustering.k,
            silhouetteScore: clustering.silhouetteScore,
          },
        };
      },
    });
  });

  // --- Trainees CRUD ---
  app.get('/api/trainees', async (req, res) => {
    const platoon = typeof req.query.platoon === 'string' ? req.query.platoon : '';
    const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
    const tier = typeof req.query.tier === 'string' ? req.query.tier : '';

    await sendCachedJson<{ trainees: TraineeEnriched[] }>(req, res, {
      cacheKey: buildCacheKey('trainees', { platoon, q, tier }),
      ttlSec: 60,
      maxAgeSec: 15,
      staleWhileRevalidateSec: 45,
      compute: () => {
        const { enrichedTrainees } = buildMlPipeline();
        let filtered = enrichedTrainees;
        if (platoon && platoon !== 'All') {
          filtered = filtered.filter((t) => t.platoon === platoon);
        }
        if (tier && tier !== 'All') {
          filtered = filtered.filter((t) => t.prediction.tier === tier);
        }
        if (q) {
          filtered = filtered.filter(
            (t) =>
              t.fullName.toLowerCase().includes(q) ||
              t.serviceId.toLowerCase().includes(q) ||
              t.specialty.toLowerCase().includes(q) ||
              t.clusterName.toLowerCase().includes(q)
          );
        }
        return { trainees: filtered };
      },
    });
  });

  app.get('/api/trainees/:id', async (req, res) => {
    const traineeId = req.params.id;
    const exists = repo.getTraineeById(traineeId);
    if (!exists) {
      res.status(404).json({ error: 'Trainee not found.' });
      return;
    }

    await sendCachedJson(req, res, {
      cacheKey: buildCacheKey('trainee-detail', { id: traineeId }),
      ttlSec: 60,
      maxAgeSec: 15,
      staleWhileRevalidateSec: 45,
      compute: () => {
        const { enrichedTrainees } = buildMlPipeline();
        const found = enrichedTrainees.find((t) => t.id === traineeId)!;
        const assessments = repo.getAssessments(found.id);
        const sessions = repo.getExerciseSessions(found.id);
        const recommendations = generateRecommendationsForTrainee(
          found,
          found.latestAssessment,
          found.prediction,
          found.clusterName,
          repo.getCompletedRecommendationIds()
        );
        return {
          trainee: found,
          assessments,
          sessions,
          recommendations,
        };
      },
    });
  });

  app.post('/api/trainees', requireAuth(['commander', 'instructor']), async (req, res) => {
    const parsed = CreateTraineeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Validation failed. Please check all required trainee fields.',
        details: parsed.error.flatten().fieldErrors,
      });
      return;
    }

    const data = parsed.data;
    const newTrainee: Trainee = {
      id: `trn-${crypto.randomUUID().slice(0, 8)}`,
      serviceId: data.serviceId,
      fullName: data.fullName,
      rank: data.rank,
      platoon: data.platoon,
      specialty: data.specialty,
      age: data.age,
      heightCm: data.heightCm,
      weightKg: data.weightKg,
      bmi: calculateBmi(data.weightKg, data.heightCm),
      restingHr: data.restingHr,
      attendancePct: data.attendancePct,
      status: data.status,
      email: data.email || undefined,
      whatsappNumber: data.whatsappNumber || undefined,
      joinedDate: new Date().toISOString().slice(0, 10),
      notes: data.notes,
    };

    repo.addTrainee(newTrainee);
    await cacheStore.invalidatePrefix('mfit:');
    res.status(201).json({ trainee: newTrainee });
  });

  app.put('/api/trainees/:id', requireAuth(['commander', 'instructor']), async (req, res) => {
    const parsed = UpdateTraineeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid trainee update payload.' });
      return;
    }

    const existing = repo.getTraineeById(req.params.id);
    if (!existing) {
      res.status(404).json({ error: 'Trainee not found.' });
      return;
    }

    const weightKg = parsed.data.weightKg ?? existing.weightKg;
    const heightCm = parsed.data.heightCm ?? existing.heightCm;
    const updated = repo.updateTrainee(req.params.id, {
      ...parsed.data,
      bmi: calculateBmi(weightKg, heightCm),
    });

    await cacheStore.invalidatePrefix('mfit:');
    res.json({ trainee: updated });
  });

  app.delete('/api/trainees/:id', requireAuth(['commander', 'instructor']), async (req, res) => {
    const deleted = repo.deleteTrainee(req.params.id);
    if (!deleted) {
      res.status(404).json({ error: 'Trainee not found.' });
      return;
    }
    await cacheStore.invalidatePrefix('mfit:');
    res.json({ deleted: true, id: req.params.id });
  });

  // --- Fitness Assessments ---
  app.get('/api/assessments', async (req, res) => {
    const traineeId = typeof req.query.traineeId === 'string' ? req.query.traineeId : undefined;
    await sendCachedJson(req, res, {
      cacheKey: buildCacheKey('assessments', { traineeId }),
      ttlSec: 60,
      maxAgeSec: 15,
      staleWhileRevalidateSec: 45,
      compute: () => {
        const assessments = repo.getAssessments(traineeId);
        const traineeMap = new Map(repo.getTrainees().map((t) => [t.id, t]));
        const hydrated = assessments.map((a) => {
          const tr = traineeMap.get(a.traineeId);
          return {
            ...a,
            traineeName: tr?.fullName ?? 'Unknown Trainee',
            platoon: tr?.platoon ?? 'Alpha',
            serviceId: tr?.serviceId ?? '—',
          };
        });
        return { assessments: hydrated };
      },
    });
  });

  app.post('/api/assessments', requireAuth(), async (req: AuthenticatedRequest, res) => {
    const parsed = CreateAssessmentSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Validation failed. Please verify numeric ranges for all assessment events.',
      });
      return;
    }

    const data = parsed.data;
    const trainee = repo.getTraineeById(data.traineeId);
    if (!trainee) {
      res.status(404).json({ error: 'Selected trainee does not exist.' });
      return;
    }

    const existing = repo.getAssessments(trainee.id);
    const maxWeek = existing.reduce((m, a) => Math.max(m, a.weekNumber), 0);

    const compositeScore = calculateCompositeScore({
      pushups: data.pushups,
      situps: data.situps,
      pullups: data.pullups,
      plankSec: data.plankSec,
      run2MileSec: data.run2MileSec,
    });
    const vo2Max = estimateVo2Max(data.run2MileSec, trainee.restingHr, trainee.age);

    const created = repo.addAssessment({
      id: `asm-${crypto.randomUUID().slice(0, 8)}`,
      traineeId: trainee.id,
      assessedAt: data.assessedAt,
      weekNumber: maxWeek + 1,
      pushups: data.pushups,
      situps: data.situps,
      pullups: data.pullups,
      plankSec: data.plankSec,
      run2MileSec: data.run2MileSec,
      vo2Max,
      compositeScore,
      evaluator: data.evaluator || req.authUser?.name || 'Duty Instructor',
      notes: data.notes,
    });

    await cacheStore.invalidatePrefix('mfit:');
    res.status(201).json({ assessment: created });
  });

  // --- Machine Learning: Random Forest & K-Means++ ---
  app.get('/api/ml/insights', async (req, res) => {
    const kParam = req.query.k ? Number(req.query.k) : undefined;
    const safeK =
      kParam && Number.isFinite(kParam) ? Math.max(2, Math.min(6, Math.round(kParam))) : undefined;
    await sendCachedJson(req, res, {
      cacheKey: buildCacheKey('ml-insights', { k: safeK ?? repo.getPreferredClusterCount() }),
      ttlSec: 120,
      maxAgeSec: 20,
      staleWhileRevalidateSec: 60,
      compute: () => {
        const { rf, clustering } = buildMlPipeline(safeK);
        return {
          randomForest: {
            metrics: rf.getMetrics(),
            featureImportances: rf.getFeatureImportances(),
          },
          clustering,
        };
      },
    });
  });

  app.post('/api/ml/predict', (req, res) => {
    const parsed = PredictSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid physiological inputs for Random Forest prediction.' });
      return;
    }
    const { rf } = buildMlPipeline();
    const prediction = rf.predict(parsed.data);
    res.json({ prediction });
  });

  app.post('/api/ml/cluster/retrain', requireAuth(), async (req, res) => {
    const kVal = Number(req.body?.k);
    if (!Number.isInteger(kVal) || kVal < 2 || kVal > 6) {
      res.status(400).json({ error: 'Cluster count k must be an integer between 2 and 6.' });
      return;
    }
    repo.setPreferredClusterCount(kVal);
    await cacheStore.invalidatePrefix('mfit:');
    const { clustering } = buildMlPipeline(kVal);
    res.json({ clustering });
  });

  // --- MediaPipe Exercise Recognition Sessions ---
  app.get('/api/exercises/sessions', async (req, res) => {
    const traineeId = typeof req.query.traineeId === 'string' ? req.query.traineeId : undefined;
    await sendCachedJson(req, res, {
      cacheKey: buildCacheKey('exercise-sessions', { traineeId }),
      ttlSec: 60,
      maxAgeSec: 15,
      staleWhileRevalidateSec: 45,
      compute: () => {
        const sessions = repo.getExerciseSessions(traineeId);
        const traineeMap = new Map(repo.getTrainees().map((t) => [t.id, t]));
        return {
          sessions: sessions.map((s) => ({
            ...s,
            traineeName: traineeMap.get(s.traineeId)?.fullName ?? 'Unknown Trainee',
            platoon: traineeMap.get(s.traineeId)?.platoon ?? 'Alpha',
          })),
        };
      },
    });
  });

  app.post('/api/exercises/sessions', requireAuth(), async (req, res) => {
    const parsed = ExerciseSessionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid exercise session record.' });
      return;
    }

    const trainee = repo.getTraineeById(parsed.data.traineeId);
    if (!trainee) {
      res.status(404).json({ error: 'Trainee not found.' });
      return;
    }

    const session = repo.addExerciseSession({
      id: `ex-${crypto.randomUUID().slice(0, 8)}`,
      ...parsed.data,
      recordedAt: new Date().toISOString(),
    });
    await cacheStore.invalidatePrefix('mfit:');
    res.status(201).json({ session });
  });

  // --- Recommendations & Reporting ---
  app.get('/api/recommendations', async (req, res) => {
    await sendCachedJson(req, res, {
      cacheKey: buildCacheKey('recommendations'),
      ttlSec: 90,
      maxAgeSec: 15,
      staleWhileRevalidateSec: 60,
      compute: () => {
        const { enrichedTrainees } = buildMlPipeline();
        const completed = repo.getCompletedRecommendationIds();
        const recommendations = enrichedTrainees.flatMap((t) =>
          generateRecommendationsForTrainee(
            t,
            t.latestAssessment,
            t.prediction,
            t.clusterName,
            completed
          )
        );

        const priorityOrder = { High: 0, Medium: 1, Routine: 2 };
        recommendations.sort((a, b) => {
          if (a.completed !== b.completed) return a.completed ? 1 : -1;
          return priorityOrder[a.priority] - priorityOrder[b.priority];
        });

        return { recommendations };
      },
    });
  });

  app.patch('/api/recommendations/:id', requireAuth(), async (req, res) => {
    const completed = Boolean(req.body?.completed);
    repo.setRecommendationCompleted(req.params.id, completed);
    await cacheStore.invalidatePrefix('mfit:');
    res.json({ id: req.params.id, completed });
  });

  app.get('/api/reports/export', (req, res) => {
    const format = req.query.format === 'json' ? 'json' : 'csv';
    const { enrichedTrainees } = buildMlPipeline();

    if (format === 'json') {
      res.setHeader('Content-Type', 'application/json');
      res.setHeader(
        'Content-Disposition',
        'attachment; filename="military-fit-readiness-report.json"'
      );
      res.send(JSON.stringify({ generatedAt: new Date().toISOString(), trainees: enrichedTrainees }, null, 2));
      return;
    }

    const headers = [
      'Service ID',
      'Full Name',
      'Rank',
      'Platoon',
      'Status',
      'Composite Score',
      'RF Predicted Readiness',
      'Readiness Tier',
      'Injury Risk %',
      'Cluster',
      'Push-ups',
      'Pull-ups',
      'Plank (s)',
      '2-Mile Run',
      'Attendance %',
    ];
    const rows = enrichedTrainees.map((t) =>
      [
        t.serviceId,
        t.fullName,
        t.rank,
        t.platoon,
        t.status,
        t.latestAssessment?.compositeScore ?? 'N/A',
        t.prediction.readinessScore,
        t.prediction.tier,
        t.prediction.injuryRiskPct,
        t.clusterName,
        t.latestAssessment?.pushups ?? 'N/A',
        t.latestAssessment?.pullups ?? 'N/A',
        t.latestAssessment?.plankSec ?? 'N/A',
        t.latestAssessment ? formatRunTime(t.latestAssessment.run2MileSec) : 'N/A',
        t.attendancePct,
      ]
        .map(csvSafeCell)
        .join(',')
    );

    const csv = [headers.map(csvSafeCell).join(','), ...rows].join('\n');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      'attachment; filename="military-fit-readiness-report.csv"'
    );
    res.send(csv);
  });

  // --- Pose Studio Report Delivery Channels (WhatsApp Cloud API optional server-side) ---
  app.get('/api/reports/channels', (_req, res) => {
    const whatsappCloudConfigured = Boolean(
      (process.env.WHATSAPP_ACCESS_TOKEN ?? '').trim() &&
        (process.env.WHATSAPP_PHONE_NUMBER_ID ?? '').trim()
    );
    res.json({ whatsappCloudConfigured });
  });

  app.post('/api/reports/whatsapp', requireAuth(), async (req, res) => {
    const accessToken = (process.env.WHATSAPP_ACCESS_TOKEN ?? '').trim();
    const phoneNumberId = (process.env.WHATSAPP_PHONE_NUMBER_ID ?? '').trim();
    if (!accessToken || !phoneNumberId) {
      res.status(503).json({
        error:
          'Automated WhatsApp Cloud API is not configured on the server. Use "Open & Send in WhatsApp" to deliver immediately.',
      });
      return;
    }

    const parsed = WhatsAppReportSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Please provide a valid international WhatsApp phone number and report message.',
      });
      return;
    }

    let normalizedPhone = parsed.data.to.replace(/[^\d]/g, '');
    if (normalizedPhone.startsWith('00')) {
      normalizedPhone = normalizedPhone.slice(2);
    }
    if (normalizedPhone.length < 10 || normalizedPhone.length > 15) {
      res.status(400).json({
        error: 'WhatsApp number must contain 10 to 15 digits including country code.',
      });
      return;
    }

    try {
      const upstream = await fetch(
        `https://graph.facebook.com/v21.0/${encodeURIComponent(phoneNumberId)}/messages`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            messaging_product: 'whatsapp',
            to: normalizedPhone,
            type: 'text',
            text: { preview_url: false, body: parsed.data.message },
          }),
        }
      );

      const payload = (await upstream.json().catch(() => ({}))) as {
        messages?: Array<{ id?: string }>;
        error?: { message?: string };
      };

      if (!upstream.ok) {
        res.status(502).json({
          error:
            payload.error?.message ||
            `WhatsApp Cloud API rejected the request (status ${upstream.status}).`,
        });
        return;
      }

      res.json({
        sent: true,
        messageId: payload.messages?.[0]?.id ?? 'sent',
      });
    } catch {
      res.status(502).json({
        error: 'Unable to reach WhatsApp Cloud API. Please retry or use Open & Send in WhatsApp.',
      });
    }
  });

  // --- Autonomous AI Command Agent Planner (Server-Side Gemini 4 Hydrogen) ---
  app.post('/api/agent/plan', async (req, res) => {
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    if (!checkAgentRateLimit(clientIp)) {
      res.status(429).json({
        error: 'Rate limit reached for AI Command Agent. Please wait a moment before issuing another command.',
      });
      return;
    }

    const parsed = AgentPlanRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Please enter a valid command (1-1000 characters).' });
      return;
    }

    // Check optional Bearer token so the planner knows whether authenticated mutations are unlocked
    let isAuthenticated = false;
    let userRole: string | null = null;
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      const payload = verifyAuthToken(authHeader.slice(7).trim());
      if (payload) {
        isAuthenticated = true;
        userRole = payload.role;
      }
    }

    const { enrichedTrainees } = buildMlPipeline();
    const combatReady = enrichedTrainees.filter((t) => t.prediction.tier === 'Combat Ready').length;
    const atRisk = enrichedTrainees.filter((t) => t.prediction.tier === 'At Risk').length;
    const avgReadiness =
      enrichedTrainees.length > 0
        ? (
            enrichedTrainees.reduce((acc, t) => acc + t.prediction.readinessScore, 0) /
            enrichedTrainees.length
          ).toFixed(1)
        : '0';

    const overviewSummary = `Total trainees: ${enrichedTrainees.length}, Combat Ready: ${combatReady}, At Risk: ${atRisk}, Avg Readiness: ${avgReadiness}/100.`;
    const traineesSummary = enrichedTrainees
      .slice(0, 30)
      .map(
        (t) =>
          `${t.fullName} (${t.serviceId}, ${t.platoon}, ${t.prediction.tier}, Readiness ${t.prediction.readinessScore.toFixed(1)}, InjuryRisk ${t.prediction.injuryRiskPct.toFixed(1)}%)`
      )
      .join('; ');

    try {
      const plan = await generateAutonomousAgentPlan({
        prompt: parsed.data.prompt,
        currentSection: parsed.data.currentSection,
        isAuthenticated,
        userRole,
        overviewSummary,
        traineesSummary,
      });
      res.json(plan);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Unable to generate autonomous agent plan.';
      const status =
        message.includes('GEMINI_API_KEY') ||
        message.includes('503') ||
        message.includes('UNAVAILABLE') ||
        message.includes('temporarily unavailable')
          ? 503
          : message.includes('429') || message.includes('RESOURCE_EXHAUSTED')
            ? 429
            : 502;
      res.status(status).json({ error: message });
    }
  });

  // --- AI Command Agent Voice Transcription (Gemini 3.5 Transcribe) & Speech Reply (Gemini 3.8 Flash Lite TTS) ---
  app.post('/api/agent/voice/transcribe', async (req, res) => {
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    if (!checkAgentRateLimit(clientIp)) {
      res.status(429).json({
        error: 'Voice command rate limit reached. Please wait a moment and try again.',
      });
      return;
    }

    const parsed = AgentVoiceTranscribeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid audio recording payload. Please speak again.',
      });
      return;
    }

    try {
      const result = await transcribeAgentVoiceCommand({
        audioBase64: parsed.data.audioBase64,
        mimeType: parsed.data.mimeType,
      });
      res.json(result);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Unable to transcribe voice command.';
      const status = message.includes('GEMINI_API_KEY')
        ? 503
        : message.includes('429') || message.includes('RESOURCE_EXHAUSTED')
          ? 429
          : 502;
      res.status(status).json({ error: message });
    }
  });

  app.post('/api/agent/voice/speak', async (req, res) => {
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    if (!checkAgentRateLimit(clientIp)) {
      res.status(429).json({
        error: 'Voice playback rate limit reached. Please wait a moment.',
      });
      return;
    }

    const parsed = AgentVoiceSpeakSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Provide valid text (1-1200 characters) to synthesize.' });
      return;
    }

    try {
      const result = await synthesizeAgentReplySpeech({
        text: parsed.data.text,
        voiceName: parsed.data.voiceName,
      });
      res.json(result);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Unable to synthesize agent speech.';
      const status = message.includes('GEMINI_API_KEY')
        ? 503
        : message.includes('429') || message.includes('RESOURCE_EXHAUSTED')
          ? 429
          : 502;
      res.status(status).json({ error: message });
    }
  });

  // --- AI Agent Live Voice Call Briefing, Post-Call Summary & Optional Phone Dispatch ---
  const resolveTraineeCallBriefing = (traineeId: string, focusTopic?: string) => {
    const { enrichedTrainees } = buildMlPipeline();
    const found = enrichedTrainees.find((t) => t.id === traineeId);
    if (!found) return null;
    const assessments = repo.getAssessments(found.id);
    const sessions = repo.getExerciseSessions(found.id);
    const recommendations = generateRecommendationsForTrainee(
      found,
      found.latestAssessment,
      found.prediction,
      found.clusterName,
      repo.getCompletedRecommendationIds()
    );
    return buildTraineeCallBriefing({
      trainee: found,
      assessments,
      sessions,
      recommendations,
      focusTopic,
    });
  };

  app.get('/api/agent/call/briefing/:traineeId', (req, res) => {
    const focus = typeof req.query.focus === 'string' ? req.query.focus.slice(0, 240) : undefined;
    const briefing = resolveTraineeCallBriefing(req.params.traineeId, focus);
    if (!briefing) {
      res.status(404).json({ error: 'Trainee not found.' });
      return;
    }
    const twilioCreds = resolveTwilioCredentials();
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({
      briefing: {
        traineeId: briefing.traineeId,
        traineeName: briefing.traineeName,
        serviceId: briefing.serviceId,
        rank: briefing.rank,
        platoon: briefing.platoon,
        specialty: briefing.specialty,
        readinessScore: briefing.readinessScore,
        readinessTier: briefing.readinessTier,
        injuryRiskPct: briefing.injuryRiskPct,
        clusterName: briefing.clusterName,
        trendDelta: briefing.trendDelta,
        phoneNumber: briefing.phoneNumber,
        email: briefing.email,
        metricsSummary: briefing.metricsSummary,
        optimizationMethods: briefing.optimizationMethods,
      },
      twilioConfigured: twilioCreds.configured,
      twilioStatus: {
        ...twilioCreds.diagnostics,
        error: twilioCreds.error ?? null,
      },
    });
  });

  const CallSummaryRequestSchema = z.object({
    traineeId: z.string().trim().min(1).max(60),
    focusTopic: z.string().max(240).optional(),
    transcript: z
      .array(
        z.object({
          speaker: z.enum(['agent', 'trainee']),
          text: z.string().trim().min(1).max(2000),
        })
      )
      .max(80)
      .default([]),
  });

  app.post('/api/agent/call/summary', async (req, res) => {
    const parsed = CallSummaryRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid call summary request.' });
      return;
    }
    const briefing = resolveTraineeCallBriefing(parsed.data.traineeId, parsed.data.focusTopic);
    if (!briefing) {
      res.status(404).json({ error: 'Trainee not found.' });
      return;
    }
    try {
      const summary = await generatePostCallSummary({
        briefing,
        transcript: parsed.data.transcript,
      });
      res.json({ summary });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Unable to generate post-call optimization summary.',
      });
    }
  });

  const resolvePublicOrigin = (req: Request): string | null => {
    const envUrl = (process.env.APP_URL ?? '').trim().replace(/\/+$/, '');
    if (envUrl && /^https:\/\/[^/]+/i.test(envUrl) && !/localhost|127\.0\.0\.1/i.test(envUrl)) {
      return envUrl;
    }
    const rawHost = String(req.headers['x-forwarded-host'] || req.get('host') || '')
      .split(',')[0]
      .trim();
    if (!rawHost || /^localhost(?::|$)|^127\.0\.0\.1(?::|$)/i.test(rawHost)) {
      return null;
    }
    const rawProto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https')
      .split(',')[0]
      .trim()
      .toLowerCase();
    const proto = rawProto === 'http' ? 'https' : rawProto;
    return `${proto}://${rawHost}`;
  };

  const PhoneCallDispatchSchema = z.object({
    traineeId: z.string().trim().min(1).max(60),
    to: z.string().trim().min(10).max(24),
    voiceName: z.enum(['Charon', 'Fenrir', 'Zephyr', 'Kore', 'Puck']).optional(),
    focusTopic: z.string().max(240).optional(),
    saveNumberToProfile: z.boolean().optional(),
  });

  app.post('/api/agent/call/phone', requireAuth(), async (req, res) => {
    const twilioCreds = resolveTwilioCredentials();
    if (!twilioCreds.configured || !twilioCreds.accountSid || !twilioCreds.authHeader || !twilioCreds.fromNumber) {
      res.status(503).json({
        error:
          twilioCreds.error ||
          'Direct mobile calling requires TWILIO_ACCOUNT_SID, TWILIO_PHONE_NUMBER, and either TWILIO_AUTH_TOKEN or TWILIO_API_KEY_SID + TWILIO_API_KEY_SECRET in Settings > Secrets.',
      });
      return;
    }
    const { accountSid, authHeader, fromNumber } = twilioCreds;

    if (!(process.env.GEMINI_API_KEY ?? '').trim()) {
      res.status(503).json({
        error: 'GEMINI_API_KEY must be configured on the server so the AI coach can speak live on the mobile call.',
      });
      return;
    }

    const parsed = PhoneCallDispatchSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Enter a valid international mobile number (e.g. +1 555 234 5678).' });
      return;
    }

    const normalizedTo = normalizeE164PhoneNumber(parsed.data.to);
    if (!normalizedTo) {
      res.status(400).json({
        error: 'Invalid mobile number format. Include country code and 10–15 digits (e.g. +919876543210 or +15552345678).',
      });
      return;
    }

    const briefing = resolveTraineeCallBriefing(parsed.data.traineeId, parsed.data.focusTopic);
    if (!briefing) {
      res.status(404).json({ error: 'Trainee not found.' });
      return;
    }

    if (parsed.data.saveNumberToProfile) {
      repo.updateTrainee(parsed.data.traineeId, { whatsappNumber: normalizedTo });
      await cacheStore.invalidatePrefix('mfit:');
    }

    const publicOrigin = resolvePublicOrigin(req);
    if (!publicOrigin) {
      res.status(400).json({
        error:
          'A public HTTPS server URL (APP_URL) is required for live two-way mobile phone streaming. Run this app via its hosted Cloud Run URL or set APP_URL to your HTTPS tunnel.',
      });
      return;
    }

    const session = createMobileCallSession({
      traineeId: parsed.data.traineeId,
      toNumber: normalizedTo,
      voiceName: parsed.data.voiceName,
      focusTopic: parsed.data.focusTopic,
      briefing,
    });

    const twimlUrl = `${publicOrigin}/api/agent/call/twilio/twiml?session=${encodeURIComponent(session.sessionId)}&sig=${encodeURIComponent(session.sig)}`;
    const statusCallbackUrl = `${publicOrigin}/api/agent/call/twilio/status?session=${encodeURIComponent(session.sessionId)}&sig=${encodeURIComponent(session.sig)}`;

    try {
      const formBody = new URLSearchParams();
      formBody.append('To', normalizedTo);
      formBody.append('From', fromNumber);
      formBody.append('Url', twimlUrl);
      formBody.append('Method', 'POST');
      formBody.append('StatusCallback', statusCallbackUrl);
      formBody.append('StatusCallbackMethod', 'POST');
      for (const ev of ['initiated', 'ringing', 'answered', 'completed']) {
        formBody.append('StatusCallbackEvent', ev);
      }

      const upstream = await fetch(
        `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(accountSid)}/Calls.json`,
        {
          method: 'POST',
          headers: {
            Authorization: `Basic ${authHeader}`,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: formBody.toString(),
        }
      );
      const data = (await upstream.json().catch(() => ({}))) as { sid?: string; message?: string };
      if (!upstream.ok) {
        updateMobileCallStatus(session.sessionId, 'failed', {
          errorMessage: data.message || `Carrier rejected outbound call (${upstream.status}).`,
        });
        res.status(502).json({
          error: data.message || `Phone carrier rejected outbound call (status ${upstream.status}).`,
        });
        return;
      }

      updateMobileCallStatus(session.sessionId, 'ringing', { callSid: data.sid ?? 'queued' });
      res.json({
        placed: true,
        callSid: data.sid ?? 'queued',
        session: serializeMobileCallSession(session),
      });
    } catch {
      updateMobileCallStatus(session.sessionId, 'failed', {
        errorMessage: 'Unable to reach outbound mobile voice carrier.',
      });
      res.status(502).json({
        error: 'Unable to reach outbound mobile voice carrier. Check Twilio credentials and try again.',
      });
    }
  });

  // Twilio Voice webhook returning bidirectional <Connect><Stream> TwiML for live Gemini coaching
  app.all('/api/agent/call/twilio/twiml', (req, res) => {
    const sessionId = typeof req.query.session === 'string' ? req.query.session.trim() : '';
    const sig = typeof req.query.sig === 'string' ? req.query.sig.trim() : '';
    if (!verifyMobileSessionSignature(sessionId, sig)) {
      res.status(403).type('text/xml').send('<?xml version="1.0" encoding="UTF-8"?><Response><Hangup/></Response>');
      return;
    }

    const session = getMobileCallSession(sessionId);
    if (!session) {
      res.status(404).type('text/xml').send('<?xml version="1.0" encoding="UTF-8"?><Response><Hangup/></Response>');
      return;
    }

    const publicOrigin = resolvePublicOrigin(req) ?? `https://${String(req.get('host') ?? 'localhost')}`;
    const wsUrl = `${publicOrigin.replace(/^http/i, 'ws')}/api/agent/call/twilio/stream`;
    const xml = buildTwilioStreamTwiml({
      wsUrl,
      sessionId: session.sessionId,
      sig: session.sig,
      traineeName: session.traineeName,
    });
    res.setHeader('Cache-Control', 'private, no-store');
    res.status(200).type('text/xml; charset=utf-8').send(xml);
  });

  // Twilio StatusCallback webhook tracking live mobile call states
  app.post('/api/agent/call/twilio/status', (req, res) => {
    const sessionId = typeof req.query.session === 'string' ? req.query.session.trim() : '';
    const sig = typeof req.query.sig === 'string' ? req.query.sig.trim() : '';
    if (!verifyMobileSessionSignature(sessionId, sig)) {
      res.status(403).end();
      return;
    }
    const body = (req.body ?? {}) as { CallStatus?: string; CallSid?: string };
    const mapped = mapTwilioStatus(body.CallStatus);
    if (mapped) {
      updateMobileCallStatus(sessionId, mapped, { callSid: body.CallSid });
    }
    res.status(204).end();
  });

  // Live mobile call monitor (status + real-time transcript synced from Twilio <-> Gemini Live)
  app.get('/api/agent/call/mobile/:sessionId', requireAuth(), (req, res) => {
    const session = getMobileCallSession(req.params.sessionId);
    if (!session) {
      res.status(404).json({ error: 'Mobile call session not found.' });
      return;
    }
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ session: serializeMobileCallSession(session) });
  });

  app.post('/api/agent/call/mobile/:sessionId/hangup', requireAuth(), async (req, res) => {
    const ended = await hangupMobileCallSession(req.params.sessionId);
    const session = getMobileCallSession(req.params.sessionId);
    if (!ended || !session) {
      res.status(404).json({ error: 'Mobile call session not found.' });
      return;
    }
    res.json({ ended: true, session: serializeMobileCallSession(session) });
  });

  // --- Frontend Serving (Vite dev middleware or dist static) ---
  const distDir = path.resolve(process.cwd(), 'dist');
  const hasDistBuild = fs.existsSync(path.join(distDir, 'index.html'));
  const isProd =
    process.env.NODE_ENV === 'production' ||
    (hasDistBuild &&
      process.env.NODE_ENV !== 'development' &&
      !process.execArgv.some((arg) => arg.includes('tsx')));
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    // Browser Cache: Immutable 1-year cache for fingerprinted JS/CSS chunks
    app.use(
      '/assets',
      express.static(path.join(distDir, 'assets'), {
        maxAge: '365d',
        immutable: true,
        etag: true,
      })
    );
    // Browser Cache: 7-day cache for images, icons, fonts, and other static files
    app.use(
      express.static(distDir, {
        etag: true,
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('.html')) {
            res.setHeader('Cache-Control', 'no-cache, must-revalidate');
          } else if (/\.(?:png|jpe?g|webp|gif|svg|ico|woff2?|ttf)$/i.test(filePath)) {
            res.setHeader(
              'Cache-Control',
              'public, max-age=604800, stale-while-revalidate=86400'
            );
          } else if (/\.(?:js|css)$/i.test(filePath)) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          }
        },
      })
    );
    app.get('*', (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache, must-revalidate');
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const port = Number(process.env.PORT) || 3000;
  const httpServer = http.createServer(app);
  attachTraineeVoiceCallWebSocket(httpServer, resolveTraineeCallBriefing);
  attachTwilioMediaStreamWebSocket(httpServer);

  httpServer.listen(port, '0.0.0.0', () => {
    console.log(`MILITARY-FIT AI server listening on http://localhost:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start MILITARY-FIT AI server:', err);
  process.exit(1);
});
