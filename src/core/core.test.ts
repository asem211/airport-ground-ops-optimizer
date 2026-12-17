import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEMO_AIRPORT,
  SCENARIO_PRESETS,
  buildScenarioConfig,
  validateAirportGraph,
} from './data';
import { runGoldenSuite } from './goldenScenarios';
import { getMlCongestionModel } from './mlPredictor';
import { getLiveWorldSnapshot, runSimulation } from './simulation';
import { runMultiSeedBenchmark } from './benchmark';
import type { PlannerMode } from './types';

test('M0: Demo airport graph is connected and every stand reaches all runways', () => {
  const res = validateAirportGraph(DEMO_AIRPORT);
  assert.equal(res.valid, true, res.errors.join('; '));
});

test('Golden scenarios (1..5) all pass independent validator', () => {
  const results = runGoldenSuite();
  assert.equal(results.length, 5);
  for (const r of results) {
    assert.equal(r.passed, true, `${r.id} failed: ${r.detail}`);
  }
});

test('Determinism: identical (scenario, seed, mode) produces identical assignments and KPIs', () => {
  const cfg = buildScenarioConfig('peak_bank', { seed: 777 });
  const runA = runSimulation(cfg, 'OPTIMIZER', DEMO_AIRPORT);
  const runB = runSimulation(cfg, 'OPTIMIZER', DEMO_AIRPORT);
  assert.equal(runA.kpis.totalDelayMin, runB.kpis.totalDelayMin);
  assert.equal(runA.kpis.avgTaxiOutMin, runB.kpis.avgTaxiOutMin);
  assert.deepEqual(
    runA.flights.map((f) => ({ id: f.flightId, stand: f.standId, ttot: f.ttotSec })),
    runB.flights.map((f) => ({ id: f.flightId, stand: f.standId, ttot: f.ttotSec })),
  );
});

test('All presets validate cleanly under OPTIMIZER and OPTIMIZER_ML', () => {
  const modes: PlannerMode[] = ['B0_NAIVE', 'B1_HEURISTIC', 'OPTIMIZER', 'OPTIMIZER_ML'];
  for (const preset of SCENARIO_PRESETS) {
    const cfg = buildScenarioConfig(preset.id);
    const results = new Map<PlannerMode, ReturnType<typeof runSimulation>>();
    for (const mode of modes) {
      const res = runSimulation(cfg, mode, DEMO_AIRPORT);
      results.set(mode, res);
      assert.equal(
        res.validation.valid,
        true,
        `${preset.id} [${mode}] failed validator: ${res.validation.violations.map((v) => v.message).join(' | ')}`,
      );
    }
    const b0 = results.get('B0_NAIVE')!;
    const opt = results.get('OPTIMIZER')!;
    assert.ok(
      opt.kpis.totalDelayMin <= b0.kpis.totalDelayMin + 2,
      `Expected OPTIMIZER delay (${opt.kpis.totalDelayMin}) <= B0 (${b0.kpis.totalDelayMin}) on ${preset.id}`,
    );
  }
});

test('ML congestion predictor improves out-of-sample MAE over analytic baseline', () => {
  const model = getMlCongestionModel();
  assert.ok(model.trainingSamples >= 400);
  assert.ok(
    model.mlMaeSec < model.analyticMaeSec,
    `Expected ML MAE (${model.mlMaeSec}s) < Analytic MAE (${model.analyticMaeSec}s)`,
  );
});

test('Live world snapshot interpolates aircraft, vehicles, and stand status cleanly', () => {
  const cfg = buildScenarioConfig('normal_day', { seed: 101 });
  const sim = runSimulation(cfg, 'OPTIMIZER', DEMO_AIRPORT);
  const midTime = Math.round((sim.startSec + sim.endSec) / 2);
  const snap = getLiveWorldSnapshot(sim, midTime);
  assert.ok(snap.aircraft.length >= 1, 'Expected active aircraft at mid-simulation');
  for (const ac of snap.aircraft) {
    assert.ok(Number.isFinite(ac.x) && Number.isFinite(ac.y));
    assert.ok(ac.altitudeFt >= DEMO_AIRPORT.fieldElevationFt);
    assert.ok(ac.trail.length >= 1);
  }
});

test('Benchmark harness produces complete spread metrics across modes', () => {
  const suite = runMultiSeedBenchmark('peak_bank', 6, 100);
  assert.equal(suite.seedCount, 6);
  assert.equal(suite.modes.length, 4);
  for (const m of suite.modes) {
    assert.equal(m.totalViolations, 0);
    assert.ok(m.meanDelayMin >= 0);
    assert.ok(m.p90DelayMin >= m.p10DelayMin);
  }
});
