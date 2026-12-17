# Airport Ground Operations Optimizer: Full Build Plan

*Agentic-coding blueprint, feasibility assessment and recommended changes to the earlier plans*

## 1. Verdict and feasibility

**Feasible: yes. Impressive: only if scoped and verified correctly.** An AI coding agent can write the large majority of this code. What it cannot do for you is decide what "correct" means, so the real work for you is specification, independent verification and explaining the results. That is also exactly what makes the project convincing: it shows you can direct AI on a complex system without just trusting it.

| Component | Agent can build it | Main risk | Mitigation |
| --- | --- | --- | --- |
| Airport graph, data models | Very high | Unrealistic constants | Constants live in a sourced data file, not in code |
| Gate assignment (CP-SAT) | High | Subtly wrong constraints | Independent plan validator + property tests |
| Taxi routing with reservations | High | Deadlocks, gridlock | Priority planning, hold actions, deadlock detector |
| Runway sequencing | High | Wrong separation logic | Hand-written golden test cases |
| Replanning with stability | Medium | Plan "flapping" | Explicit cost-of-change policy (section 5) |
| Dashboard with animation | Very high | Performance with trails | Canvas rendering, client interpolation |
| Predictive ML component | Medium | Overreach | Optional phase, trained on simulation data |

Realistic effort: about **12 to 14 weeks part-time alongside university**, with a presentable MVP around **week 7**. Everything below is ordered so you can stop at any milestone and still have something working.

## 2. Recommended changes to the earlier plans, and why

| Change | Why it improves things |
| --- | --- |
| **Separate the simulation core from the web app.** A pure Python package with no web dependencies, deterministic, seeded, runnable headless faster than real time. FastAPI and React are thin layers on top. | Makes benchmarking possible (hundreds of runs in minutes), makes tests easy, and makes the desktop version nearly free later. |
| **Build an independent plan validator first.** One module that takes any plan (gates, taxi routes, runway order) and checks every hard rule. | Both the baseline and the optimizer are judged by the same referee. It is also your main defense against agent mistakes. |
| **Replace plain time-expanded A\* with SIPP (Safe Interval Path Planning).** | Same idea (reservation table) but searches over free time intervals instead of every second. Much faster, which matters once you re-plan live. |
| **Telemetry at 2 to 5 Hz, client interpolates at 60 fps.** Instead of 10 Hz streaming. | Lower load, smoother visuals, simpler backend. Acceptance criterion changes accordingly. |
| **Start with SQLite (SQLAlchemy), keep schema Postgres-compatible. Drop PostGIS.** | The simulation state lives in memory anyway. The database stores scenarios and results. Postgres can be swapped in later with no redesign. |
| **Use Canvas (or PixiJS) instead of SVG for the map.** | Trails, tags and 40+ moving objects stay smooth. Draw the static airfield once on a cached layer. |
| **Three baselines, not one.** Naive FCFS, a smart heuristic, then the optimizer. | Beating a strawman proves little. Beating a decent heuristic proves a lot. |
| **Time-dependent change penalty instead of a fixed replan threshold.** | Gives the decisive-but-dynamic behavior you asked for in a single principled mechanism (section 5). |
| **Treat ML as an add-on that speeds up and improves the optimizer**, trained on data your own simulator generates. | Honest framing: the core is optimization, and the AI/ML part is a clearly separated, measurable improvement. |

## 3. System architecture

Three planning layers, one shared world model:

1. **Strategic layer (day-ahead):** CP-SAT assigns every flight to a contact gate or remote stand, including overnight tow decisions.
2. **Tactical layer (rolling horizon):** every few simulated minutes, or on a disruption, re-optimizes the next 60 to 90 minutes under the stability policy.
3. **Execution layer (simulation):** moves aircraft and vehicles second by second, with space-time taxi reservations and runway sequencing.

**Key coupling problem:** gate choice affects taxi time, but taxi time depends on the gate. Break the loop with a precomputed **taxi-time matrix** (every gate to every runway threshold and holding point, per runway configuration, computed once with Dijkstra on the graph). The gate objective uses this matrix plus a congestion estimate. Later, the ML model replaces the estimate.

**Core design rules**

- Time is integer seconds since scenario start. No floats for scheduling.
- Every run is reproducible from `(scenario file, random seed, config)`.
- Planner outputs are plain data (pydantic models) that the validator and the UI both consume.
- One `World` object holds state. Planners are pure functions: `plan = solve(world_snapshot, config)`.

## 4. Domain model (what you must specify precisely)

**Airfield graph.** Directed graph with nodes (gate stands, remote stands, taxiway intersections, holding points, runway entry/exit, runway crossing points, service-road nodes) and edges (length, direction, max aircraft code, speed limit). Include one-way taxiways and at least one runway crossing so conflicts are interesting.

**Aircraft classes.** ICAO code A to F by wingspan, wake category (Light, Medium, Heavy, Super; make the separation matrix configurable so you can later switch to RECAT-EU), required runway length, minimum turnaround time, typical taxi speed. Use 4 to 6 types: A320, B737, A321, A330, B787, A380 (rare).

**Stands.** Contact gates with max code, pier or terminal, Schengen vs non-Schengen flag, and neighbor rules (a wide-body on gate 4 caps gates 3 and 5). Remote stands with unlimited-ish capacity but a bus and tow cost. Airlines have preferred terminal or pier (soft preference) and some restricted gates (hard).

**Runways and configuration.** A *runway configuration* (which runway is for arrivals, which for departures, or mixed) is selected from wind direction in the scenario. Arrival runway then determines runway occupancy time, exit used and inbound taxi path.

**Ground vehicles.** Pushback tugs (these occupy taxiway space during pushback), tow tugs for remote moves, fuel trucks, buses, follow-me. Vehicles run on service roads, cross taxiways only at defined crossing nodes and yield to aircraft. They are mostly rule-driven, not optimized, but they matter visually and for pushback/tow conflicts.

**Flight lifecycle states.** SCHEDULED, AIRBORNE\_APPROACH, LANDED/ROLLOUT, TAXI\_IN, ON\_BLOCK, TURNAROUND, READY (TOBT), PUSHBACK, TAXI\_OUT, HOLDING, LINEUP, TAKEOFF, CLIMBOUT. Adopting A-CDM vocabulary (TOBT, TSAT, TTOT, AOBT) is a cheap way to show domain awareness; Munich-area interviewers will recognize it.

**Altitude on the map.** Aircraft on the ground show speed in knots and field elevation. Include a short airborne segment (about 10 NM final approach and initial climb) so the tag can show real altitude and speed, and so the arrival and departure flow is visible.

## 5. The algorithms

### 5.1 Gate and stand assignment (CP-SAT)

Each flight gets an optional interval per candidate stand. Use `AddNoOverlap` per stand with a buffer baked into interval length.

- **Hard:** one stand per flight (contact gate or remote), code compatibility, no overlap including buffer, adjacent-gate wingspan caps, airline-restricted gates, Schengen/non-Schengen compatibility.
- **Soft (weighted):** expected taxi time (from the matrix, using predicted arrival and departure runway), airline terminal affinity, passenger walking or bus cost, remote-stand penalty, towing cost, gate change penalty (section 5.5).
- **Remote stand and overnight towing decision.** Model it explicitly rather than with a rule of thumb. Remote stand option costs: two tow operations (tug time, taxi disruption) plus passenger bussing if it occurs mid-day. It benefits you by freeing a contact gate for the layover. The solver picks remote only when freed gate time prevents a delay or displacement worth more than the tow cost. Add a minimum layover threshold (for example 3 hours) just to prune options. For overnight, tow out after the last evening departure window and tow back before the first morning departure, so the tow itself becomes two scheduled movements that the taxi router must handle.

**Reproducibility tip:** set a fixed random seed, a time limit (1 to 5 s for day-ahead, under 1 s for rolling horizon) and `num_workers=1` in tests. Multi-threaded CP-SAT returns different equal-quality answers between runs, which makes tests flaky.

### 5.2 Taxi routing (prioritized SIPP)

- Aircraft are planned one at a time in priority order (earliest critical deadline first, departures near their runway slot ahead of inbound aircraft with slack).
- Each planned route reserves `(node, [t_in, t_out])` and `(edge, [t_in, t_out])` with safety margins. Later aircraft search around those reservations, including **wait actions** instead of detours.
- Rules: vertex conflicts, head-on (edge swap) conflicts, following-distance separation, wingspan-based clearance on narrow taxiways, runway crossing as an exclusive resource, pushback occupying the stand's access edge.
- **Deadlock safety:** if a plan fails or total wait exceeds a limit, escalate: re-order priorities, then use an alternate route, then hold the aircraft at its stand (never in the middle of the network).
- **Stretch:** Conflict-Based Search (CBS) for a subset of tough cases to show an optimality comparison.

### 5.3 Runway prediction and departure sequencing

- **Runway choice per flight:** eligible runways by length and configuration. Cost = unimpeded taxi time to that holding point + estimated queue wait there. Initial queue estimate: queue length times average separation. This is the "prediction of runway of departure and arrival plus existing traffic" requirement, first as an analytic model, later as the ML model in section 5.6.
- **Sequencing:** for each runway, order departures to minimize total delay subject to the separation matrix S(i,j) (leader i, follower j) and each flight's earliest feasible takeoff time. Solve with CP-SAT (sequence-dependent setup times via circuit constraints) for up to about 20 to 30 flights per window, with a fast greedy fallback.
- Allow limited reordering (for example, a Medium can overtake a Heavy that would otherwise cause a long gap) but bound swaps to be fair and plausible.
- Back-propagate: target takeoff time minus unimpeded taxi time minus pushback time gives the target start-up time. This is TOBT/TSAT logic and a strong demo moment.

### 5.4 Delay and congestion handling

- **Delay model:** each flight has a scheduled time and a stochastic delay (for example, a long-tailed distribution; most flights near on time, a few very late). Scenarios also include scripted disruptions: runway closure, a cascade of late inbound aircraft, a storm bank.
- **Propagation:** an inbound delay moves ON\_BLOCK, which pushes the outbound off-block, takeoff slot and the next occupant of that gate.
- **Rolling horizon:** every N minutes and on each disruption, re-solve only the window of the next 60 to 90 minutes. Everything inside the **frozen window** is locked (see below).

### 5.5 Stability: decisive, not jittery

This answers your requirement that the system should not change plans unless the gain is substantial and the workload small. Use **three mechanisms together**:

1. **Frozen horizon.** Flights already pushed back, taxiing or within about 15 to 20 minutes of on-block or off-block are locked. Their gate and route are not touched except for emergency repair.
2. **Time-dependent change penalty built into the objective.** A change to a flight's gate costs `base + k / (minutes until the event)`, expressed in equivalent delay minutes. Early changes are cheap, late changes are very expensive. Because the penalty lives inside the objective, a change only happens when its gain exceeds its cost. That *is* your "substantial gain" threshold, with no separate rule to keep in sync.
3. **Workload cap and cooldown.** At most K reassignments per rolling window (K small, such as 3) and a cooldown so the planner cannot flip-flop. Distinguish two modes:
   - **Repair mode** (the old plan now violates a hard rule): minimum-change fix, always allowed.
   - **Improve mode** (old plan valid but suboptimal): proposal accepted only if net gain exceeds a threshold and changes are within the cap.

Report "plan churn" as a first-class KPI so you can show the effect of this policy with and without it.

### 5.6 Optional ML layer (phase 8)

Use your simulator to generate thousands of labeled examples: features (time of day, runway configuration, queue length, mix of wake categories ahead, number of active taxi movements, route) and targets (actual taxi-out time, runway queue wait). Train gradient boosting (LightGBM or scikit-learn) and plug it in as the congestion estimate in the gate objective and runway choice. Evaluate: prediction error vs the analytic estimate, and end-to-end KPI change. Even a modest gain is a good story: *measured, reproducible, trained on its own simulation*. Be explicit in your write-up that the core system is optimization and ML is a bounded improvement.

## 6. Baselines and evaluation

| Level | Gates | Taxi | Runways | Replanning |
| --- | --- | --- | --- | --- |
| **B0 Naive** | First available compatible gate | Shortest path, simple collision avoidance by waiting | FIFO | Reassign only when forced |
| **B1 Smart heuristic** | Best-fit gate (smallest compatible, nearest runway) | Prioritized routing without lookahead | Greedy wake-aware ordering | Greedy repair |
| **Optimizer** | CP-SAT with taxi-aware cost | Prioritized SIPP | CP-SAT sequencing | Rolling horizon + stability policy |

**KPIs:** total and average delay, taxi-out time vs unimpeded, runway throughput and queue length, gate utilization, remote stand usage and tow count, number of gate changes (plan churn), conflicts or holds, plan computation time.

**Method:** run each scenario over 30 or more random seeds, report mean and spread, not a single run. Scenarios: normal day, peak bank, storm with cascading delays, runway closure, overnight with long layovers. Present honest results, including cases where the optimizer ties the heuristic. That candor reads as maturity.

## 7. Technology stack

- **Core:** Python 3.12, pydantic v2, NetworkX (graph validation only), OR-Tools CP-SAT, NumPy.
- **Backend:** FastAPI, WebSockets, SQLite via SQLAlchemy.
- **Frontend:** React + TypeScript + Vite, Canvas 2D or PixiJS for the map, a lightweight chart library for Gantt and KPI panels, Zustand for state.
- **Quality:** pytest, Hypothesis (property tests), ruff, mypy, GitHub Actions CI.
- **Desktop later:** wrap the same web build with **Tauri** (or Electron) and run the Python core as a local sidecar process. No redesign needed because the core is already separate from the web layer.
- **Optional realism:** a small fictional airport is the right v1. Later you could import taxiway geometry from OpenStreetMap aeroway data and use real timetables for flavor, but this is polish, not core.

## 8. Repository layout

```
airport-ops/
  CLAUDE.md                # rules for the coding agent (commands, conventions, do/don't)
  docs/
    spec/                  # your specifications, written by you, versioned
    adr/                   # architecture decision records
    ai-workflow.md         # how you used agents (showcase document)
  data/
    airports/demo.json     # graph, stands, runways
    aircraft_types.json    # sourced constants
    scenarios/*.json
  core/                    # pure Python, no web imports
    model/  validator/  gates/  taxi/  runway/  replan/  sim/  baselines/  metrics/
  api/                     # FastAPI + WebSocket
  web/                     # React app
  tests/                   # unit, property, golden scenarios, benchmarks
```

## 9. Agentic workflow: how to actually run this

This is the section interviewers care about. The principle is **contract first, verify independently, small vertical slices**.

1. **You write the specification, the agent does not.** Each milestone starts with a short spec in `docs/spec/`: inputs, outputs, rules, acceptance tests. Use an AI to critique and sharpen your spec, but you own it.
2. **Plan before code.** For each milestone, have the agent produce a plan (files, interfaces, test list). Read it. Correct it. Only then implement.
3. **Tests are the guardrails, and not all written by the same agent.** You hand-write a small set of **golden scenarios** with known answers (for example, two aircraft meeting head-on, a Heavy followed by a Light on one runway). The agent writes the rest. Property tests (Hypothesis) assert invariants over random scenarios: no gate overlap, separation always respected, no vertex or edge conflicts, frozen flights never moved.
4. **The validator is the referee.** Every plan from baseline or optimizer must pass it. A failing validator test is a bug, never an acceptable result.
5. **Use separate agent roles, but keep them honest.** Planner (spec to task list), Implementer (one module per branch), Reviewer (fresh context, compares code against the spec and hunts edge cases), and a Test-adversary (tries to break constraints). In Claude Code these can be subagents or separate sessions. Fresh-context review catches things the implementing session misses.
6. **Small PRs, CI on every change.** One feature per branch. CI runs lint, types, unit and property tests, and a quick benchmark. Keep a `CLAUDE.md` with commands, conventions and domain rules so every session starts with the same context.
7. **Domain constants never come from the agent's memory.** Put them in data files with a source note (ICAO, manufacturer data, separation tables) and verify them yourself. This is the main place agents invent plausible-looking nonsense.
8. **Keep a decision log.** Record what you asked, what the agent got wrong, how a test caught it. `docs/ai-workflow.md` becomes direct evidence of the skill you want to show.
9. **You must be able to explain it.** For each algorithm, write a half-page note in your own words: formulation, why it works, what its limits are. If you cannot explain a module, ask the agent to walk you through it and then quiz yourself.

**Typical failure modes to watch:** solver results changing between runs (fix seeds and workers), "optimal" results that quietly relax a constraint, plausible but wrong wake separation numbers, UI that animates beautifully but ignores the actual plan, and agents rewriting working code during unrelated tasks (restrict scope per task).

## 10. Milestones (about 14 weeks)

| # | Weeks | Deliverable | Acceptance test |
| --- | --- | --- | --- |
| **M0** | 1 | Specs, `CLAUDE.md`, repo, CI, demo airport JSON (10 gates, 2 runways, remote apron, service roads) | Graph validates: connected, no orphan nodes, all gates reach all runways |
| **M1** | 2 | Domain model, validator, scenario generator, baseline B0 end to end (headless) | B0 runs a 60-flight day; validator reports its conflicts |
| **M2** | 3 to 4 | CP-SAT gate and stand assignment, B1 heuristic, remote/tow logic | 60 flights in under 2 s, zero validator violations, beats B0 and B1 on gate-change count and taxi-cost proxy |
| **M3** | 5 to 6 | Prioritized SIPP taxi routing, vehicles, simulation clock | 20 concurrent movements, zero conflicts, average taxi time within 15% of uncongested optimum |
| **M4** | 7 | **MVP web UI:** map, planes with trails and data tags, vehicles, gate Gantt, play/pause/speed | You can watch a full day run and see the baseline vs optimizer switch |
| **M5** | 8 to 9 | Runway choice and sequencing with wake separation, TOBT back-propagation | Separation matrix tests pass; throughput beats FIFO on a peak bank |
| **M6** | 10 to 11 | Disruptions, rolling horizon, stability policy, plan-churn KPI | 30-minute delay on 20% of flights recovers with no overlaps, churn within cap |
| **M7** | 12 | Benchmark harness (30+ seeds, all scenarios), results dashboard, write-up | Reproducible results table with spread |
| **M8** | 13 to 14 | Optional: ML congestion predictor, desktop wrapper (Tauri), polish, demo video | Measured KPI change from ML, packaged build runs offline |

**Cut lines if time slips:** drop ML first, then CBS, then ground-vehicle behaviors beyond the visual layer. Never drop the validator, baselines, or the benchmark harness; those are what make it credible.

## 11. Dashboard specification

- **Map layer stack:** static airfield (runways, taxiways, aprons, stands, holding points, service roads) cached; dynamic layer for aircraft and vehicles; overlay for reserved routes, conflicts and selected-flight path.
- **Aircraft rendering:** rotated icon by heading, fading **trail** from a ring buffer of recent positions, data tag with callsign, type, speed (kt), altitude (ft) and state, tag follows the aircraft with simple collision-avoiding offset. Color by state or delay.
- **Vehicles:** smaller distinct icons, own trails off by default, labels on hover.
- **Stand colors:** free, occupied, turnaround buffer, conflict, remote.
- **Panels:** gate Gantt with read-only blocks and conflict badges, runway queue strip with wake-category colors, event/alert feed, KPI scorecard, baseline vs optimizer comparison with delta.
- **Controls:** scenario select, play/pause/step, speed (1x, 5x, 20x, 60x), mode (B0, B1, Optimizer), inject delay or close runway.
- **Data flow:** the backend streams state at 2 to 5 Hz including position, heading, speed and the next waypoints. The client interpolates between snapshots at 60 fps. Optionally add replay mode: a finished run is served as a timeline so the demo never depends on live solver performance.

## 12. Showcase strategy

- A **live demo scenario** ("storm bank"): run baseline, watch bottlenecks, switch to optimizer, show KPI delta.
- A **README** with architecture diagram, benchmark table, and a short GIF.
- A **"How I used AI" page**: workflow, guardrails, mistakes the agent made and how tests caught them.
- A **limits section**: not operational software, simplified airfield, no real ATC procedures. Naming the limits is a strength.

## 13. Suggested first steps this week

1. Create the repo with `CLAUDE.md` and the folder layout above.
2. Write the M0 spec yourself: node and edge fields, stand rules, aircraft table, separation matrix.
3. Design the demo airport on paper (sketch 10 gates, 2 parallel runways, one crossing, one remote apron), then have the agent turn it into JSON and a validation test.
4. Hand-write five golden scenarios before any solver code exists.
