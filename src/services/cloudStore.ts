import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  where,
} from 'firebase/firestore';
import type { User } from 'firebase/auth';
import { auth, db } from '../firebase';
import type { BenchmarkSuiteResult, PlannerMode, ScenarioConfig, SimulationResult } from '../core/types';

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export interface CloudScenarioRecord {
  id: string;
  ownerId: string;
  name: string;
  description: string;
  basePresetId: string;
  seed: number;
  windDirectionDeg: number;
  flightCount: number;
  delayRatePct: number;
  closedRunwayId: string;
  createdAtMs: number;
}

export interface CloudRunRecord {
  id: string;
  ownerId: string;
  scenarioName: string;
  mode: PlannerMode;
  seed: number;
  totalDelayMin: number;
  avgTaxiOutMin: number;
  throughputPerHr: number;
  gateUtilizationPct: number;
  planChurnCount: number;
  validatorViolations: number;
  computeTimeMs: number;
  createdAtMs: number;
}

export interface CloudBenchmarkRecord {
  id: string;
  ownerId: string;
  scenarioName: string;
  seedCount: number;
  b0MeanDelayMin: number;
  b1MeanDelayMin: number;
  optMeanDelayMin: number;
  optMlMeanDelayMin: number;
  mlTaxiMaeSec: number;
  analyticTaxiMaeSec: number;
  createdAtMs: number;
}

const ID_PATTERN = /^[a-zA-Z0-9_-]+$/;

function makeSafeId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now()}_${rand}`.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
}

function toMs(ts: unknown): number {
  if (ts && typeof ts === 'object' && 'toMillis' in ts && typeof (ts as { toMillis: () => number }).toMillis === 'function') {
    return (ts as { toMillis: () => number }).toMillis();
  }
  return Date.now();
}

export async function ensureUserProfile(user: User): Promise<void> {
  if (!user.uid || !user.emailVerified) return;
  const path = `users/${user.uid}/private/profile`;
  const ref = doc(db, 'users', user.uid, 'private', 'profile');
  try {
    const existing = await getDoc(ref);
    const displayName = (user.displayName || 'Operations User').trim().slice(0, 100) || 'Operations User';
    const email = (user.email || '').trim().slice(0, 254);
    if (!email) return;

    if (!existing.exists()) {
      await setDoc(ref, {
        uid: user.uid,
        displayName,
        email,
        role: 'operator',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function saveScenarioToCloud(
  user: User,
  input: {
    name: string;
    description: string;
    basePresetId: string;
    seed: number;
    windDirectionDeg: number;
    flightCount: number;
    delayRatePct: number;
    closedRunwayId: string;
  },
): Promise<CloudScenarioRecord> {
  const cleanName = input.name.trim().slice(0, 80);
  if (cleanName.length < 2) {
    throw new Error('Scenario name must be at least 2 characters.');
  }
  const cleanDesc = input.description.trim().slice(0, 280);
  const basePresetId = ID_PATTERN.test(input.basePresetId) ? input.basePresetId.slice(0, 64) : 'normal_day';
  const seed = Math.max(1, Math.min(999999, Math.round(input.seed)));
  const windDirectionDeg = Math.max(0, Math.min(360, Math.round(input.windDirectionDeg)));
  const flightCount = Math.max(4, Math.min(120, Math.round(input.flightCount)));
  const delayRatePct = Math.max(0, Math.min(100, Number(input.delayRatePct)));
  const closedRunwayId = input.closedRunwayId.trim().slice(0, 16);

  const id = makeSafeId('scn');
  const path = `scenarios/${id}`;
  try {
    await setDoc(doc(db, 'scenarios', id), {
      id,
      ownerId: user.uid,
      name: cleanName,
      description: cleanDesc,
      basePresetId,
      seed,
      windDirectionDeg,
      flightCount,
      delayRatePct,
      closedRunwayId,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return {
      id,
      ownerId: user.uid,
      name: cleanName,
      description: cleanDesc,
      basePresetId,
      seed,
      windDirectionDeg,
      flightCount,
      delayRatePct,
      closedRunwayId,
      createdAtMs: Date.now(),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function saveSimulationRunToCloud(
  user: User,
  sim: SimulationResult,
): Promise<CloudRunRecord> {
  const id = makeSafeId('run');
  const path = `simulationRuns/${id}`;
  const scenarioName = sim.scenarioName.trim().slice(0, 80) || 'Simulation Run';
  try {
    await setDoc(doc(db, 'simulationRuns', id), {
      id,
      ownerId: user.uid,
      scenarioName,
      mode: sim.mode,
      seed: Math.max(1, Math.min(999999, Math.round(sim.seed))),
      totalDelayMin: sim.kpis.totalDelayMin,
      avgTaxiOutMin: sim.kpis.avgTaxiOutMin,
      throughputPerHr: sim.kpis.throughputPerHr,
      gateUtilizationPct: sim.kpis.gateUtilizationPct,
      planChurnCount: Math.round(sim.kpis.planChurnCount),
      validatorViolations: Math.round(sim.kpis.validatorViolations),
      computeTimeMs: sim.kpis.computeTimeMs,
      status: 'completed',
      createdAt: serverTimestamp(),
    });
    return {
      id,
      ownerId: user.uid,
      scenarioName,
      mode: sim.mode,
      seed: sim.seed,
      totalDelayMin: sim.kpis.totalDelayMin,
      avgTaxiOutMin: sim.kpis.avgTaxiOutMin,
      throughputPerHr: sim.kpis.throughputPerHr,
      gateUtilizationPct: sim.kpis.gateUtilizationPct,
      planChurnCount: sim.kpis.planChurnCount,
      validatorViolations: sim.kpis.validatorViolations,
      computeTimeMs: sim.kpis.computeTimeMs,
      createdAtMs: Date.now(),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function saveBenchmarkSuiteToCloud(
  user: User,
  suite: BenchmarkSuiteResult,
): Promise<CloudBenchmarkRecord> {
  const id = makeSafeId('bmk');
  const path = `benchmarkSuites/${id}`;
  const b0 = suite.modes.find((m) => m.mode === 'B0_NAIVE')?.meanDelayMin ?? 0;
  const b1 = suite.modes.find((m) => m.mode === 'B1_HEURISTIC')?.meanDelayMin ?? 0;
  const opt = suite.modes.find((m) => m.mode === 'OPTIMIZER')?.meanDelayMin ?? 0;
  const optMl = suite.modes.find((m) => m.mode === 'OPTIMIZER_ML')?.meanDelayMin ?? 0;
  const scenarioName = suite.scenarioName.trim().slice(0, 80) || 'Benchmark';

  try {
    await setDoc(doc(db, 'benchmarkSuites', id), {
      id,
      ownerId: user.uid,
      scenarioName,
      seedCount: Math.max(1, Math.min(200, Math.round(suite.seedCount))),
      b0MeanDelayMin: b0,
      b1MeanDelayMin: b1,
      optMeanDelayMin: opt,
      optMlMeanDelayMin: optMl,
      mlTaxiMaeSec: suite.mlMetrics.mlMaeSec,
      analyticTaxiMaeSec: suite.mlMetrics.analyticMaeSec,
      status: 'completed',
      createdAt: serverTimestamp(),
    });
    return {
      id,
      ownerId: user.uid,
      scenarioName,
      seedCount: suite.seedCount,
      b0MeanDelayMin: b0,
      b1MeanDelayMin: b1,
      optMeanDelayMin: opt,
      optMlMeanDelayMin: optMl,
      mlTaxiMaeSec: suite.mlMetrics.mlMaeSec,
      analyticTaxiMaeSec: suite.mlMetrics.analyticMaeSec,
      createdAtMs: Date.now(),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function loadUserCloudWorkspace(user: User): Promise<{
  scenarios: CloudScenarioRecord[];
  runs: CloudRunRecord[];
  benchmarks: CloudBenchmarkRecord[];
}> {
  const uid = user.uid;

  let scenarios: CloudScenarioRecord[] = [];
  try {
    const q = query(collection(db, 'scenarios'), where('ownerId', '==', uid), limit(25));
    const snap = await getDocs(q);
    scenarios = snap.docs
      .map((d) => {
        const data = d.data();
        return {
          id: String(data.id ?? d.id),
          ownerId: String(data.ownerId ?? uid),
          name: String(data.name ?? ''),
          description: String(data.description ?? ''),
          basePresetId: String(data.basePresetId ?? 'normal_day'),
          seed: Number(data.seed ?? 101),
          windDirectionDeg: Number(data.windDirectionDeg ?? 270),
          flightCount: Number(data.flightCount ?? 24),
          delayRatePct: Number(data.delayRatePct ?? 12),
          closedRunwayId: String(data.closedRunwayId ?? ''),
          createdAtMs: toMs(data.createdAt),
        };
      })
      .sort((a, b) => b.createdAtMs - a.createdAtMs);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'scenarios');
  }

  let runs: CloudRunRecord[] = [];
  try {
    const q = query(collection(db, 'simulationRuns'), where('ownerId', '==', uid), limit(25));
    const snap = await getDocs(q);
    runs = snap.docs
      .map((d) => {
        const data = d.data();
        return {
          id: String(data.id ?? d.id),
          ownerId: String(data.ownerId ?? uid),
          scenarioName: String(data.scenarioName ?? ''),
          mode: data.mode as PlannerMode,
          seed: Number(data.seed ?? 101),
          totalDelayMin: Number(data.totalDelayMin ?? 0),
          avgTaxiOutMin: Number(data.avgTaxiOutMin ?? 0),
          throughputPerHr: Number(data.throughputPerHr ?? 0),
          gateUtilizationPct: Number(data.gateUtilizationPct ?? 0),
          planChurnCount: Number(data.planChurnCount ?? 0),
          validatorViolations: Number(data.validatorViolations ?? 0),
          computeTimeMs: Number(data.computeTimeMs ?? 0),
          createdAtMs: toMs(data.createdAt),
        };
      })
      .sort((a, b) => b.createdAtMs - a.createdAtMs);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'simulationRuns');
  }

  let benchmarks: CloudBenchmarkRecord[] = [];
  try {
    const q = query(collection(db, 'benchmarkSuites'), where('ownerId', '==', uid), limit(25));
    const snap = await getDocs(q);
    benchmarks = snap.docs
      .map((d) => {
        const data = d.data();
        return {
          id: String(data.id ?? d.id),
          ownerId: String(data.ownerId ?? uid),
          scenarioName: String(data.scenarioName ?? ''),
          seedCount: Number(data.seedCount ?? 30),
          b0MeanDelayMin: Number(data.b0MeanDelayMin ?? 0),
          b1MeanDelayMin: Number(data.b1MeanDelayMin ?? 0),
          optMeanDelayMin: Number(data.optMeanDelayMin ?? 0),
          optMlMeanDelayMin: Number(data.optMlMeanDelayMin ?? 0),
          mlTaxiMaeSec: Number(data.mlTaxiMaeSec ?? 0),
          analyticTaxiMaeSec: Number(data.analyticTaxiMaeSec ?? 0),
          createdAtMs: toMs(data.createdAt),
        };
      })
      .sort((a, b) => b.createdAtMs - a.createdAtMs);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'benchmarkSuites');
  }

  return { scenarios, runs, benchmarks };
}

export async function deleteCloudDocument(
  collectionName: 'scenarios' | 'simulationRuns' | 'benchmarkSuites',
  docId: string,
): Promise<void> {
  const path = `${collectionName}/${docId}`;
  try {
    await deleteDoc(doc(db, collectionName, docId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export function scenarioConfigFromCloud(rec: CloudScenarioRecord, buildFn: (presetId: string, overrides: Partial<ScenarioConfig>) => ScenarioConfig): ScenarioConfig {
  return buildFn(rec.basePresetId, {
    name: rec.name,
    description: rec.description,
    seed: rec.seed,
    windDirectionDeg: rec.windDirectionDeg,
    flightCount: rec.flightCount,
    delayRatePct: rec.delayRatePct,
    closedRunwayId: rec.closedRunwayId,
  });
}
