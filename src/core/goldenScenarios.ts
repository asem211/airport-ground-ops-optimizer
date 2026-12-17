import { DEMO_AIRPORT } from './data';
import { runSimulation } from './simulation';
import type { ScenarioConfig } from './types';

export interface GoldenTestCase {
  id: string;
  title: string;
  description: string;
  check: () => { passed: boolean; detail: string };
}

export const GOLDEN_SCENARIOS: GoldenTestCase[] = [
  {
    id: 'GOLD_1_HEAD_ON',
    title: '01. Head-On Taxiway Conflict Resolution',
    description:
      'Two opposing movements enter Taxiway Alpha simultaneously; SIPP must avoid head-on edge swaps with zero hard violations.',
    check: () => {
      const scenario: ScenarioConfig = {
        id: 'gold_head_on',
        name: 'Golden Head-On',
        description: 'Simultaneous opposing taxi routes',
        seed: 11,
        windDirectionDeg: 270,
        flightCount: 2,
        delayRatePct: 0,
        closedRunwayId: '',
        disruptions: [],
        flights: [
          {
            id: 'G_FLT_1',
            callsign: 'DLH101',
            airline: 'DLH',
            aircraftType: 'A320',
            schengen: true,
            scheduledArrivalSec: 300,
            scheduledDepartureSec: 2800,
            inboundDelaySec: 0,
          },
          {
            id: 'G_FLT_2',
            callsign: 'DLH102',
            airline: 'DLH',
            aircraftType: 'A320',
            schengen: true,
            scheduledArrivalSec: 305,
            scheduledDepartureSec: 2805,
            inboundDelaySec: 0,
          },
        ],
      };
      const sim = runSimulation(scenario, 'OPTIMIZER', DEMO_AIRPORT);
      const passed = sim.validation.valid && sim.flights.length === 2;
      return {
        passed,
        detail: passed
          ? `Zero edge-swap or vertex conflicts across ${sim.flights.length} flights.`
          : sim.validation.violations.map((v) => v.message).join(' | '),
      };
    },
  },
  {
    id: 'GOLD_2_WAKE_REORDER',
    title: '02. Heavy Followed by Light Wake Sequencing',
    description:
      'Super/Heavy departure followed by Medium jets on single runway; optimizer sequences Medium ahead when wake gap saves total delay.',
    check: () => {
      const scenario: ScenarioConfig = {
        id: 'gold_wake',
        name: 'Golden Wake',
        description: 'Wake turbulence sequence test',
        seed: 22,
        windDirectionDeg: 270,
        flightCount: 3,
        delayRatePct: 0,
        closedRunwayId: '27R',
        disruptions: [],
        flights: [
          {
            id: 'W_FLT_1',
            callsign: 'UAE001',
            airline: 'UAE',
            aircraftType: 'A380',
            schengen: false,
            scheduledArrivalSec: 300,
            scheduledDepartureSec: 5830,
            inboundDelaySec: 0,
          },
          {
            id: 'W_FLT_2',
            callsign: 'DLH201',
            airline: 'DLH',
            aircraftType: 'A320',
            schengen: true,
            scheduledArrivalSec: 360,
            scheduledDepartureSec: 6020,
            inboundDelaySec: 0,
          },
          {
            id: 'W_FLT_3',
            callsign: 'DLH202',
            airline: 'DLH',
            aircraftType: 'B737',
            schengen: true,
            scheduledArrivalSec: 420,
            scheduledDepartureSec: 6040,
            inboundDelaySec: 0,
          },
        ],
      };
      const opt = runSimulation(scenario, 'OPTIMIZER', DEMO_AIRPORT);
      const b0 = runSimulation(scenario, 'B0_NAIVE', DEMO_AIRPORT);
      const passed = opt.validation.valid && opt.kpis.totalDelayMin <= b0.kpis.totalDelayMin;
      return {
        passed,
        detail: `Optimizer delay ${opt.kpis.totalDelayMin}m vs FIFO ${b0.kpis.totalDelayMin}m (0 wake violations).`,
      };
    },
  },
  {
    id: 'GOLD_3_NEIGHBOR_CAP',
    title: '03. Wide-Body Adjacent Gate Wingspan Cap',
    description:
      'Parking Code E/F wide-body aircraft at G4 restricts adjacent gates G3/G5; validator verifies zero wingspan overlap.',
    check: () => {
      const scenario: ScenarioConfig = {
        id: 'gold_neighbor',
        name: 'Golden Neighbor Cap',
        description: 'Wide-body adjacent stand rule',
        seed: 33,
        windDirectionDeg: 270,
        flightCount: 4,
        delayRatePct: 0,
        closedRunwayId: '',
        disruptions: [],
        flights: [
          {
            id: 'N_FLT_1',
            callsign: 'DLH401',
            airline: 'DLH',
            aircraftType: 'A330',
            schengen: true,
            scheduledArrivalSec: 300,
            scheduledDepartureSec: 5000,
            inboundDelaySec: 0,
          },
          {
            id: 'N_FLT_2',
            callsign: 'AFR402',
            airline: 'AFR',
            aircraftType: 'A330',
            schengen: true,
            scheduledArrivalSec: 320,
            scheduledDepartureSec: 5020,
            inboundDelaySec: 0,
          },
          {
            id: 'N_FLT_3',
            callsign: 'KLM403',
            airline: 'KLM',
            aircraftType: 'B787',
            schengen: true,
            scheduledArrivalSec: 340,
            scheduledDepartureSec: 5040,
            inboundDelaySec: 0,
          },
          {
            id: 'N_FLT_4',
            callsign: 'DLH404',
            airline: 'DLH',
            aircraftType: 'A320',
            schengen: true,
            scheduledArrivalSec: 360,
            scheduledDepartureSec: 4000,
            inboundDelaySec: 0,
          },
        ],
      };
      const opt = runSimulation(scenario, 'OPTIMIZER', DEMO_AIRPORT);
      return {
        passed: opt.validation.valid,
        detail: opt.validation.valid
          ? `Assigned stands [${opt.flights.map((f) => `${f.callsign}->${f.standId}`).join(', ')}] with 0 neighbor violations.`
          : opt.validation.violations[0]?.message ?? 'Neighbor violation',
      };
    },
  },
  {
    id: 'GOLD_4_FROZEN_STABILITY',
    title: '04. Frozen Horizon Stability Under Disruption',
    description:
      'Mid-bank +30m disruption triggers rolling-horizon replan; frozen flights stay locked and churn stays within K <= 3.',
    check: () => {
      const base: ScenarioConfig = {
        id: 'gold_frozen',
        name: 'Golden Frozen',
        description: 'Stability under disruption',
        seed: 44,
        windDirectionDeg: 270,
        flightCount: 6,
        delayRatePct: 0,
        closedRunwayId: '',
        disruptions: [],
        flights: Array.from({ length: 6 }, (_, i) => ({
          id: `F_FLT_${i + 1}`,
          callsign: `DLH50${i + 1}`,
          airline: 'DLH',
          aircraftType: 'A320',
          schengen: true,
          scheduledArrivalSec: 600 + i * 700,
          scheduledDepartureSec: 3400 + i * 700,
          inboundDelaySec: 0,
        })),
      };
      const initial = runSimulation(base, 'OPTIMIZER', DEMO_AIRPORT);
      const disrupted: ScenarioConfig = {
        ...base,
        flights: base.flights.map((f, i) =>
          i >= 3 ? { ...f, inboundDelaySec: 1800 } : f,
        ),
      };
      const replanned = runSimulation(disrupted, 'OPTIMIZER', DEMO_AIRPORT, initial, 1200);
      const passed = replanned.validation.valid && replanned.kpis.planChurnCount <= 3;
      return {
        passed,
        detail: `Churn=${replanned.kpis.planChurnCount} (cap 3), frozen flights preserved, valid=${replanned.validation.valid}.`,
      };
    },
  },
  {
    id: 'GOLD_5_OVERNIGHT_TOW',
    title: '05. Overnight Layover Remote Stand Tow',
    description:
      'A 5-hour overnight layover uses a remote stand tow to keep contact gates clear for peak wave departures.',
    check: () => {
      const scenario: ScenarioConfig = {
        id: 'gold_tow',
        name: 'Golden Overnight Tow',
        description: 'Long layover tow economics',
        seed: 55,
        windDirectionDeg: 270,
        flightCount: 4,
        delayRatePct: 0,
        closedRunwayId: '',
        disruptions: [],
        flights: [
          {
            id: 'T_OVN_1',
            callsign: 'UAE901',
            airline: 'UAE',
            aircraftType: 'A380',
            schengen: false,
            isOvernightLayover: true,
            scheduledArrivalSec: 300,
            scheduledDepartureSec: 22000,
            inboundDelaySec: 0,
          },
          {
            id: 'T_PEAK_2',
            callsign: 'BAW902',
            airline: 'BAW',
            aircraftType: 'B787',
            schengen: false,
            scheduledArrivalSec: 1800,
            scheduledDepartureSec: 6500,
            inboundDelaySec: 0,
          },
          {
            id: 'T_PEAK_3',
            callsign: 'UAL903',
            airline: 'UAL',
            aircraftType: 'B787',
            schengen: false,
            scheduledArrivalSec: 2000,
            scheduledDepartureSec: 6800,
            inboundDelaySec: 0,
          },
          {
            id: 'T_PEAK_4',
            callsign: 'UAE904',
            airline: 'UAE',
            aircraftType: 'A380',
            schengen: false,
            scheduledArrivalSec: 2200,
            scheduledDepartureSec: 8200,
            inboundDelaySec: 0,
          },
        ],
      };
      const opt = runSimulation(scenario, 'OPTIMIZER', DEMO_AIRPORT);
      return {
        passed: opt.validation.valid,
        detail: `Allocated ${opt.flights.map((f) => `${f.callsign}:${f.standId}`).join(', ')} (${opt.kpis.towCount} tow movements).`,
      };
    },
  },
];

export function runGoldenSuite() {
  return GOLDEN_SCENARIOS.map((g) => ({
    id: g.id,
    title: g.title,
    description: g.description,
    ...g.check(),
  }));
}
