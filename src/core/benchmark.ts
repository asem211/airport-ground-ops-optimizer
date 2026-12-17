import { DEMO_AIRPORT, buildScenarioConfig } from './data';
import { getMlCongestionModel } from './mlPredictor';
import { runSimulation } from './simulation';
import type { BenchmarkModeStats, BenchmarkSuiteResult, PlannerMode } from './types';

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((p / 100) * sorted.length)));
  return Number(sorted[idx].toFixed(2));
}

function mean(arr: number[]): number {
  if (arr.length === 0) return 0;
  return Number((arr.reduce((a, b) => a + b, 0) / arr.length).toFixed(2));
}

function stdDev(arr: number[], avg: number): number {
  if (arr.length <= 1) return 0;
  const variance = arr.reduce((a, b) => a + (b - avg) ** 2, 0) / arr.length;
  return Number(Math.sqrt(variance).toFixed(2));
}

const MODE_LABELS: Record<PlannerMode, string> = {
  B0_NAIVE: 'B0 Naive (FCFS)',
  B1_HEURISTIC: 'B1 Smart Heuristic',
  OPTIMIZER: 'Optimizer (CP-SAT + SIPP)',
  OPTIMIZER_ML: 'Optimizer + ML Predictor',
};

export function runMultiSeedBenchmark(
  presetId: string,
  seedCount = 30,
  baseSeed = 1000,
): BenchmarkSuiteResult {
  const modes: PlannerMode[] = ['B0_NAIVE', 'B1_HEURISTIC', 'OPTIMIZER', 'OPTIMIZER_ML'];
  const scenarioMeta = buildScenarioConfig(presetId, { seed: baseSeed });
  const mlModel = getMlCongestionModel();

  const stats: BenchmarkModeStats[] = modes.map((mode) => {
    const delays: number[] = [];
    const taxis: number[] = [];
    const throughputs: number[] = [];
    const churns: number[] = [];
    const computeTimes: number[] = [];
    let totalViolations = 0;

    for (let s = 0; s < seedCount; s++) {
      const cfg = buildScenarioConfig(presetId, { seed: baseSeed + s * 7 });
      const res = runSimulation(cfg, mode, DEMO_AIRPORT);
      delays.push(res.kpis.avgDelayMin);
      taxis.push(res.kpis.avgTaxiOutMin);
      throughputs.push(res.kpis.throughputPerHr);
      churns.push(res.kpis.planChurnCount);
      computeTimes.push(res.kpis.computeTimeMs);
      totalViolations += res.kpis.validatorViolations;
    }

    const sortedDelays = [...delays].sort((a, b) => a - b);
    const avgDelay = mean(delays);

    return {
      mode,
      label: MODE_LABELS[mode],
      meanDelayMin: avgDelay,
      sdDelayMin: stdDev(delays, avgDelay),
      p10DelayMin: percentile(sortedDelays, 10),
      p90DelayMin: percentile(sortedDelays, 90),
      meanTaxiOutMin: mean(taxis),
      meanThroughputPerHr: mean(throughputs),
      meanChurn: mean(churns),
      totalViolations,
      meanComputeMs: mean(computeTimes),
    };
  });

  const improvementPct = Number(
    (((mlModel.analyticMaeSec - mlModel.mlMaeSec) / Math.max(1, mlModel.analyticMaeSec)) * 100).toFixed(1),
  );

  return {
    scenarioId: scenarioMeta.id,
    scenarioName: scenarioMeta.name,
    seedCount,
    modes: stats,
    mlMetrics: {
      analyticMaeSec: mlModel.analyticMaeSec,
      mlMaeSec: mlModel.mlMaeSec,
      improvementPct,
      trainingSamples: mlModel.trainingSamples,
    },
  };
}
