import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth';
import {
  AlertTriangle,
  CloudUpload,
  Pause,
  Play,
  RotateCcw,
  SkipForward,
  SlidersHorizontal,
} from 'lucide-react';
import { AirfieldCanvas } from './components/AirfieldCanvas';
import { BenchmarksView } from './components/BenchmarksView';
import { CloudWorkspaceView } from './components/CloudWorkspaceView';
import { GateGantt } from './components/GateGantt';
import { ValidatorView } from './components/ValidatorView';
import { formatSimClock, formatSimShort } from './components/formatTime';
import { DEMO_AIRPORT, SCENARIO_PRESETS, buildScenarioConfig } from './core/data';
import { runSimulation } from './core/simulation';
import type {
  BenchmarkSuiteResult,
  PlannerMode,
  ScenarioConfig,
  SimulationResult,
} from './core/types';
import { auth, googleProvider } from './firebase';
import {
  deleteCloudDocument,
  ensureUserProfile,
  loadUserCloudWorkspace,
  saveBenchmarkSuiteToCloud,
  saveScenarioToCloud,
  saveSimulationRunToCloud,
  scenarioConfigFromCloud,
  type CloudBenchmarkRecord,
  type CloudRunRecord,
  type CloudScenarioRecord,
} from './services/cloudStore';

type NavTab = 'airfield' | 'benchmarks' | 'validator' | 'cloud';

const MODE_OPTIONS: { id: PlannerMode; label: string }[] = [
  { id: 'B0_NAIVE', label: 'B0 Naive' },
  { id: 'B1_HEURISTIC', label: 'B1 Heuristic' },
  { id: 'OPTIMIZER', label: 'Optimizer' },
  { id: 'OPTIMIZER_ML', label: 'Optimizer + ML' },
];

export default function App() {
  const [activeTab, setActiveTab] = useState<NavTab>('airfield');
  const [scenario, setScenario] = useState<ScenarioConfig>(() =>
    buildScenarioConfig('peak_bank'),
  );
  const [plannerMode, setPlannerMode] = useState<PlannerMode>('OPTIMIZER');

  // Previous simulation reference for rolling-horizon replanning
  const [replanOrigin, setReplanOrigin] = useState<{
    prev: SimulationResult;
    atSec: number;
  } | null>(null);

  const sim = useMemo(
    () =>
      runSimulation(
        scenario,
        plannerMode,
        DEMO_AIRPORT,
        replanOrigin?.prev,
        replanOrigin?.atSec,
      ),
    [scenario, plannerMode, replanOrigin],
  );

  // Baseline B0 reference on exact same scenario for honest KPI delta
  const baselineB0 = useMemo(
    () => runSimulation(scenario, 'B0_NAIVE', DEMO_AIRPORT),
    [scenario],
  );

  // Playback state (60fps interpolation)
  const [simTimeSec, setSimTimeSec] = useState<number>(() => sim.startSec + 420);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [speed, setSpeed] = useState<number>(20);
  const [selectedFlightId, setSelectedFlightId] = useState<string | null>(
    () => sim.flights[0]?.flightId ?? null,
  );
  const [showRouteOverlay, setShowRouteOverlay] = useState(true);
  const [showTrails, setShowTrails] = useState(true);
  const [showVehicles, setShowVehicles] = useState(true);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  // Firebase Auth & Cloud state
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [loadingCloud, setLoadingCloud] = useState(false);
  const [cloudScenarios, setCloudScenarios] = useState<CloudScenarioRecord[]>([]);
  const [cloudRuns, setCloudRuns] = useState<CloudRunRecord[]>([]);
  const [cloudBenchmarks, setCloudBenchmarks] = useState<CloudBenchmarkRecord[]>([]);

  const refreshCloud = useCallback(async (u: User) => {
    if (!u.emailVerified) return;
    setLoadingCloud(true);
    try {
      await ensureUserProfile(u);
      const workspace = await loadUserCloudWorkspace(u);
      setCloudScenarios(workspace.scenarios);
      setCloudRuns(workspace.runs);
      setCloudBenchmarks(workspace.benchmarks);
    } finally {
      setLoadingCloud(false);
    }
  }, []);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (u) => {
      setUser(u);
      setAuthReady(true);
      if (u && u.emailVerified) {
        void refreshCloud(u);
      } else {
        setCloudScenarios([]);
        setCloudRuns([]);
        setCloudBenchmarks([]);
      }
    });
    return unsub;
  }, [refreshCloud]);

  // 60fps animation loop
  const lastFrameRef = useRef<number | null>(null);
  useEffect(() => {
    if (!isPlaying) {
      lastFrameRef.current = null;
      return;
    }
    let rafId = 0;
    const tick = (now: number) => {
      if (lastFrameRef.current !== null) {
        const dtSec = Math.min(0.1, (now - lastFrameRef.current) / 1000);
        setSimTimeSec((prev) => {
          const next = prev + dtSec * speed;
          if (next >= sim.endSec) {
            setIsPlaying(false);
            return sim.endSec;
          }
          return next;
        });
      }
      lastFrameRef.current = now;
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, speed, sim.endSec]);

  const showNotice = useCallback((msg: string) => {
    setToastMessage(msg);
    window.setTimeout(() => {
      setToastMessage((cur) => (cur === msg ? null : cur));
    }, 4500);
  }, []);

  const handleSelectPreset = (presetId: string) => {
    const nextCfg = buildScenarioConfig(presetId);
    setReplanOrigin(null);
    setScenario(nextCfg);
    setIsPlaying(false);
    setSimTimeSec(nextCfg.flights[0]?.scheduledArrivalSec ? nextCfg.flights[0].scheduledArrivalSec + 320 : 600);
    setSelectedFlightId(nextCfg.flights[0]?.id ?? null);
  };

  const handleChangeMode = (mode: PlannerMode) => {
    setReplanOrigin(null);
    setPlannerMode(mode);
  };

  const handleInjectDelayWave = () => {
    const trigger = Math.round(simTimeSec);
    setReplanOrigin({ prev: sim, atSec: trigger });
    setScenario((prev) => ({
      ...prev,
      disruptions: [
        ...prev.disruptions,
        {
          id: `DIS_INJ_${Date.now()}`,
          kind: 'DELAY_WAVE',
          triggerSec: trigger,
          durationSec: 2400,
          delayAddedSec: 1200,
          affectedRatio: 0.2,
          description: `Operator injected +20m delay wave on 20% of arrivals after ${formatSimShort(trigger)}.`,
        },
      ],
    }));
    showNotice('Rolling-horizon replan triggered (+20m delay wave injected).');
  };

  const handleToggleRunwayClosure = () => {
    const trigger = Math.round(simTimeSec);
    const nextClosed = scenario.closedRunwayId === '27R' ? '' : '27R';
    setReplanOrigin({ prev: sim, atSec: trigger });
    setScenario((prev) => ({
      ...prev,
      closedRunwayId: nextClosed,
      disruptions: nextClosed
        ? [
            ...prev.disruptions,
            {
              id: `DIS_RWY_OP_${Date.now()}`,
              kind: 'RUNWAY_CLOSURE',
              triggerSec: trigger,
              durationSec: 3600,
              targetRunwayId: '27R',
              description: `Runway 27R closed at ${formatSimShort(trigger)}; traffic routed to 27L.`,
            },
          ]
        : prev.disruptions,
    }));
    showNotice(
      nextClosed
        ? 'Runway 27R closed; single-runway sequence replanned.'
        : 'Runway 27R reopened; dual-runway operations restored.',
    );
  };

  const handleSignIn = async () => {
    try {
      await signInWithPopup(auth, googleProvider);
      showNotice('Signed in with Google.');
    } catch (err) {
      showNotice(err instanceof Error ? err.message : 'Google sign-in cancelled or failed.');
    }
  };

  const handleSignOut = async () => {
    await signOut(auth);
    showNotice('Signed out.');
  };

  const handleSaveRun = async () => {
    if (!user || !user.emailVerified) {
      setActiveTab('cloud');
      showNotice('Sign in with Google to save simulation runs to Cloud Firestore.');
      return;
    }
    const rec = await saveSimulationRunToCloud(user, sim);
    setCloudRuns((prev) => [rec, ...prev]);
    showNotice(`Saved ${sim.mode} run (${sim.kpis.totalDelayMin}m delay) to Cloud Firestore.`);
  };

  const handleSaveBenchmark = async (suite: BenchmarkSuiteResult) => {
    if (!user || !user.emailVerified) return;
    const rec = await saveBenchmarkSuiteToCloud(user, suite);
    setCloudBenchmarks((prev) => [rec, ...prev]);
  };

  const handleCreateCloudScenario = async (input: {
    name: string;
    description: string;
    basePresetId: string;
    seed: number;
    windDirectionDeg: number;
    flightCount: number;
    delayRatePct: number;
    closedRunwayId: string;
  }) => {
    if (!user || !user.emailVerified) return;
    const rec = await saveScenarioToCloud(user, input);
    setCloudScenarios((prev) => [rec, ...prev]);
    showNotice(`Saved "${rec.name}" to Cloud Firestore.`);
  };

  const handleLoadCloudScenario = (rec: CloudScenarioRecord) => {
    const cfg = scenarioConfigFromCloud(rec, buildScenarioConfig);
    setReplanOrigin(null);
    setScenario(cfg);
    setIsPlaying(false);
    setSimTimeSec(cfg.flights[0]?.scheduledArrivalSec ? cfg.flights[0].scheduledArrivalSec + 320 : 600);
    setSelectedFlightId(cfg.flights[0]?.id ?? null);
    setActiveTab('airfield');
    showNotice(`Loaded cloud scenario "${rec.name}".`);
  };

  const handleDeleteCloudItem = async (
    col: 'scenarios' | 'simulationRuns' | 'benchmarkSuites',
    id: string,
  ) => {
    await deleteCloudDocument(col, id);
    if (col === 'scenarios') setCloudScenarios((p) => p.filter((x) => x.id !== id));
    if (col === 'simulationRuns') setCloudRuns((p) => p.filter((x) => x.id !== id));
    if (col === 'benchmarkSuites') setCloudBenchmarks((p) => p.filter((x) => x.id !== id));
  };

  const selectedFlight = useMemo(
    () => sim.flights.find((f) => f.flightId === selectedFlightId) ?? null,
    [sim.flights, selectedFlightId],
  );

  // Upcoming departures queue around current sim time
  const upcomingDepartures = useMemo(() => {
    return [...sim.flights]
      .filter((f) => f.ttotSec >= simTimeSec - 120)
      .sort((a, b) => a.ttotSec - b.ttotSec)
      .slice(0, 8);
  }, [sim.flights, simTimeSec]);

  const delayDeltaVsB0 = Number(
    (sim.kpis.totalDelayMin - baselineB0.kpis.totalDelayMin).toFixed(1),
  );
  const taxiDeltaVsB0 = Number(
    (sim.kpis.avgTaxiOutMin - baselineB0.kpis.avgTaxiOutMin).toFixed(2),
  );

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col">
      {/* Top Bar Contract: 3 exact zones separated by gap-8 */}
      <header className="border-b border-slate-800 bg-slate-950/95 sticky top-0 z-30">
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-4 sm:gap-8">
          <button
            type="button"
            onClick={() => setActiveTab('airfield')}
            className="text-lg font-bold tracking-tight text-slate-100 whitespace-nowrap shrink-0 font-display"
          >
            AeroTurn
          </button>

          <nav aria-label="Primary" className="hidden md:flex items-center gap-6">
            {(
              [
                ['airfield', 'Live Airfield'],
                ['benchmarks', 'Benchmarks & ML'],
                ['validator', 'Plan Validator'],
                ['cloud', 'Cloud Archive'],
              ] as const
            ).map(([tabId, label]) => (
              <button
                key={tabId}
                type="button"
                onClick={() => setActiveTab(tabId)}
                className={`text-sm font-medium transition-colors whitespace-nowrap shrink-0 py-1 border-b-2 ${
                  activeTab === tabId
                    ? 'text-sky-400 border-sky-400'
                    : 'text-slate-400 border-transparent hover:text-slate-100'
                }`}
              >
                {label}
              </button>
            ))}
          </nav>

          <div className="shrink-0">
            {user ? (
              <button
                type="button"
                onClick={() => setActiveTab('cloud')}
                className="px-4 py-2 text-xs font-medium rounded-md border border-slate-700 bg-slate-900 hover:bg-slate-800 text-slate-100 transition-colors whitespace-nowrap shrink-0"
              >
                {user.displayName?.split(' ')[0] || 'Account'}
              </button>
            ) : (
              <button
                type="button"
                onClick={handleSignIn}
                className="px-4 py-2 text-xs font-semibold rounded-md bg-sky-600 hover:bg-sky-500 text-white transition-colors whitespace-nowrap shrink-0"
              >
                Sign in with Google
              </button>
            )}
          </div>
        </div>

        {/* Mobile navigation row (< md) */}
        <nav
          aria-label="Mobile sections"
          className="md:hidden border-t border-slate-800/80 px-4 py-1.5 flex items-center justify-between gap-2 overflow-x-auto"
        >
          {(
            [
              ['airfield', 'Airfield'],
              ['benchmarks', 'Benchmarks'],
              ['validator', 'Validator'],
              ['cloud', 'Cloud'],
            ] as const
          ).map(([tabId, label]) => (
            <button
              key={tabId}
              type="button"
              onClick={() => setActiveTab(tabId)}
              className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                activeTab === tabId
                  ? 'bg-sky-600/20 text-sky-300'
                  : 'text-slate-400 hover:text-slate-100'
              }`}
            >
              {label}
            </button>
          ))}
        </nav>
      </header>

      <main
        data-state={isPlaying ? 'playing' : 'paused'}
        data-mode={plannerMode}
        data-sim-time={Math.round(simTimeSec)}
        className="flex-1 max-w-[1440px] w-full mx-auto px-4 sm:px-6 py-5 space-y-5"
      >
        {toastMessage && (
          <div
            role="status"
            className="border border-sky-700/60 bg-sky-950/50 text-sky-200 px-4 py-2.5 rounded-md text-xs flex items-center justify-between"
          >
            <span>{toastMessage}</span>
            <button
              type="button"
              onClick={() => setToastMessage(null)}
              className="text-sky-300 hover:text-white ml-4"
            >
              Dismiss
            </button>
          </div>
        )}

        {activeTab === 'airfield' && (
          <>
            {/* Workspace Control Toolbar */}
            <section
              aria-label="Simulation Controls"
              className="border border-slate-800 bg-slate-900/70 rounded-md px-4 py-3 flex flex-wrap items-center justify-between gap-4"
            >
              <div className="flex flex-wrap items-center gap-3 w-full sm:w-auto">
                <label className="flex items-center gap-2 text-xs text-slate-300 w-full sm:w-auto">
                  <span className="text-slate-400">Scenario</span>
                  <select
                    aria-label="Scenario preset"
                    value={scenario.id}
                    onChange={(e) => handleSelectPreset(e.target.value)}
                    className="flex-1 sm:flex-initial bg-slate-950 border border-slate-700 rounded-md px-2.5 py-1.5 text-xs text-slate-100"
                  >
                    {SCENARIO_PRESETS.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </label>

                <div
                  role="group"
                  aria-label="Planner mode"
                  className="grid grid-cols-2 sm:flex items-center gap-1 p-1 bg-slate-950 border border-slate-800 rounded-md w-full sm:w-auto"
                >
                  {MODE_OPTIONS.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => handleChangeMode(m.id)}
                      className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                        plannerMode === m.id
                          ? 'bg-sky-600 text-white'
                          : 'text-slate-400 hover:text-slate-100'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Playback & Clock */}
              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => setIsPlaying((p) => !p)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-md bg-emerald-600 hover:bg-emerald-500 text-white transition-colors whitespace-nowrap shrink-0"
                >
                  {isPlaying ? (
                    <>
                      <Pause className="w-3.5 h-3.5" /> Pause
                    </>
                  ) : (
                    <>
                      <Play className="w-3.5 h-3.5" /> Play
                    </>
                  )}
                </button>

                <button
                  type="button"
                  aria-label="Step forward 30 seconds"
                  onClick={() =>
                    setSimTimeSec((t) => Math.min(sim.endSec, t + 30))
                  }
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-md border border-slate-700 bg-slate-950 hover:bg-slate-800 text-slate-200 transition-colors whitespace-nowrap shrink-0"
                >
                  <SkipForward className="w-3.5 h-3.5" /> +30s
                </button>

                <button
                  type="button"
                  aria-label="Reset simulation clock"
                  onClick={() => {
                    setIsPlaying(false);
                    setSimTimeSec(sim.startSec + 420);
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-md border border-slate-700 bg-slate-950 hover:bg-slate-800 text-slate-200 transition-colors whitespace-nowrap shrink-0"
                >
                  <RotateCcw className="w-3.5 h-3.5" /> Reset
                </button>

                <select
                  aria-label="Playback speed"
                  value={speed}
                  onChange={(e) => setSpeed(Number(e.target.value))}
                  className="bg-slate-950 border border-slate-700 rounded-md px-2 py-1.5 text-xs font-mono text-slate-100"
                >
                  <option value={1}>1x</option>
                  <option value={5}>5x</option>
                  <option value={20}>20x</option>
                  <option value={60}>60x</option>
                </select>

                <span
                  data-testid="sim-clock"
                  className="px-2.5 py-1 bg-slate-950 border border-slate-800 rounded text-xs font-mono tabular-nums text-sky-300"
                >
                  {formatSimClock(simTimeSec)} UTC
                </span>
              </div>

              {/* Disruptions & Cloud Save */}
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleInjectDelayWave}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-amber-700/60 bg-amber-950/30 hover:bg-amber-900/40 text-amber-200 transition-colors whitespace-nowrap shrink-0"
                >
                  <AlertTriangle className="w-3.5 h-3.5" />
                  <span>Inject +20m Delay</span>
                </button>

                <button
                  type="button"
                  onClick={handleToggleRunwayClosure}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
                    scenario.closedRunwayId === '27R'
                      ? 'border-rose-600 bg-rose-950/50 text-rose-200 hover:bg-rose-900/60'
                      : 'border-slate-700 bg-slate-950 text-slate-200 hover:bg-slate-800'
                  }`}
                >
                  {scenario.closedRunwayId === '27R'
                    ? 'Reopen RWY 27R'
                    : 'Close RWY 27R'}
                </button>

                <button
                  type="button"
                  onClick={handleSaveRun}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-700 bg-slate-950 hover:bg-slate-800 text-slate-200 transition-colors whitespace-nowrap shrink-0"
                >
                  <CloudUpload className="w-3.5 h-3.5" />
                  <span>Save Run</span>
                </button>
              </div>
            </section>

            {/* KPI Scorecard Strip */}
            <section
              aria-label="Key Performance Indicators"
              className="grid grid-cols-2 md:grid-cols-5 gap-3"
            >
              <div className="border border-slate-800 bg-slate-900/70 rounded-md px-4 py-3">
                <div className="text-xs text-slate-400">Total Departure Delay</div>
                <div className="text-lg font-semibold font-mono tabular-nums text-slate-100 mt-0.5">
                  {sim.kpis.totalDelayMin} min
                </div>
                <div
                  className={`text-xs font-mono tabular-nums mt-0.5 ${
                    delayDeltaVsB0 < 0
                      ? 'text-emerald-400'
                      : delayDeltaVsB0 > 0
                      ? 'text-amber-400'
                      : 'text-slate-400'
                  }`}
                >
                  {plannerMode === 'B0_NAIVE'
                    ? `Avg ${sim.kpis.avgDelayMin}m / flight`
                    : `${delayDeltaVsB0 > 0 ? '+' : ''}${delayDeltaVsB0}m vs B0`}
                </div>
              </div>

              <div className="border border-slate-800 bg-slate-900/70 rounded-md px-4 py-3">
                <div className="text-xs text-slate-400">Avg Taxi-Out Time</div>
                <div className="text-lg font-semibold font-mono tabular-nums text-slate-100 mt-0.5">
                  {sim.kpis.avgTaxiOutMin} min
                </div>
                <div className="text-xs font-mono tabular-nums text-slate-400 mt-0.5">
                  {plannerMode === 'B0_NAIVE'
                    ? `Efficiency ${sim.kpis.taxiEfficiencyPct}%`
                    : `${taxiDeltaVsB0 > 0 ? '+' : ''}${taxiDeltaVsB0}m vs B0`}
                </div>
              </div>

              <div className="border border-slate-800 bg-slate-900/70 rounded-md px-4 py-3">
                <div className="text-xs text-slate-400">Runway Throughput</div>
                <div className="text-lg font-semibold font-mono tabular-nums text-slate-100 mt-0.5">
                  {sim.kpis.throughputPerHr} ops/hr
                </div>
                <div className="text-xs font-mono tabular-nums text-slate-400 mt-0.5">
                  Peak queue {sim.kpis.maxRunwayQueue} acft · {sim.activeFlow === 'WEST_FLOW' ? 'West 27L/R' : 'East 09R/L'}
                </div>
              </div>

              <div className="border border-slate-800 bg-slate-900/70 rounded-md px-4 py-3">
                <div className="text-xs text-slate-400">Gate & Remote Usage</div>
                <div className="text-lg font-semibold font-mono tabular-nums text-slate-100 mt-0.5">
                  {sim.kpis.gateUtilizationPct}%
                </div>
                <div className="text-xs font-mono tabular-nums text-slate-400 mt-0.5">
                  {sim.kpis.remoteStandCount} remote · {sim.kpis.towCount} tows
                </div>
              </div>

              <div className="col-span-2 md:col-span-1 border border-slate-800 bg-slate-900/70 rounded-md px-4 py-3">
                <div className="text-xs text-slate-400">Plan Stability & Referee</div>
                <div
                  className={`text-lg font-semibold font-mono tabular-nums mt-0.5 ${
                    sim.kpis.validatorViolations === 0
                      ? 'text-emerald-400'
                      : 'text-rose-400'
                  }`}
                >
                  {sim.kpis.validatorViolations} Violations
                </div>
                <div className="text-xs font-mono tabular-nums text-slate-400 mt-0.5">
                  Churn {sim.kpis.planChurnCount} · {sim.kpis.computeTimeMs} ms
                </div>
              </div>
            </section>

            {/* Primary Airfield Viewport + Right Operational Sidebar */}
            <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
              <div className="xl:col-span-8 space-y-3">
                <div className="border border-slate-800 bg-slate-900/70 rounded-md p-3 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-3 text-xs text-slate-300">
                      <span className="font-semibold text-slate-100">
                        {DEMO_AIRPORT.name}
                      </span>
                      <span aria-hidden="true" className="text-slate-600">·</span>
                      <span className="text-emerald-400">Nominal</span>
                      <span aria-hidden="true" className="text-slate-600">·</span>
                      <span className="text-amber-400">Delayed / Pushback</span>
                      <span aria-hidden="true" className="text-slate-600">·</span>
                      <span className="text-rose-400">Holding / Alert</span>
                    </div>

                    <div className="flex items-center gap-3 text-xs">
                      <label className="inline-flex items-center gap-1.5 text-slate-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={showRouteOverlay}
                          onChange={(e) => setShowRouteOverlay(e.target.checked)}
                          className="accent-sky-500"
                        />
                        <span>SIPP Route</span>
                      </label>
                      <label className="inline-flex items-center gap-1.5 text-slate-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={showTrails}
                          onChange={(e) => setShowTrails(e.target.checked)}
                          className="accent-sky-500"
                        />
                        <span>Trails</span>
                      </label>
                      <label className="inline-flex items-center gap-1.5 text-slate-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={showVehicles}
                          onChange={(e) => setShowVehicles(e.target.checked)}
                          className="accent-sky-500"
                        />
                        <span>GSE Vehicles</span>
                      </label>
                    </div>
                  </div>

                  <AirfieldCanvas
                    sim={sim}
                    simTimeSec={simTimeSec}
                    selectedFlightId={selectedFlightId}
                    onSelectFlight={setSelectedFlightId}
                    showRouteOverlay={showRouteOverlay}
                    showTrails={showTrails}
                    showVehicles={showVehicles}
                  />

                  {/* Timeline Scrubber */}
                  <div className="flex items-center gap-3 pt-1">
                    <span className="text-[11px] font-mono tabular-nums text-slate-400">
                      {formatSimShort(sim.startSec)}
                    </span>
                    <input
                      aria-label="Simulation timeline scrubber"
                      type="range"
                      min={sim.startSec}
                      max={sim.endSec}
                      step={5}
                      value={Math.round(simTimeSec)}
                      onChange={(e) => {
                        setIsPlaying(false);
                        setSimTimeSec(Number(e.target.value));
                      }}
                      className="flex-1 accent-sky-500"
                    />
                    <span className="text-[11px] font-mono tabular-nums text-slate-400">
                      {formatSimShort(sim.endSec)}
                    </span>
                  </div>
                </div>
              </div>

              {/* Right Operational Inspector & Queues */}
              <div className="xl:col-span-4 space-y-4">
                {/* Selected Flight A-CDM Card */}
                <div className="border border-slate-800 bg-slate-900/70 rounded-md p-4 space-y-3">
                  <div className="flex items-center justify-between border-b border-slate-800 pb-2">
                    <h3 className="text-sm font-semibold text-slate-100">
                      A-CDM Flight Inspector
                    </h3>
                    <SlidersHorizontal className="w-3.5 h-3.5 text-slate-400" />
                  </div>

                  {selectedFlight ? (
                    <div className="space-y-2.5 text-xs">
                      <div className="flex items-baseline justify-between">
                        <span className="text-base font-semibold font-mono text-sky-300">
                          {selectedFlight.callsign}
                        </span>
                        <span className="text-slate-400 font-mono">
                          {selectedFlight.aircraftType} · Wake {selectedFlight.wakeCategory} · Stand {selectedFlight.standId}
                        </span>
                      </div>

                      <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 font-mono tabular-nums pt-1 border-t border-slate-800/70">
                        <div className="flex justify-between">
                          <span className="text-slate-400">AIBT</span>
                          <span className="text-slate-100">{formatSimShort(selectedFlight.aibtSec)}</span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-slate-400">TOBT</span>
                          <span className="text-slate-100">{formatSimShort(selectedFlight.tobtSec)}</span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-slate-400">TSAT</span>
                          <span className="text-emerald-400">{formatSimShort(selectedFlight.tsatSec)}</span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-slate-400">TTOT</span>
                          <span className="text-sky-300">{formatSimShort(selectedFlight.ttotSec)}</span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-slate-400">Taxi-Out</span>
                          <span className="text-slate-100">
                            {Math.round(selectedFlight.actualTaxiOutSec)}s
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-slate-400">SIPP Hold</span>
                          <span className="text-amber-300">
                            {Math.round(selectedFlight.holdWaitSec)}s
                          </span>
                        </div>
                      </div>

                      <div className="text-[11px] text-slate-400 pt-1 border-t border-slate-800/70">
                        Route: {selectedFlight.outboundPathNodeIds.join(' → ')}
                        {selectedFlight.frozen ? ' · Locked in Frozen Horizon' : ''}
                      </div>
                    </div>
                  ) : (
                    <p className="text-xs text-slate-400">
                      Click any aircraft on the map or block in the Gate Gantt to inspect A-CDM milestones and reserved SIPP routing.
                    </p>
                  )}
                </div>

                {/* Runway Departure Sequence Strip */}
                <div className="border border-slate-800 bg-slate-900/70 rounded-md overflow-hidden">
                  <div className="px-4 py-2.5 border-b border-slate-800 flex items-center justify-between">
                    <h3 className="text-sm font-semibold text-slate-100">
                      Runway Departure Queue
                    </h3>
                    <span className="text-[11px] text-slate-400 font-mono">
                      Wake S(i,j)
                    </span>
                  </div>
                  <div className="divide-y divide-slate-800/70 max-h-52 overflow-y-auto">
                    {upcomingDepartures.map((f) => (
                      <button
                        key={f.flightId}
                        type="button"
                        onClick={() => setSelectedFlightId(f.flightId)}
                        className={`w-full px-4 py-2 flex items-center justify-between text-xs text-left hover:bg-slate-800/40 transition-colors ${
                          f.flightId === selectedFlightId ? 'bg-slate-800/60' : ''
                        }`}
                      >
                        <div className="flex items-center gap-2.5 font-mono">
                          <span className="font-semibold text-slate-100">{f.callsign}</span>
                          <span className="text-slate-400">{f.aircraftType}</span>
                          <span
                            className={`text-[11px] font-semibold ${
                              f.wakeCategory === 'J'
                                ? 'text-purple-400'
                                : f.wakeCategory === 'H'
                                ? 'text-amber-400'
                                : 'text-sky-400'
                            }`}
                          >
                            {f.wakeCategory}
                          </span>
                        </div>
                        <div className="font-mono tabular-nums text-slate-300">
                          RWY {f.departureRunwayId} · {formatSimShort(f.ttotSec)}
                        </div>
                      </button>
                    ))}
                  </div>
                </div>

                {/* Operations Event Feed */}
                <div className="border border-slate-800 bg-slate-900/70 rounded-md overflow-hidden">
                  <div className="px-4 py-2.5 border-b border-slate-800 flex items-center justify-between">
                    <h3 className="text-sm font-semibold text-slate-100">
                      Operations & Replan Feed
                    </h3>
                    <span className="text-[11px] font-mono text-slate-400">
                      {sim.events.length} events
                    </span>
                  </div>
                  <div className="divide-y divide-slate-800/70 max-h-48 overflow-y-auto">
                    {sim.events.slice(0, 12).map((evt) => (
                      <div key={evt.id} className="px-4 py-2 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span
                            className={`font-medium ${
                              evt.severity === 'ALERT'
                                ? 'text-rose-400'
                                : evt.severity === 'WARN'
                                ? 'text-amber-400'
                                : 'text-sky-300'
                            }`}
                          >
                            {evt.title}
                          </span>
                          <span className="font-mono tabular-nums text-[11px] text-slate-500">
                            {formatSimShort(evt.timeSec)}
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-400 mt-0.5">{evt.detail}</p>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            {/* Gate Occupancy Gantt */}
            <GateGantt
              sim={sim}
              simTimeSec={simTimeSec}
              selectedFlightId={selectedFlightId}
              onSelectFlight={setSelectedFlightId}
            />
          </>
        )}

        {activeTab === 'benchmarks' && (
          <BenchmarksView
            isAuthenticated={Boolean(user && user.emailVerified)}
            onSaveBenchmark={handleSaveBenchmark}
            onRequireAuth={() => {
              setActiveTab('cloud');
              showNotice('Sign in with Google to archive benchmarks in Cloud Firestore.');
            }}
          />
        )}

        {activeTab === 'validator' && <ValidatorView sim={sim} />}

        {activeTab === 'cloud' && (
          <CloudWorkspaceView
            user={user}
            authReady={authReady}
            loadingCloud={loadingCloud}
            scenarios={cloudScenarios}
            runs={cloudRuns}
            benchmarks={cloudBenchmarks}
            onSignIn={handleSignIn}
            onSignOut={handleSignOut}
            onCreateScenario={handleCreateCloudScenario}
            onLoadScenario={handleLoadCloudScenario}
            onDeleteItem={handleDeleteCloudItem}
          />
        )}
      </main>
    </div>
  );
}
