import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth';
import {
  AlertTriangle,
  Bookmark,
  CloudUpload,
  HelpCircle,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  SkipForward,
  SlidersHorizontal,
  Upload,
  X,
} from 'lucide-react';
import {
  buildScenarioOnBackend,
  enrichAirportGeoOnBackend,
  fetchAirportsCatalog,
  fetchScenarioPresets,
  runSimulationOnBackend,
} from './api/backendClient';
import { AirfieldCanvas } from './components/AirfieldCanvas';
import { AirportBuilderView } from './components/AirportBuilderView';
import { BenchmarksView } from './components/BenchmarksView';
import { CloudWorkspaceView } from './components/CloudWorkspaceView';
import { DownloadReportButtons } from './components/DownloadReportButtons';
import { GateGantt } from './components/GateGantt';
import { ImportIrlDayModal } from './components/ImportIrlDayModal';
import { IrlCompareView } from './components/IrlCompareView';
import { SavedScenariosDrawer } from './components/SavedScenariosDrawer';
import { TutorialOverlay, type TutorialStep } from './components/TutorialOverlay';
import { ValidatorView } from './components/ValidatorView';
import { formatSimClock, formatSimShort } from './components/formatTime';
import type {
  AirportDefinition,
  BenchmarkSuiteResult,
  ComparisonReport,
  IrlComparisonResult,
  IrlDecisionDiff,
  PlannerMode,
  SavedScenarioLibraryItem,
  ScenarioConfig,
  ScenarioPresetMeta,
  SimulationResult,
  SkylinkFetchMeta,
  WakeCategory,
} from './core/types';
import { auth, googleProvider } from './firebase';
import {
  deleteCloudDocument,
  ensureUserProfile,
  loadUserCloudWorkspace,
  saveBenchmarkSuiteToCloud,
  saveScenarioToCloud,
  saveSimulationRunToCloud,
  type CloudBenchmarkRecord,
  type CloudRunRecord,
  type CloudScenarioRecord,
} from './services/cloudStore';

type NavTab = 'airfield' | 'builder' | 'irl' | 'benchmarks' | 'validator' | 'cloud';

const CUSTOM_AIRPORTS_KEY = 'aeroturn_custom_airports_v1';
const TUTORIAL_DONE_KEY = 'aeroturn_tutorial_done_v1';

const TUTORIAL_STEPS: TutorialStep[] = [
  {
    id: 'airport-controls',
    targetSelector: '[data-tour="airport-controls"]',
    title: 'Airfield & Traffic Presets',
    body: 'Switch between real-world hub graphs (EDDM, KJFK, EDDF, LFPG) or custom layouts you build, and pick traffic banks from Normal Hub Operations to Storm Bank.',
    actionHint: 'Tip: Pick "Storm Bank Cascading Delays" to see convective radar cells and gusts intensify.',
    placement: 'bottom',
  },
  {
    id: 'planner-modes',
    targetSelector: '[data-tour="planner-modes"]',
    title: 'Compare Optimization Strategies',
    body: 'Toggle between B0 Naive FCFS, B1 Smart Heuristic, full CP-SAT + SIPP Optimizer, and ML-assisted Optimizer to measure delay and taxi-out deltas immediately.',
    actionHint: 'KPIs below recalculate deterministically in the Python backend.',
    placement: 'bottom',
  },
  {
    id: 'disruptions',
    targetSelector: '[data-tour="disruptions"]',
    title: 'Live Disruption Injection',
    body: 'Inject a +20m arrival delay wave or close the primary departure runway mid-bank to trigger rolling-horizon replanning while preserving frozen active flights.',
    actionHint: 'Watch the Plan Stability card track churn and zero hard violations.',
    placement: 'bottom',
  },
  {
    id: 'airfield-radar',
    targetSelector: '[data-tour="airfield-radar"]',
    title: 'Airfield Canvas, Weather Radar & Wind',
    body: 'Zoom and pan across the scaled CAD airfield. Enable Weather Radar for drifting dBZ precipitation cells and Wind Vectors for dynamic downwind flow arrows.',
    actionHint: 'Scroll to zoom, drag to pan, and click any aircraft to trace its SIPP route.',
    placement: 'right',
  },
  {
    id: 'flight-inspector',
    targetSelector: '[data-tour="flight-inspector"]',
    title: 'A-CDM Milestones & Departure Queue',
    body: 'Inspect each flight’s AIBT, TOBT, TSAT, TTOT, SIPP hold time, and exact taxiway route. Select rows from the queue to track wake-vortex spacing S(i,j).',
    actionHint: 'Click any flight row or aircraft tag to highlight it across the canvas and Gantt.',
    placement: 'left',
  },
  {
    id: 'gate-gantt',
    targetSelector: '[data-tour="gate-gantt"]',
    title: 'Gate & Remote Stand Timeline',
    body: 'Verify contact gate assignments, turnaround buffers, widebody wingspan neighbor caps, and overnight remote-stand towing schedules across the entire bank.',
    actionHint: 'Blocks sync bidirectionally with the active flight inspector.',
    placement: 'top',
  },
  {
    id: 'workspace-tabs',
    targetSelector: '[data-tour="workspace-tabs"], [data-tour="workspace-tabs-mobile"]',
    title: 'Full Engineering Suite',
    body: 'Design custom airfields in Airport Builder, compare against real logs in IRL Replay, run 30-seed suites in Benchmarks & ML, and audit hard rules in Plan Validator.',
    actionHint: 'Click Tour in the top bar anytime to replay this guide.',
    placement: 'bottom',
  },
];

const MODE_OPTIONS: { id: PlannerMode; label: string }[] = [
  { id: 'B0_NAIVE', label: 'B0 Naive' },
  { id: 'B1_HEURISTIC', label: 'B1 Heuristic' },
  { id: 'OPTIMIZER', label: 'Optimizer' },
  { id: 'OPTIMIZER_ML', label: 'Optimizer + ML' },
];

const FALLBACK_WAKE_SEP: Record<WakeCategory, Record<WakeCategory, number>> = {
  J: { J: 120, H: 120, M: 180 },
  H: { J: 96, H: 96, M: 120 },
  M: { J: 72, H: 72, M: 72 },
};

function loadCustomAirports(): AirportDefinition[] {
  if (typeof window === 'undefined' || !window.localStorage) return [];
  try {
    const raw = window.localStorage.getItem(CUSTOM_AIRPORTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as AirportDefinition[]) : [];
  } catch {
    return [];
  }
}

function saveCustomAirport(airport: AirportDefinition): AirportDefinition[] {
  const existing = loadCustomAirports().filter((a) => a.id !== airport.id);
  const updated = [airport, ...existing];
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.setItem(CUSTOM_AIRPORTS_KEY, JSON.stringify(updated));
  }
  return updated;
}

export default function App() {
  const [activeTab, setActiveTab] = useState<NavTab>('airfield');
  const [airportPresets, setAirportPresets] = useState<AirportDefinition[]>([]);
  const [scenarioPresets, setScenarioPresets] = useState<ScenarioPresetMeta[]>([]);
  const [wakeSeparationSec, setWakeSeparationSec] =
    useState<Record<WakeCategory, Record<WakeCategory, number>>>(FALLBACK_WAKE_SEP);

  const [customAirports, setCustomAirports] = useState<AirportDefinition[]>(() => loadCustomAirports());
  const allAirports = useMemo(
    () => [
      ...airportPresets,
      ...customAirports.filter((c) => !airportPresets.some((p) => p.id === c.id)),
    ],
    [airportPresets, customAirports],
  );

  const [selectedAirportId, setSelectedAirportId] = useState<string>('eddm');
  const activeAirport = useMemo(
    () => allAirports.find((a) => a.id === selectedAirportId) ?? allAirports[0] ?? null,
    [allAirports, selectedAirportId],
  );

  const [scenario, setScenario] = useState<ScenarioConfig | null>(null);
  const [plannerMode, setPlannerMode] = useState<PlannerMode>('OPTIMIZER');
  const [savedDrawerOpen, setSavedDrawerOpen] = useState(false);
  const [importIrlModalOpen, setImportIrlModalOpen] = useState(false);
  const [tutorialOpen, setTutorialOpen] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return new URLSearchParams(window.location.search).get('tour') === '1';
  });
  const [tutorialStepIndex, setTutorialStepIndex] = useState<number>(0);

  // Backend-computed simulation artifacts
  const [simState, setSimState] = useState<SimulationResult | null>(null);
  const [baselineB0State, setBaselineB0State] = useState<SimulationResult | null>(null);
  const [bootError, setBootError] = useState<string | null>(null);
  const [isComputing, setIsComputing] = useState<boolean>(true);
  const simReqIdRef = useRef(0);

  const [irlCompareState, setIrlCompareState] = useState<{
    comparison: IrlComparisonResult;
    diff: IrlDecisionDiff | null;
    sourceLabel?: string;
    report?: ComparisonReport | null;
    meta?: SkylinkFetchMeta | null;
  } | null>(null);

  const sim = irlCompareState ? irlCompareState.comparison.optSim : simState;
  const baselineB0 = irlCompareState ? irlCompareState.comparison.irlSim : baselineB0State;

  const [simTimeSec, setSimTimeSec] = useState<number>(720);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [speed, setSpeed] = useState<number>(20);
  const [selectedFlightId, setSelectedFlightId] = useState<string | null>(null);
  const [showRouteOverlay, setShowRouteOverlay] = useState(true);
  const [showTrails, setShowTrails] = useState(true);
  const [showVehicles, setShowVehicles] = useState(true);
  const [showWeatherRadar, setShowWeatherRadar] = useState(true);
  const [showWindVectors, setShowWindVectors] = useState(true);
  const [radarOpacity, setRadarOpacity] = useState<number>(0.6);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  // Firebase Auth & Cloud state
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [loadingCloud, setLoadingCloud] = useState(false);
  const [cloudScenarios, setCloudScenarios] = useState<CloudScenarioRecord[]>([]);
  const [cloudRuns, setCloudRuns] = useState<CloudRunRecord[]>([]);
  const [cloudBenchmarks, setCloudBenchmarks] = useState<CloudBenchmarkRecord[]>([]);

  const showNotice = useCallback((msg: string) => {
    setToastMessage(msg);
    window.setTimeout(() => {
      setToastMessage((cur) => (cur === msg ? null : cur));
    }, 4500);
  }, []);

  const executeSimulation = useCallback(
    async (params: {
      scenario: ScenarioConfig;
      mode: PlannerMode;
      airport: AirportDefinition;
      previousResult?: SimulationResult;
      replanAtSec?: number;
      refreshBaseline?: boolean;
      resetClock?: boolean;
    }) => {
      const rid = ++simReqIdRef.current;
      setIsComputing(true);
      try {
        const primaryPromise = runSimulationOnBackend({
          scenario: params.scenario,
          mode: params.mode,
          airport: params.airport,
          previousResult: params.previousResult,
          replanAtSec: params.replanAtSec,
        });

        const needB0 = params.refreshBaseline !== false && params.mode !== 'B0_NAIVE';
        const b0Promise = needB0
          ? runSimulationOnBackend({
              scenario: params.scenario,
              mode: 'B0_NAIVE',
              airport: params.airport,
            })
          : null;

        const [primaryRes, b0Res] = await Promise.all([primaryPromise, b0Promise]);
        if (rid !== simReqIdRef.current) return;

        setSimState(primaryRes);
        if (params.mode === 'B0_NAIVE') {
          setBaselineB0State(primaryRes);
        } else if (b0Res) {
          setBaselineB0State(b0Res);
        }

        if (params.resetClock) {
          setSimTimeSec(primaryRes.startSec + 420);
          setSelectedFlightId(primaryRes.flights[0]?.flightId ?? null);
        }
      } catch (err) {
        if (rid === simReqIdRef.current) {
          showNotice(err instanceof Error ? err.message : 'Python simulation failed.');
        }
      } finally {
        if (rid === simReqIdRef.current) {
          setIsComputing(false);
        }
      }
    },
    [showNotice],
  );

  // Initial hydration from Python backend
  useEffect(() => {
    let cancelled = false;
    async function boot() {
      try {
        const [catalog, presets] = await Promise.all([
          fetchAirportsCatalog(),
          fetchScenarioPresets(),
        ]);
        if (cancelled) return;

        setAirportPresets(catalog.airports);
        setWakeSeparationSec(catalog.wakeSeparationSec);
        setScenarioPresets(presets);

        const defaultAirport = catalog.airports[0];
        if (!defaultAirport) {
          throw new Error('Python backend returned an empty airport catalog.');
        }
        setSelectedAirportId(defaultAirport.id);

        const initialCfg = await buildScenarioOnBackend('peak_bank', defaultAirport);
        if (cancelled) return;
        setScenario(initialCfg);

        await executeSimulation({
          scenario: initialCfg,
          mode: 'OPTIMIZER',
          airport: defaultAirport,
          refreshBaseline: true,
          resetClock: true,
        });
      } catch (err) {
        if (!cancelled) {
          setBootError(err instanceof Error ? err.message : 'Failed to connect to Python backend.');
          setIsComputing(false);
        }
      }
    }
    void boot();
    return () => {
      cancelled = true;
    };
  }, [executeSimulation]);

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

  // 60fps playback loop (interpolates backend samples cleanly)
  const lastFrameRef = useRef<number | null>(null);
  const simEndSec = sim?.endSec ?? 7200;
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
          if (next >= simEndSec) {
            setIsPlaying(false);
            return simEndSec;
          }
          return next;
        });
      }
      lastFrameRef.current = now;
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, speed, simEndSec]);

  const targetClosureRunwayId = useMemo(() => {
    if (!activeAirport) return '26R';
    const depCapable = activeAirport.runways.find((r) => r.usage !== 'ARRIVAL_ONLY');
    return depCapable?.id ?? activeAirport.runways[0]?.id ?? '26R';
  }, [activeAirport]);

  const handleSelectAirport = async (airportId: string) => {
    const nextAirport = allAirports.find((a) => a.id === airportId) ?? allAirports[0];
    if (!nextAirport) return;
    setSelectedAirportId(nextAirport.id);
    setIrlCompareState(null);
    setIsPlaying(false);

    const presetId =
      scenario && scenarioPresets.some((p) => p.id === scenario.id) ? scenario.id : 'peak_bank';
    const nextCfg = await buildScenarioOnBackend(presetId, nextAirport);
    setScenario(nextCfg);
    await executeSimulation({
      scenario: nextCfg,
      mode: plannerMode,
      airport: nextAirport,
      refreshBaseline: true,
      resetClock: true,
    });
    showNotice(`Switched active airfield to ${nextAirport.name}.`);
  };

  const handleSelectPreset = async (presetId: string) => {
    if (!activeAirport) return;
    setIrlCompareState(null);
    setIsPlaying(false);
    const nextCfg = await buildScenarioOnBackend(presetId, activeAirport);
    setScenario(nextCfg);
    await executeSimulation({
      scenario: nextCfg,
      mode: plannerMode,
      airport: activeAirport,
      refreshBaseline: true,
      resetClock: true,
    });
  };

  const handleChangeMode = async (mode: PlannerMode) => {
    if (!activeAirport || !scenario) return;
    setIrlCompareState(null);
    setPlannerMode(mode);
    await executeSimulation({
      scenario,
      mode,
      airport: activeAirport,
      refreshBaseline: false,
      resetClock: false,
    });
  };

  const handleInjectDelayWave = async () => {
    if (!activeAirport || !scenario || !sim) return;
    setIrlCompareState(null);
    const trigger = Math.round(simTimeSec);
    const nextScenario: ScenarioConfig = {
      ...scenario,
      disruptions: [
        ...scenario.disruptions,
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
    };
    setScenario(nextScenario);
    await executeSimulation({
      scenario: nextScenario,
      mode: plannerMode,
      airport: activeAirport,
      previousResult: sim,
      replanAtSec: trigger,
      refreshBaseline: true,
      resetClock: false,
    });
    showNotice('Rolling-horizon replan triggered (+20m delay wave injected).');
  };

  const handleToggleRunwayClosure = async () => {
    if (!activeAirport || !scenario || !sim) return;
    setIrlCompareState(null);
    const trigger = Math.round(simTimeSec);
    const rwyId = targetClosureRunwayId;
    const nextClosed = scenario.closedRunwayId === rwyId ? '' : rwyId;
    const nextScenario: ScenarioConfig = {
      ...scenario,
      closedRunwayId: nextClosed,
      disruptions: nextClosed
        ? [
            ...scenario.disruptions,
            {
              id: `DIS_RWY_OP_${Date.now()}`,
              kind: 'RUNWAY_CLOSURE',
              triggerSec: trigger,
              durationSec: 3600,
              targetRunwayId: rwyId,
              description: `Runway ${rwyId} closed at ${formatSimShort(trigger)}; traffic rerouted.`,
            },
          ]
        : scenario.disruptions.filter((d) => d.targetRunwayId !== rwyId),
    };
    setScenario(nextScenario);
    await executeSimulation({
      scenario: nextScenario,
      mode: plannerMode,
      airport: activeAirport,
      previousResult: sim,
      replanAtSec: trigger,
      refreshBaseline: true,
      resetClock: false,
    });
    showNotice(
      nextClosed
        ? `Runway ${rwyId} closed; sequence replanned.`
        : `Runway ${rwyId} reopened; multi-runway ops restored.`,
    );
  };

  const handleSaveBuiltAirport = async (built: AirportDefinition) => {
    const cleanId = built.id.trim() || `custom_${Date.now()}`;
    let normalized: AirportDefinition = { ...built, id: cleanId };
    try {
      normalized = await enrichAirportGeoOnBackend(normalized);
    } catch {
      // keep provided coordinates if backend unreachable
    }
    const updated = saveCustomAirport(normalized);
    setCustomAirports(updated);
    setSelectedAirportId(normalized.id);
    setIrlCompareState(null);
    setIsPlaying(false);

    const nextCfg = await buildScenarioOnBackend('peak_bank', normalized, { closedRunwayId: '' });
    nextCfg.airportId = normalized.id;
    nextCfg.closedRunwayId = '';
    setScenario(nextCfg);
    await executeSimulation({
      scenario: nextCfg,
      mode: plannerMode,
      airport: normalized,
      refreshBaseline: true,
      resetClock: true,
    });
    setActiveTab('airfield');
    showNotice(`Loaded custom airfield "${normalized.name}" into Live Simulation.`);
  };

  const handleLoadSavedLibraryItem = async (item: SavedScenarioLibraryItem) => {
    const targetAirport =
      item.airportId && item.airportId !== 'any'
        ? allAirports.find((a) => a.id === item.airportId) ?? activeAirport
        : activeAirport;
    if (!targetAirport) return;

    setSelectedAirportId(targetAirport.id);
    setIrlCompareState(null);
    setScenario(item.scenario);
    setPlannerMode('OPTIMIZER');
    setIsPlaying(false);
    setActiveTab('airfield');
    await executeSimulation({
      scenario: item.scenario,
      mode: 'OPTIMIZER',
      airport: targetAirport,
      refreshBaseline: true,
      resetClock: true,
    });
    showNotice(`Loaded "${item.name}" (${item.flightCount} flights on ${item.airportIcao}).`);
  };

  const handleJumpToIrlMap = (
    comparison: IrlComparisonResult,
    diff: IrlDecisionDiff,
    report?: ComparisonReport | null,
    meta?: SkylinkFetchMeta | null,
  ) => {
    setIrlCompareState({
      comparison,
      diff,
      sourceLabel: meta?.source === 'skylink_v3.1'
        ? `SkyLink Live · ${meta.airportCode || activeAirport?.icao || 'APT'} (${meta.date || 'today'})`
        : 'IRL Replay Diff',
      report: report ?? null,
      meta: meta ?? null,
    });
    setPlannerMode('OPTIMIZER');
    setIsPlaying(false);
    setSimTimeSec(Math.max(comparison.optSim.startSec, diff.timeSec));
    setSelectedFlightId(diff.flightId);
    setShowRouteOverlay(true);
    setActiveTab('airfield');
    showNotice(
      `Inspecting ${diff.callsign} (${diff.kind.replace('_', ' ')}): IRL ${diff.irlDecision} vs Optimizer ${diff.optimizerDecision}.`,
    );
  };

  const handleIrlDayLoaded = (
    comparison: IrlComparisonResult,
    sourceLabel: string,
    report?: ComparisonReport | null,
    meta?: SkylinkFetchMeta | null,
  ) => {
    const firstDiff = comparison.diffs[0] ?? null;
    setIrlCompareState({
      comparison,
      diff: firstDiff,
      sourceLabel,
      report: report ?? null,
      meta: meta ?? null,
    });
    setPlannerMode('OPTIMIZER');
    setIsPlaying(false);
    setSimTimeSec(comparison.optSim.startSec + 300);
    setSelectedFlightId(firstDiff?.flightId ?? comparison.optSim.flights[0]?.flightId ?? null);
    setShowRouteOverlay(true);
    setShowVehicles(true);
    setActiveTab('airfield');
    const saved = comparison.deltas.totalDelaySavedMin;
    showNotice(
      `Loaded ${sourceLabel} into Live Airfield (${saved >= 0 ? `-${saved}` : `+${Math.abs(saved)}`} min delay vs real-life baseline).`,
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
    if (!sim) return;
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

  const handleLoadCloudScenario = async (rec: CloudScenarioRecord) => {
    if (!activeAirport) return;
    const cfg = await buildScenarioOnBackend(rec.basePresetId, activeAirport, {
      name: rec.name,
      description: rec.description,
      seed: rec.seed,
      windDirectionDeg: rec.windDirectionDeg,
      flightCount: rec.flightCount,
      delayRatePct: rec.delayRatePct,
      closedRunwayId: rec.closedRunwayId,
    });
    setIrlCompareState(null);
    setScenario(cfg);
    setIsPlaying(false);
    setActiveTab('airfield');
    await executeSimulation({
      scenario: cfg,
      mode: plannerMode,
      airport: activeAirport,
      refreshBaseline: true,
      resetClock: true,
    });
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
    () => sim?.flights.find((f) => f.flightId === selectedFlightId) ?? null,
    [sim, selectedFlightId],
  );

  const irlBaselineFlight = useMemo(() => {
    if (!irlCompareState || !selectedFlightId) return null;
    return irlCompareState.comparison.irlSim.flights.find((f) => f.flightId === selectedFlightId) ?? null;
  }, [irlCompareState, selectedFlightId]);

  const upcomingDepartures = useMemo(() => {
    if (!sim) return [];
    return [...sim.flights]
      .filter((f) => f.ttotSec >= simTimeSec - 120)
      .sort((a, b) => a.ttotSec - b.ttotSec)
      .slice(0, 8);
  }, [sim, simTimeSec]);

  const delayDeltaVsB0 =
    sim && baselineB0 ? Number((sim.kpis.totalDelayMin - baselineB0.kpis.totalDelayMin).toFixed(1)) : 0;
  const taxiDeltaVsB0 =
    sim && baselineB0 ? Number((sim.kpis.avgTaxiOutMin - baselineB0.kpis.avgTaxiOutMin).toFixed(2)) : 0;

  const navItems: { id: NavTab; label: string; shortLabel: string }[] = [
    { id: 'airfield', label: 'Live Airfield', shortLabel: 'Airfield' },
    { id: 'builder', label: 'Airport Builder', shortLabel: 'Builder' },
    { id: 'irl', label: 'IRL Replay & Compare', shortLabel: 'IRL Compare' },
    { id: 'benchmarks', label: 'Benchmarks & ML', shortLabel: 'Benchmarks' },
    { id: 'validator', label: 'Plan Validator', shortLabel: 'Validator' },
    { id: 'cloud', label: 'Cloud Archive', shortLabel: 'Cloud' },
  ];

  if (!activeAirport || !scenario || !sim) {
    return (
      <div className="min-h-screen bg-[#0F1115] text-[#F3F4F6] flex flex-col items-center justify-center px-4">
        <div className="border border-[#262B36] bg-[#161920] rounded p-6 max-w-md w-full space-y-3 text-center">
          <div className="text-base font-bold tracking-tight">AeroTurn</div>
          {bootError ? (
            <p className="text-xs text-[#FCA5A5]">{bootError}</p>
          ) : (
            <div className="flex items-center justify-center gap-2 text-xs font-mono text-[#9CA3AF]">
              <Loader2 className="w-4 h-4 animate-spin text-[#38BDF8]" />
              <span>Initializing Python simulation & WGS84 geospatial artifacts...</span>
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#0F1115] text-[#F3F4F6] flex flex-col">
      {/* Top Bar: Nocturnal Tower Navigation */}
      <header className="border-b border-[#262B36] bg-[#161920] sticky top-0 z-[1100]">
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => setActiveTab('airfield')}
              className="text-base font-bold tracking-tight text-[#F3F4F6] whitespace-nowrap shrink-0"
            >
              AeroTurn
            </button>
            <span className="hidden sm:inline-block px-1.5 py-0.5 text-[10px] font-mono bg-[#0F1115] border border-[#262B36] text-[#9CA3AF] rounded">
              {activeAirport.icao || activeAirport.iata}
            </span>
          </div>

          <nav aria-label="Primary" data-tour="workspace-tabs" className="hidden lg:flex items-center gap-5">
            {navItems.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`text-xs font-medium transition-colors whitespace-nowrap shrink-0 py-1.5 border-b-2 ${
                  activeTab === item.id
                    ? 'text-[#38BDF8] border-[#38BDF8]'
                    : 'text-[#9CA3AF] border-transparent hover:text-[#F3F4F6]'
                }`}
              >
                {item.label}
              </button>
            ))}
          </nav>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              aria-label="Start tutorial tour"
              onClick={() => {
                setActiveTab('airfield');
                setTutorialStepIndex(0);
                setTutorialOpen(true);
              }}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded border border-[#262B36] bg-[#0F1115] hover:bg-[#1E232D] text-[#D1D5DB] transition-colors whitespace-nowrap shrink-0"
            >
              <HelpCircle className="w-3.5 h-3.5 text-[#38BDF8]" />
              <span className="hidden sm:inline">Tour</span>
            </button>

            <button
              type="button"
              onClick={() => setSavedDrawerOpen(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded border border-[#262B36] bg-[#0F1115] hover:bg-[#1E232D] text-[#D1D5DB] transition-colors whitespace-nowrap shrink-0"
            >
              <Bookmark className="w-3.5 h-3.5 text-[#38BDF8]" />
              <span className="hidden sm:inline">Saved Scenarios</span>
              <span className="sm:hidden">Saved</span>
            </button>

            {user ? (
              <button
                type="button"
                onClick={() => setActiveTab('cloud')}
                className="px-3 py-1.5 text-xs font-medium rounded border border-[#262B36] bg-[#0F1115] hover:bg-[#1E232D] text-[#F3F4F6] transition-colors whitespace-nowrap shrink-0"
              >
                {user.displayName?.split(' ')[0] || 'Account'}
              </button>
            ) : (
              <button
                type="button"
                onClick={handleSignIn}
                className="px-3 py-1.5 text-xs font-semibold rounded bg-[#2563EB] hover:bg-[#1D4ED8] text-white transition-colors whitespace-nowrap shrink-0"
              >
                Sign in
              </button>
            )}
          </div>
        </div>

        {/* Mobile / Tablet Navigation Row */}
        <nav
          aria-label="Mobile sections"
          data-tour="workspace-tabs-mobile"
          className="lg:hidden border-t border-[#262B36] px-4 py-1.5 flex items-center gap-2 overflow-x-auto"
        >
          {navItems.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveTab(item.id)}
              className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                activeTab === item.id
                  ? 'bg-[#2563EB] text-white'
                  : 'text-[#9CA3AF] hover:text-[#F3F4F6]'
              }`}
            >
              {item.shortLabel}
            </button>
          ))}
        </nav>
      </header>

      <main
        data-state={isPlaying ? 'playing' : 'paused'}
        data-mode={plannerMode}
        data-sim-time={Math.round(simTimeSec)}
        className="flex-1 max-w-[1440px] w-full mx-auto px-4 sm:px-6 py-4 space-y-4"
      >
        {toastMessage && (
          <div
            role="status"
            className="border border-[#262B36] bg-[#161920] text-[#D1D5DB] px-4 py-2 rounded text-xs flex items-center justify-between"
          >
            <span>{toastMessage}</span>
            <button
              type="button"
              onClick={() => setToastMessage(null)}
              className="text-[#9CA3AF] hover:text-white ml-4"
            >
              Dismiss
            </button>
          </div>
        )}

        {activeTab === 'airfield' && (
          <>
            {/* Simulation Controls Toolbar */}
            <section
              aria-label="Simulation Controls"
              className="border border-[#262B36] bg-[#161920] rounded px-4 py-3 flex flex-wrap items-center justify-between gap-3"
            >
              <div className="flex flex-wrap items-center gap-2.5 w-full xl:w-auto">
                <div data-tour="airport-controls" className="flex flex-wrap items-center gap-2.5">
                  <label className="flex items-center gap-1.5 text-xs text-[#9CA3AF]">
                    <span>Airport</span>
                    <select
                      aria-label="Airport preset"
                      value={activeAirport.id}
                      onChange={(e) => void handleSelectAirport(e.target.value)}
                      className="bg-[#0F1115] border border-[#262B36] rounded px-2.5 py-1.5 text-xs font-mono text-[#F3F4F6] max-w-[265px]"
                    >
                      {allAirports.map((ap) => {
                        const code = ap.icao || ap.iata;
                        const label = ap.name.startsWith(code) ? ap.name : `${code} — ${ap.name}`;
                        return (
                          <option key={ap.id} value={ap.id}>
                            {label}
                          </option>
                        );
                      })}
                    </select>
                  </label>

                  <label className="flex items-center gap-1.5 text-xs text-[#9CA3AF]">
                    <span>Traffic</span>
                    <select
                      aria-label="Scenario preset"
                      value={scenario.id}
                      onChange={(e) => void handleSelectPreset(e.target.value)}
                      className="bg-[#0F1115] border border-[#262B36] rounded px-2.5 py-1.5 text-xs text-[#F3F4F6]"
                    >
                      {scenarioPresets.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                      {!scenarioPresets.some((p) => p.id === scenario.id) && (
                        <option value={scenario.id}>{scenario.name}</option>
                      )}
                    </select>
                  </label>
                </div>

                <div
                  role="group"
                  aria-label="Planner mode"
                  data-tour="planner-modes"
                  className="grid grid-cols-2 sm:flex items-center gap-1 p-0.5 bg-[#0F1115] border border-[#262B36] rounded w-full sm:w-auto"
                >
                  {MODE_OPTIONS.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => void handleChangeMode(m.id)}
                      className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                        plannerMode === m.id
                          ? 'bg-[#2563EB] text-white'
                          : 'text-[#9CA3AF] hover:text-[#F3F4F6]'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Playback & Clock */}
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setIsPlaying((p) => !p)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded bg-[#10B981] hover:bg-[#059669] text-[#0F1115] transition-colors whitespace-nowrap shrink-0"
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
                  onClick={() => setSimTimeSec((t) => Math.min(sim.endSec, t + 30))}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded border border-[#262B36] bg-[#0F1115] hover:bg-[#1E232D] text-[#D1D5DB] whitespace-nowrap shrink-0"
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
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded border border-[#262B36] bg-[#0F1115] hover:bg-[#1E232D] text-[#D1D5DB] whitespace-nowrap shrink-0"
                >
                  <RotateCcw className="w-3.5 h-3.5" /> Reset
                </button>

                <select
                  aria-label="Playback speed"
                  value={speed}
                  onChange={(e) => setSpeed(Number(e.target.value))}
                  className="bg-[#0F1115] border border-[#262B36] rounded px-2 py-1.5 text-xs font-mono text-[#F3F4F6]"
                >
                  <option value={1}>1x</option>
                  <option value={5}>5x</option>
                  <option value={20}>20x</option>
                  <option value={60}>60x</option>
                </select>

                <span
                  data-testid="sim-clock"
                  className="px-2.5 py-1 bg-[#0F1115] border border-[#262B36] rounded text-xs font-mono tabular-nums text-[#38BDF8]"
                >
                  {formatSimClock(simTimeSec)} UTC
                </span>
              </div>

              {/* Disruptions & Save */}
              <div data-tour="disruptions" className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleInjectDelayWave()}
                  disabled={isComputing}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded border border-[#B45309] bg-[#0F1115] hover:bg-[#1E232D] disabled:opacity-60 text-[#F59E0B] whitespace-nowrap shrink-0"
                >
                  <AlertTriangle className="w-3.5 h-3.5" />
                  <span>Inject +20m Delay</span>
                </button>

                <button
                  type="button"
                  onClick={() => void handleToggleRunwayClosure()}
                  disabled={isComputing}
                  className={`px-2.5 py-1.5 text-xs font-medium rounded border transition-colors whitespace-nowrap shrink-0 disabled:opacity-60 ${
                    scenario.closedRunwayId === targetClosureRunwayId
                      ? 'border-[#DC2626] bg-[#2B1418] text-[#FCA5A5]'
                      : 'border-[#262B36] bg-[#0F1115] text-[#D1D5DB] hover:bg-[#1E232D]'
                  }`}
                >
                  {scenario.closedRunwayId === targetClosureRunwayId
                    ? `Reopen RWY ${targetClosureRunwayId}`
                    : `Close RWY ${targetClosureRunwayId}`}
                </button>

                <button
                  type="button"
                  data-testid="import-irl-day-btn"
                  onClick={() => setImportIrlModalOpen(true)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded border border-[#38BDF8]/50 bg-[#0F1115] hover:bg-[#1E232D] text-[#38BDF8] whitespace-nowrap shrink-0"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>Import IRL Day</span>
                </button>

                <button
                  type="button"
                  onClick={() => void handleSaveRun()}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded border border-[#262B36] bg-[#0F1115] hover:bg-[#1E232D] text-[#D1D5DB] whitespace-nowrap shrink-0"
                >
                  <CloudUpload className="w-3.5 h-3.5" />
                  <span>Save Run</span>
                </button>
              </div>
            </section>

            {/* IRL Day Gains vs Real-Life Baseline Banner */}
            {irlCompareState && (
              <div
                data-testid="irl-gains-banner"
                className="border border-[#38BDF8]/40 bg-[#161920] rounded px-4 py-3 space-y-2.5 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <span className="px-2 py-0.5 font-mono text-[10px] font-semibold rounded bg-[#0F1115] border border-[#38BDF8]/40 text-[#38BDF8]">
                      {irlCompareState.meta?.source === 'skylink_v3.1'
                        ? 'SKYLINK LIVE'
                        : 'IRL DAY ACTIVE'}
                    </span>
                    <span className="font-medium text-[#F3F4F6]">
                      {irlCompareState.sourceLabel || 'Imported Real-Life Day'}
                    </span>
                    <span className="text-[#9CA3AF] font-mono">
                      · {irlCompareState.comparison.optSim.flights.length} flights vs real-life baseline
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <DownloadReportButtons report={irlCompareState.report} compact />
                    <button
                      type="button"
                      onClick={() => setActiveTab('irl')}
                      className="px-2.5 py-1 text-xs font-medium rounded border border-[#262B36] bg-[#0F1115] hover:bg-[#1E232D] text-[#D1D5DB] whitespace-nowrap"
                    >
                      Open Full Diff
                    </button>
                    <button
                      type="button"
                      data-testid="exit-irl-day-btn"
                      onClick={() => setIrlCompareState(null)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded border border-[#262B36] bg-[#0F1115] hover:bg-[#1E232D] text-[#9CA3AF] hover:text-white whitespace-nowrap"
                    >
                      <X className="w-3.5 h-3.5" /> Exit IRL Day
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 pt-2 border-t border-[#262B36] font-mono tabular-nums">
                  <div className="bg-[#0F1115] border border-[#262B36] rounded px-2.5 py-1.5">
                    <div className="text-[10px] text-[#9CA3AF] uppercase font-sans">Delay Saved</div>
                    <div
                      className={`text-sm font-semibold ${
                        irlCompareState.comparison.deltas.totalDelaySavedMin >= 0
                          ? 'text-[#10B981]'
                          : 'text-[#F59E0B]'
                      }`}
                    >
                      {irlCompareState.comparison.deltas.totalDelaySavedMin > 0
                        ? `-${irlCompareState.comparison.deltas.totalDelaySavedMin} min`
                        : irlCompareState.comparison.deltas.totalDelaySavedMin < 0
                          ? `+${Math.abs(irlCompareState.comparison.deltas.totalDelaySavedMin)} min`
                          : '0.0 min'}
                    </div>
                  </div>
                  <div className="bg-[#0F1115] border border-[#262B36] rounded px-2.5 py-1.5">
                    <div className="text-[10px] text-[#9CA3AF] uppercase font-sans">Avg Taxi-Out</div>
                    <div
                      className={`text-sm font-semibold ${
                        irlCompareState.comparison.deltas.avgTaxiOutSavedMin >= 0
                          ? 'text-[#38BDF8]'
                          : 'text-[#F59E0B]'
                      }`}
                    >
                      {irlCompareState.comparison.deltas.avgTaxiOutSavedMin > 0
                        ? `-${irlCompareState.comparison.deltas.avgTaxiOutSavedMin} min`
                        : irlCompareState.comparison.deltas.avgTaxiOutSavedMin < 0
                          ? `+${Math.abs(irlCompareState.comparison.deltas.avgTaxiOutSavedMin)} min`
                          : '0.0 min'}
                    </div>
                  </div>
                  <div className="bg-[#0F1115] border border-[#262B36] rounded px-2.5 py-1.5">
                    <div className="text-[10px] text-[#9CA3AF] uppercase font-sans">Throughput Gain</div>
                    <div
                      className={`text-sm font-semibold ${
                        irlCompareState.comparison.deltas.throughputGainPerHr >= 0
                          ? 'text-[#10B981]'
                          : 'text-[#F59E0B]'
                      }`}
                    >
                      {irlCompareState.comparison.deltas.throughputGainPerHr >= 0 ? '+' : ''}
                      {irlCompareState.comparison.deltas.throughputGainPerHr} ops/hr
                    </div>
                  </div>
                  <div className="bg-[#0F1115] border border-[#262B36] rounded px-2.5 py-1.5">
                    <div className="text-[10px] text-[#9CA3AF] uppercase font-sans">Peak Queue</div>
                    <div className="text-sm font-semibold text-[#F3F4F6]">
                      {irlCompareState.comparison.deltas.peakQueueReduction > 0
                        ? `-${irlCompareState.comparison.deltas.peakQueueReduction} acft`
                        : `${irlCompareState.comparison.deltas.peakQueueReduction} acft`}
                    </div>
                  </div>
                  <div className="col-span-2 sm:col-span-1 bg-[#0F1115] border border-[#262B36] rounded px-2.5 py-1.5">
                    <div className="text-[10px] text-[#9CA3AF] uppercase font-sans">GSE Priority Yields</div>
                    <div className="text-sm font-semibold text-[#F59E0B]">
                      {sim.kpis.vehicleYieldEvents ?? 0} yields
                    </div>
                  </div>
                </div>

                {irlCompareState.diff && (
                  <div className="flex flex-wrap items-center gap-2 text-[11px] text-[#9CA3AF] pt-1">
                    <span className="font-mono font-semibold text-[#F3F4F6]">
                      {irlCompareState.diff.callsign}
                    </span>
                    <span className="text-[#F59E0B] font-mono">
                      IRL: {irlCompareState.diff.irlDecision}
                    </span>
                    <span>→</span>
                    <span className="text-[#10B981] font-mono">
                      OPT: {irlCompareState.diff.optimizerDecision}
                    </span>
                    <span className="truncate">({irlCompareState.diff.rationale})</span>
                  </div>
                )}
              </div>
            )}

            {/* KPI Scorecard Strip */}
            <section
              aria-label="Key Performance Indicators"
              className="grid grid-cols-2 md:grid-cols-5 gap-3"
            >
              <div className="border border-[#262B36] bg-[#161920] rounded px-4 py-3">
                <div className="text-xs text-[#9CA3AF]">Total Departure Delay</div>
                <div className="text-lg font-semibold font-mono tabular-nums text-[#F3F4F6] mt-0.5">
                  {sim.kpis.totalDelayMin} min
                </div>
                <div
                  className={`text-xs font-mono tabular-nums mt-0.5 ${
                    delayDeltaVsB0 < 0
                      ? 'text-[#10B981]'
                      : delayDeltaVsB0 > 0
                      ? 'text-[#F59E0B]'
                      : 'text-[#9CA3AF]'
                  }`}
                >
                  {plannerMode === 'B0_NAIVE' && !irlCompareState
                    ? `Avg ${sim.kpis.avgDelayMin}m / flight`
                    : `${delayDeltaVsB0 > 0 ? '+' : ''}${delayDeltaVsB0}m vs ${irlCompareState ? 'IRL' : 'B0'}`}
                </div>
              </div>

              <div className="border border-[#262B36] bg-[#161920] rounded px-4 py-3">
                <div className="text-xs text-[#9CA3AF]">Avg Taxi-Out Time</div>
                <div className="text-lg font-semibold font-mono tabular-nums text-[#F3F4F6] mt-0.5">
                  {sim.kpis.avgTaxiOutMin} min
                </div>
                <div className="text-xs font-mono tabular-nums text-[#9CA3AF] mt-0.5">
                  {plannerMode === 'B0_NAIVE' && !irlCompareState
                    ? `Efficiency ${sim.kpis.taxiEfficiencyPct}%`
                    : `${taxiDeltaVsB0 > 0 ? '+' : ''}${taxiDeltaVsB0}m vs ${irlCompareState ? 'IRL' : 'B0'}`}
                </div>
              </div>

              <div className="border border-[#262B36] bg-[#161920] rounded px-4 py-3">
                <div className="text-xs text-[#9CA3AF]">Runway Throughput</div>
                <div className="text-lg font-semibold font-mono tabular-nums text-[#F3F4F6] mt-0.5">
                  {sim.kpis.throughputPerHr} ops/hr
                </div>
                <div className="text-xs font-mono tabular-nums text-[#9CA3AF] mt-0.5">
                  Peak queue {sim.kpis.maxRunwayQueue} acft · {activeAirport.runways.length} RWY
                </div>
              </div>

              <div className="border border-[#262B36] bg-[#161920] rounded px-4 py-3">
                <div className="text-xs text-[#9CA3AF]">Gate & Remote Usage</div>
                <div className="text-lg font-semibold font-mono tabular-nums text-[#F3F4F6] mt-0.5">
                  {sim.kpis.gateUtilizationPct}%
                </div>
                <div className="text-xs font-mono tabular-nums text-[#9CA3AF] mt-0.5">
                  {sim.kpis.remoteStandCount} remote · {sim.kpis.towCount} tows
                </div>
              </div>

              <div className="col-span-2 md:col-span-1 border border-[#262B36] bg-[#161920] rounded px-4 py-3">
                <div className="text-xs text-[#9CA3AF]">Plan Stability & Referee</div>
                <div
                  className={`text-lg font-semibold font-mono tabular-nums mt-0.5 ${
                    sim.kpis.validatorViolations === 0
                      ? 'text-[#10B981]'
                      : 'text-[#EF4444]'
                  }`}
                >
                  {sim.kpis.validatorViolations} Violations
                </div>
                <div className="text-xs font-mono tabular-nums text-[#9CA3AF] mt-0.5">
                  Churn {sim.kpis.planChurnCount} · Yields {sim.kpis.vehicleYieldEvents ?? 0} · {sim.kpis.computeTimeMs} ms
                </div>
              </div>
            </section>

            {/* Primary Airfield Viewport + Inspector */}
            <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
              <div className="xl:col-span-8 space-y-3">
                <div
                  data-tour="airfield-radar"
                  className="border border-[#262B36] bg-[#161920] rounded p-3 space-y-2.5"
                >
                  {/* Airfield Canvas & Weather Overlay Toolbar */}
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2.5 text-xs">
                      <span className="font-medium text-[#F3F4F6]">
                        {activeAirport.name}
                      </span>
                      {sim.weather && (
                        <span className="hidden sm:inline font-mono text-[11px] text-[#9CA3AF]">
                          · {sim.weather.label}
                        </span>
                      )}
                      {isComputing && (
                        <span className="inline-flex items-center gap-1 text-[11px] font-mono text-[#38BDF8]">
                          <Loader2 className="w-3 h-3 animate-spin" /> Solving
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-3 text-xs">
                      <label className="inline-flex items-center gap-1.5 text-[#D1D5DB] cursor-pointer whitespace-nowrap">
                        <input
                          type="checkbox"
                          checked={showWeatherRadar}
                          onChange={(e) => setShowWeatherRadar(e.target.checked)}
                          className="accent-[#38BDF8]"
                        />
                        <span>Weather Radar</span>
                      </label>
                      <label className="inline-flex items-center gap-1.5 text-[#D1D5DB] cursor-pointer whitespace-nowrap">
                        <input
                          type="checkbox"
                          checked={showWindVectors}
                          onChange={(e) => setShowWindVectors(e.target.checked)}
                          className="accent-[#38BDF8]"
                        />
                        <span>Wind Vectors</span>
                      </label>
                      {showWeatherRadar && (
                        <label className="inline-flex items-center gap-1.5 text-[11px] font-mono text-[#9CA3AF] whitespace-nowrap">
                          <span>Radar</span>
                          <input
                            aria-label="Radar layer opacity"
                            type="range"
                            min={0.2}
                            max={0.95}
                            step={0.05}
                            value={radarOpacity}
                            onChange={(e) => setRadarOpacity(Number(e.target.value))}
                            className="w-16 accent-[#38BDF8]"
                          />
                        </label>
                      )}
                      <label className="inline-flex items-center gap-1.5 text-[#D1D5DB] cursor-pointer whitespace-nowrap">
                        <input
                          type="checkbox"
                          checked={showRouteOverlay}
                          onChange={(e) => setShowRouteOverlay(e.target.checked)}
                          className="accent-[#38BDF8]"
                        />
                        <span>SIPP Route</span>
                      </label>
                      <label className="inline-flex items-center gap-1.5 text-[#D1D5DB] cursor-pointer whitespace-nowrap">
                        <input
                          type="checkbox"
                          checked={showTrails}
                          onChange={(e) => setShowTrails(e.target.checked)}
                          className="accent-[#38BDF8]"
                        />
                        <span>Trails</span>
                      </label>
                      <label className="inline-flex items-center gap-1.5 text-[#D1D5DB] cursor-pointer whitespace-nowrap">
                        <input
                          type="checkbox"
                          checked={showVehicles}
                          onChange={(e) => setShowVehicles(e.target.checked)}
                          className="accent-[#38BDF8]"
                        />
                        <span>GSE</span>
                      </label>
                    </div>
                  </div>

                  <AirfieldCanvas
                    airport={activeAirport}
                    sim={sim}
                    simTimeSec={simTimeSec}
                    selectedFlightId={selectedFlightId}
                    onSelectFlight={setSelectedFlightId}
                    showRouteOverlay={showRouteOverlay}
                    showTrails={showTrails}
                    showVehicles={showVehicles}
                    showWeatherRadar={showWeatherRadar}
                    showWindVectors={showWindVectors}
                    radarOpacity={radarOpacity}
                    irlBaselineFlight={irlBaselineFlight}
                  />

                  {/* Timeline Scrubber */}
                  <div className="flex items-center gap-3 pt-1">
                    <span className="text-[11px] font-mono tabular-nums text-[#9CA3AF]">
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
                      className="flex-1 accent-[#38BDF8]"
                    />
                    <span className="text-[11px] font-mono tabular-nums text-[#9CA3AF]">
                      {formatSimShort(sim.endSec)}
                    </span>
                  </div>
                </div>
              </div>

              {/* Right Operational Inspector */}
              <div data-tour="flight-inspector" className="xl:col-span-4 space-y-4">
                <div className="border border-[#262B36] bg-[#161920] rounded p-4 space-y-3">
                  <div className="flex items-center justify-between border-b border-[#262B36] pb-2">
                    <h3 className="text-sm font-semibold text-[#F3F4F6]">
                      A-CDM Flight Inspector
                    </h3>
                    <SlidersHorizontal className="w-3.5 h-3.5 text-[#9CA3AF]" />
                  </div>

                  {selectedFlight ? (
                    <div className="space-y-2.5 text-xs">
                      <div className="flex items-baseline justify-between">
                        <span className="text-base font-semibold font-mono text-[#38BDF8]">
                          {selectedFlight.callsign}
                        </span>
                        <span className="text-[#9CA3AF] font-mono">
                          {selectedFlight.aircraftType} · Wake {selectedFlight.wakeCategory} · Stand {selectedFlight.standId}
                        </span>
                      </div>

                      <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 font-mono tabular-nums pt-1 border-t border-[#262B36]">
                        <div className="flex justify-between">
                          <span className="text-[#9CA3AF]">AIBT</span>
                          <span className="text-[#F3F4F6]">{formatSimShort(selectedFlight.aibtSec)}</span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-[#9CA3AF]">TOBT</span>
                          <span className="text-[#F3F4F6]">{formatSimShort(selectedFlight.tobtSec)}</span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-[#9CA3AF]">TSAT</span>
                          <span className="text-[#10B981]">{formatSimShort(selectedFlight.tsatSec)}</span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-[#9CA3AF]">TTOT</span>
                          <span className="text-[#38BDF8]">{formatSimShort(selectedFlight.ttotSec)}</span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-[#9CA3AF]">Taxi-Out</span>
                          <span className="text-[#F3F4F6]">
                            {Math.round(selectedFlight.actualTaxiOutSec)}s
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-[#9CA3AF]">SIPP Hold</span>
                          <span className="text-[#F59E0B]">
                            {Math.round(selectedFlight.holdWaitSec)}s
                          </span>
                        </div>
                      </div>

                      <div className="text-[11px] font-mono text-[#9CA3AF] pt-1 border-t border-[#262B36] break-all">
                        Route: {selectedFlight.outboundPathNodeIds.join(' → ')}
                        {selectedFlight.frozen ? ' · Frozen' : ''}
                      </div>
                    </div>
                  ) : (
                    <p className="text-xs text-[#9CA3AF]">
                      Click any aircraft on the map or block in the Gate Gantt to inspect A-CDM milestones and reserved SIPP routing.
                    </p>
                  )}
                </div>

                <div className="border border-[#262B36] bg-[#161920] rounded overflow-hidden">
                  <div className="px-4 py-2.5 border-b border-[#262B36] flex items-center justify-between">
                    <h3 className="text-sm font-semibold text-[#F3F4F6]">
                      Runway Departure Queue
                    </h3>
                    <span className="text-[11px] text-[#9CA3AF] font-mono">
                      Wake S(i,j)
                    </span>
                  </div>
                  <div className="divide-y divide-[#262B36] max-h-52 overflow-y-auto">
                    {upcomingDepartures.map((f) => (
                      <button
                        key={f.flightId}
                        type="button"
                        onClick={() => setSelectedFlightId(f.flightId)}
                        className={`w-full px-4 py-2 flex items-center justify-between text-xs text-left hover:bg-[#1E232D] transition-colors ${
                          f.flightId === selectedFlightId ? 'bg-[#1E232D]' : ''
                        }`}
                      >
                        <div className="flex items-center gap-2.5 font-mono">
                          <span className="font-semibold text-[#F3F4F6]">{f.callsign}</span>
                          <span className="text-[#9CA3AF]">{f.aircraftType}</span>
                          <span
                            className={`text-[11px] font-semibold ${
                              f.wakeCategory === 'J'
                                ? 'text-[#8B5CF6]'
                                : f.wakeCategory === 'H'
                                ? 'text-[#F59E0B]'
                                : 'text-[#38BDF8]'
                            }`}
                          >
                            {f.wakeCategory}
                          </span>
                        </div>
                        <div className="font-mono tabular-nums text-[#D1D5DB]">
                          RWY {f.departureRunwayId} · {formatSimShort(f.ttotSec)}
                        </div>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="border border-[#262B36] bg-[#161920] rounded overflow-hidden">
                  <div className="px-4 py-2.5 border-b border-[#262B36] flex items-center justify-between">
                    <h3 className="text-sm font-semibold text-[#F3F4F6]">
                      Operations & Replan Feed
                    </h3>
                    <span className="text-[11px] font-mono text-[#9CA3AF]">
                      {sim.events.length} events
                    </span>
                  </div>
                  <div className="divide-y divide-[#262B36] max-h-44 overflow-y-auto">
                    {sim.events.slice(0, 12).map((evt) => (
                      <div key={evt.id} className="px-4 py-2 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span
                            className={`font-medium ${
                              evt.severity === 'ALERT'
                                ? 'text-[#EF4444]'
                                : evt.severity === 'WARN'
                                ? 'text-[#F59E0B]'
                                : 'text-[#38BDF8]'
                            }`}
                          >
                            {evt.title}
                          </span>
                          <span className="font-mono tabular-nums text-[11px] text-[#6B7280]">
                            {formatSimShort(evt.timeSec)}
                          </span>
                        </div>
                        <p className="text-[11px] text-[#9CA3AF] mt-0.5">{evt.detail}</p>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            <div data-tour="gate-gantt">
              <GateGantt
                airport={activeAirport}
                sim={sim}
                simTimeSec={simTimeSec}
                selectedFlightId={selectedFlightId}
                onSelectFlight={setSelectedFlightId}
              />
            </div>
          </>
        )}

        {activeTab === 'builder' && (
          <AirportBuilderView
            initialAirport={activeAirport}
            airportPresets={allAirports}
            onSaveAndSimulate={(built) => void handleSaveBuiltAirport(built)}
          />
        )}

        {activeTab === 'irl' && (
          <IrlCompareView
            airport={activeAirport}
            externalComparison={irlCompareState?.comparison}
            externalReport={irlCompareState?.report}
            externalMeta={irlCompareState?.meta}
            onJumpToMap={handleJumpToIrlMap}
          />
        )}

        {activeTab === 'benchmarks' && (
          <BenchmarksView
            airport={activeAirport}
            scenarioPresets={scenarioPresets}
            isAuthenticated={Boolean(user && user.emailVerified)}
            onSaveBenchmark={handleSaveBenchmark}
            onRequireAuth={() => {
              setActiveTab('cloud');
              showNotice('Sign in with Google to archive benchmarks in Cloud Firestore.');
            }}
          />
        )}

        {activeTab === 'validator' && (
          <ValidatorView
            airport={activeAirport}
            sim={sim}
            wakeSeparationSec={wakeSeparationSec}
          />
        )}

        {activeTab === 'cloud' && (
          <CloudWorkspaceView
            user={user}
            authReady={authReady}
            loadingCloud={loadingCloud}
            activeAirport={activeAirport}
            scenarioPresets={scenarioPresets}
            scenarios={cloudScenarios}
            runs={cloudRuns}
            benchmarks={cloudBenchmarks}
            onSignIn={handleSignIn}
            onSignOut={handleSignOut}
            onCreateScenario={handleCreateCloudScenario}
            onLoadScenario={(rec) => void handleLoadCloudScenario(rec)}
            onDeleteItem={handleDeleteCloudItem}
          />
        )}
      </main>

      <SavedScenariosDrawer
        open={savedDrawerOpen}
        onClose={() => setSavedDrawerOpen(false)}
        activeAirport={activeAirport}
        activeScenario={scenario}
        onLoadScenario={(item) => void handleLoadSavedLibraryItem(item)}
        onSaveScenarioCloudOptional={(item) => {
          if (user && user.emailVerified) {
            void saveScenarioToCloud(user, {
              name: item.name.slice(0, 80),
              description: item.description.slice(0, 280),
              basePresetId: 'peak_bank',
              seed: item.scenario.seed,
              windDirectionDeg: item.scenario.windDirectionDeg,
              flightCount: Math.max(4, Math.min(120, item.flightCount)),
              delayRatePct: item.scenario.delayRatePct,
              closedRunwayId: item.scenario.closedRunwayId.slice(0, 16),
            }).then((rec) => setCloudScenarios((prev) => [rec, ...prev]));
          }
          showNotice(`Saved "${item.name}" to Saved Scenarios Library.`);
        }}
      />

      <ImportIrlDayModal
        open={importIrlModalOpen}
        airport={activeAirport}
        onClose={() => setImportIrlModalOpen(false)}
        onLoaded={handleIrlDayLoaded}
      />

      <TutorialOverlay
        open={tutorialOpen}
        steps={TUTORIAL_STEPS}
        stepIndex={tutorialStepIndex}
        onStepChange={(idx) => {
          setActiveTab('airfield');
          setTutorialStepIndex(idx);
        }}
        onClose={(completed) => {
          setTutorialOpen(false);
          if (typeof window !== 'undefined' && window.localStorage) {
            window.localStorage.setItem(TUTORIAL_DONE_KEY, completed ? 'done' : 'skipped');
          }
          if (completed) {
            showNotice('Tutorial complete. Click Tour in the header anytime to revisit.');
          }
        }}
      />
    </div>
  );
}
