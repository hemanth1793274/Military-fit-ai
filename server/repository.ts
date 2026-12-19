import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MongoClient, type Db } from 'mongodb';
import type { ExerciseSession, FitnessAssessment, Trainee } from '../src/types/domain.ts';
import type { StoredUser } from './auth.ts';
import { createSeedDataset } from './seedData.ts';

export interface DatabaseDocument {
  users: StoredUser[];
  trainees: Trainee[];
  assessments: FitnessAssessment[];
  exerciseSessions: ExerciseSession[];
  completedRecommendationIds: string[];
  preferredClusterCount: number;
  updatedAt: string;
}

interface AppSettingsDoc {
  _id: string;
  completedRecommendationIds: string[];
  preferredClusterCount: number;
  updatedAt: string;
}

const PRIMARY_DATA_DIR = path.resolve(process.cwd(), 'data');
const FALLBACK_DATA_DIR = path.resolve(os.tmpdir(), 'military-fit-data');

function resolveDbPaths(dir: string): { dataDir: string; dbFile: string } {
  const dbFile = path.resolve(dir, 'military-fit-db.json');
  if (!dbFile.startsWith(dir + path.sep)) {
    throw new Error('Invalid database file path.');
  }
  return { dataDir: dir, dbFile };
}

function createInitialDocument(): DatabaseDocument {
  const seed = createSeedDataset();
  return {
    users: [],
    trainees: seed.trainees,
    assessments: seed.assessments,
    exerciseSessions: seed.exerciseSessions,
    completedRecommendationIds: [],
    preferredClusterCount: 4,
    updatedAt: new Date().toISOString(),
  };
}

function stripMongoId<T extends object>(doc: T & { _id?: unknown }): T {
  const copy = { ...doc };
  delete copy._id;
  return copy;
}

export class MilitaryFitRepository {
  private doc: DatabaseDocument;
  private dataDir: string;
  private dbFile: string;
  private mongoClient: MongoClient | null = null;
  private mongoDb: Db | null = null;

  constructor() {
    const primary = resolveDbPaths(PRIMARY_DATA_DIR);
    this.dataDir = primary.dataDir;
    this.dbFile = primary.dbFile;
    this.doc = this.loadFromDisk();
  }

  public getDatastoreName(): 'mongodb' | 'local-persistent-json' {
    return this.mongoDb ? 'mongodb' : 'local-persistent-json';
  }

  public async initMongo(): Promise<void> {
    const uri = (process.env.MONGODB_URI ?? '').trim();
    if (!uri) return;

    try {
      const client = new MongoClient(uri, {
        serverSelectionTimeoutMS: 4000,
        connectTimeoutMS: 4000,
      });
      await client.connect();
      const dbName = (process.env.MONGODB_DB_NAME ?? '').trim() || 'military_fit_ai';
      const db = client.db(dbName);
      await db.command({ ping: 1 });

      this.mongoClient = client;
      this.mongoDb = db;

      await Promise.all([
        db.collection<StoredUser>('users').createIndex({ id: 1 }, { unique: true }),
        db.collection<Trainee>('trainees').createIndex({ id: 1 }, { unique: true }),
        db.collection<FitnessAssessment>('assessments').createIndex({ id: 1 }, { unique: true }),
        db.collection<ExerciseSession>('exerciseSessions').createIndex({ id: 1 }, { unique: true }),
      ]);

      const [users, trainees, assessments, exerciseSessions, settings] = await Promise.all([
        db.collection<StoredUser>('users').find({}).toArray(),
        db.collection<Trainee>('trainees').find({}).toArray(),
        db.collection<FitnessAssessment>('assessments').find({}).toArray(),
        db.collection<ExerciseSession>('exerciseSessions').find({}).toArray(),
        db.collection<AppSettingsDoc>('settings').findOne({ _id: 'app_settings' }),
      ]);

      if (trainees.length === 0) {
        // First-time MongoDB initialization: seed permanent collections from initial dataset
        await this.syncFullDocumentToMongo(this.doc);
      } else {
        this.doc = {
          users: users.map((u) => stripMongoId(u)),
          trainees: trainees.map((t) => stripMongoId(t)),
          assessments: assessments.map((a) => stripMongoId(a)),
          exerciseSessions: exerciseSessions.map((s) => stripMongoId(s)),
          completedRecommendationIds: settings?.completedRecommendationIds ?? [],
          preferredClusterCount: settings?.preferredClusterCount ?? 4,
          updatedAt: settings?.updatedAt ?? new Date().toISOString(),
        };
      }
    } catch {
      // Fall back safely to local JSON repository if MongoDB URI is unreachable
      if (this.mongoClient) {
        try {
          await this.mongoClient.close();
        } catch {
          // ignore close error
        }
      }
      this.mongoClient = null;
      this.mongoDb = null;
    }
  }

  private async syncFullDocumentToMongo(doc: DatabaseDocument): Promise<void> {
    if (!this.mongoDb) return;
    const db = this.mongoDb;
    if (doc.users.length > 0) {
      await db.collection<StoredUser>('users').insertMany(doc.users, { ordered: false }).catch(() => undefined);
    }
    if (doc.trainees.length > 0) {
      await db.collection<Trainee>('trainees').insertMany(doc.trainees, { ordered: false }).catch(() => undefined);
    }
    if (doc.assessments.length > 0) {
      await db
        .collection<FitnessAssessment>('assessments')
        .insertMany(doc.assessments, { ordered: false })
        .catch(() => undefined);
    }
    if (doc.exerciseSessions.length > 0) {
      await db
        .collection<ExerciseSession>('exerciseSessions')
        .insertMany(doc.exerciseSessions, { ordered: false })
        .catch(() => undefined);
    }
    await db.collection<AppSettingsDoc>('settings').replaceOne(
      { _id: 'app_settings' },
      {
        completedRecommendationIds: doc.completedRecommendationIds,
        preferredClusterCount: doc.preferredClusterCount,
        updatedAt: doc.updatedAt,
      },
      { upsert: true }
    );
  }

  private runMongoWrite(op: (db: Db) => Promise<unknown>): void {
    if (!this.mongoDb) return;
    void op(this.mongoDb).catch((err) => {
      console.error('MongoDB write-through error:', err instanceof Error ? err.message : err);
    });
  }

  private loadFromDisk(): DatabaseDocument {
    for (const candidateDir of [PRIMARY_DATA_DIR, FALLBACK_DATA_DIR]) {
      const { dbFile } = resolveDbPaths(candidateDir);
      try {
        if (fs.existsSync(dbFile)) {
          const raw = fs.readFileSync(dbFile, 'utf8');
          const parsed = JSON.parse(raw) as Partial<DatabaseDocument>;
          if (Array.isArray(parsed.trainees) && Array.isArray(parsed.assessments)) {
            this.dataDir = candidateDir;
            this.dbFile = dbFile;
            return {
              users: Array.isArray(parsed.users) ? parsed.users : [],
              trainees: parsed.trainees,
              assessments: parsed.assessments,
              exerciseSessions: Array.isArray(parsed.exerciseSessions)
                ? parsed.exerciseSessions
                : [],
              completedRecommendationIds: Array.isArray(parsed.completedRecommendationIds)
                ? parsed.completedRecommendationIds
                : [],
              preferredClusterCount:
                typeof parsed.preferredClusterCount === 'number'
                  ? parsed.preferredClusterCount
                  : 4,
              updatedAt: parsed.updatedAt ?? new Date().toISOString(),
            };
          }
        }
      } catch {
        // Try next location or fall through to clean seed initialization
      }
    }

    const fresh = createInitialDocument();
    this.persistLocal(fresh);
    return fresh;
  }

  private writeAtomic(dataDir: string, dbFile: string, nextDoc: DatabaseDocument): void {
    fs.mkdirSync(dataDir, { recursive: true });
    nextDoc.updatedAt = new Date().toISOString();
    const tmpPath = `${dbFile}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(nextDoc, null, 2), 'utf8');
    fs.renameSync(tmpPath, dbFile);
  }

  private persistLocal(nextDoc: DatabaseDocument): void {
    if (this.mongoDb) {
      nextDoc.updatedAt = new Date().toISOString();
      return;
    }
    try {
      this.writeAtomic(this.dataDir, this.dbFile, nextDoc);
    } catch {
      const fallback = resolveDbPaths(FALLBACK_DATA_DIR);
      this.dataDir = fallback.dataDir;
      this.dbFile = fallback.dbFile;
      try {
        this.writeAtomic(this.dataDir, this.dbFile, nextDoc);
      } catch {
        // Keep in-memory state working even if filesystem is strictly read-only
      }
    }
  }

  public getSnapshot(): DatabaseDocument {
    return this.doc;
  }

  public hasCommander(): boolean {
    return this.doc.users.some((u) => u.role === 'commander');
  }

  public findUserByEmail(email: string): StoredUser | undefined {
    const normalized = email.trim().toLowerCase();
    return this.doc.users.find((u) => u.email.toLowerCase() === normalized);
  }

  public findUserById(id: string): StoredUser | undefined {
    return this.doc.users.find((u) => u.id === id);
  }

  public createUser(user: StoredUser): StoredUser {
    this.doc.users.push(user);
    this.persistLocal(this.doc);
    this.runMongoWrite((db) =>
      db.collection<StoredUser>('users').replaceOne({ id: user.id }, user, { upsert: true })
    );
    return user;
  }

  public updateUserFace(userId: string, descriptor: number[] | null): StoredUser | null {
    const idx = this.doc.users.findIndex((u) => u.id === userId);
    if (idx === -1) return null;
    const existing = this.doc.users[idx];
    const updated: StoredUser = { ...existing };
    if (descriptor && descriptor.length > 0) {
      updated.faceDescriptor = descriptor;
      updated.faceEnrolledAt = new Date().toISOString();
    } else {
      delete updated.faceDescriptor;
      delete updated.faceEnrolledAt;
    }
    this.doc.users[idx] = updated;
    this.persistLocal(this.doc);
    this.runMongoWrite((db) =>
      db.collection<StoredUser>('users').replaceOne({ id: userId }, updated, { upsert: true })
    );
    return updated;
  }

  public getUsersWithFaceEnrolled(): StoredUser[] {
    return this.doc.users.filter(
      (u) => Array.isArray(u.faceDescriptor) && u.faceDescriptor.length > 0
    );
  }

  public countFaceEnrolledUsers(): number {
    return this.getUsersWithFaceEnrolled().length;
  }

  public getTrainees(): Trainee[] {
    return this.doc.trainees;
  }

  public getTraineeById(id: string): Trainee | undefined {
    return this.doc.trainees.find((t) => t.id === id);
  }

  public addTrainee(trainee: Trainee): Trainee {
    this.doc.trainees.unshift(trainee);
    this.persistLocal(this.doc);
    this.runMongoWrite((db) =>
      db.collection<Trainee>('trainees').replaceOne({ id: trainee.id }, trainee, { upsert: true })
    );
    return trainee;
  }

  public updateTrainee(id: string, patch: Partial<Trainee>): Trainee | null {
    const idx = this.doc.trainees.findIndex((t) => t.id === id);
    if (idx === -1) return null;
    const updated: Trainee = { ...this.doc.trainees[idx], ...patch, id };
    this.doc.trainees[idx] = updated;
    this.persistLocal(this.doc);
    this.runMongoWrite((db) =>
      db.collection<Trainee>('trainees').replaceOne({ id }, updated, { upsert: true })
    );
    return updated;
  }

  public deleteTrainee(id: string): boolean {
    const prevLen = this.doc.trainees.length;
    this.doc.trainees = this.doc.trainees.filter((t) => t.id !== id);
    if (this.doc.trainees.length === prevLen) return false;
    this.doc.assessments = this.doc.assessments.filter((a) => a.traineeId !== id);
    this.doc.exerciseSessions = this.doc.exerciseSessions.filter((s) => s.traineeId !== id);
    this.persistLocal(this.doc);
    this.runMongoWrite((db) =>
      Promise.all([
        db.collection<Trainee>('trainees').deleteOne({ id }),
        db.collection<FitnessAssessment>('assessments').deleteMany({ traineeId: id }),
        db.collection<ExerciseSession>('exerciseSessions').deleteMany({ traineeId: id }),
      ])
    );
    return true;
  }

  public getAssessments(traineeId?: string): FitnessAssessment[] {
    const list = traineeId
      ? this.doc.assessments.filter((a) => a.traineeId === traineeId)
      : this.doc.assessments;
    return [...list].sort((a, b) => b.assessedAt.localeCompare(a.assessedAt));
  }

  public addAssessment(assessment: FitnessAssessment): FitnessAssessment {
    this.doc.assessments.push(assessment);
    this.persistLocal(this.doc);
    this.runMongoWrite((db) =>
      db
        .collection<FitnessAssessment>('assessments')
        .replaceOne({ id: assessment.id }, assessment, { upsert: true })
    );
    return assessment;
  }

  public getExerciseSessions(traineeId?: string): ExerciseSession[] {
    const list = traineeId
      ? this.doc.exerciseSessions.filter((s) => s.traineeId === traineeId)
      : this.doc.exerciseSessions;
    return [...list].sort((a, b) => b.recordedAt.localeCompare(a.recordedAt));
  }

  public addExerciseSession(session: ExerciseSession): ExerciseSession {
    this.doc.exerciseSessions.unshift(session);
    this.persistLocal(this.doc);
    this.runMongoWrite((db) =>
      db
        .collection<ExerciseSession>('exerciseSessions')
        .replaceOne({ id: session.id }, session, { upsert: true })
    );
    return session;
  }

  public getCompletedRecommendationIds(): Set<string> {
    return new Set(this.doc.completedRecommendationIds);
  }

  public setRecommendationCompleted(id: string, completed: boolean): void {
    const set = new Set(this.doc.completedRecommendationIds);
    if (completed) set.add(id);
    else set.delete(id);
    this.doc.completedRecommendationIds = Array.from(set);
    this.persistLocal(this.doc);
    this.runMongoWrite((db) =>
      db.collection<AppSettingsDoc>('settings').replaceOne(
        { _id: 'app_settings' },
        {
          completedRecommendationIds: this.doc.completedRecommendationIds,
          preferredClusterCount: this.doc.preferredClusterCount,
          updatedAt: this.doc.updatedAt,
        },
        { upsert: true }
      )
    );
  }

  public getPreferredClusterCount(): number {
    return this.doc.preferredClusterCount;
  }

  public setPreferredClusterCount(k: number): void {
    this.doc.preferredClusterCount = k;
    this.persistLocal(this.doc);
    this.runMongoWrite((db) =>
      db.collection<AppSettingsDoc>('settings').replaceOne(
        { _id: 'app_settings' },
        {
          completedRecommendationIds: this.doc.completedRecommendationIds,
          preferredClusterCount: this.doc.preferredClusterCount,
          updatedAt: this.doc.updatedAt,
        },
        { upsert: true }
      )
    );
  }
}
