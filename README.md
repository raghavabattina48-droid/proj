# SuspLab — Suspension Design Analyzer & MATLAB Plotter

A zero-install, offline 3D suspension kinematics analyzer, automated engineering error detector, plain-English outcome explainer, and MATLAB-style graphing suite.

## How to Run
Simply double-click **`index.html`** in Chrome, Edge, or Firefox. No Python, Node.js, or installation required.

## Supported Suspension Types
- **Double Wishbone (SLA)** — exact 3D 3-sphere trilateration kinematics
- **Pushrod / Pullrod Double Wishbone** — includes bellcrank/rocker motion ratio solver
- **MacPherson Strut** — exact LCA rotation + strut sliding + tie-rod circle-sphere constraint
- **Trailing / Semi-Trailing Arm** — exact 3D pivot axis rotation

## Supported Design File Formats
Drag and drop or click to load (including dedicated **SolidWorks** and **ANSYS** import buttons in the sidebar):
- **SolidWorks:**
  - **`.step` / `.stp`** (ISO 10303-21 ASCII — extracts `CARTESIAN_POINT` entities & detects units; sample: `samples/sample_solidworks.step`)
  - **`.igs` / `.iges`** (Type 116 Point & Type 110 Line entities)
  - **`.sldcrv` / `.xyz`** (SolidWorks *Curve Through XYZ Points*)
  - **`.stl`** (ASCII STL vertices)
  - **`.dxf`** (2D CAD sketch exports)
  - *Includes live **Y-Up (SolidWorks Default) → Z-Up (Vehicle Standard)** coordinate axis remapping!*
- **ANSYS Mechanical / APDL / Workbench:**
  - **`.cdb` / `.inp` / `.mac` / `.dat` / `.anf`** (parses `NBLOCK` / `N,id,x,y,z` nodes and `CMBLOCK` Named Selections; sample: `samples/sample_ansys.cdb`)
  - **`.xml`** (Workbench/Mechanical `<Point>/<Node>/<Joint>` coordinates)
  - **`.csv` / `.txt`** (Named Selection / Probe exports with auto unit detection from headers like `X Location (mm)`)
  - **`.step` / `.igs`** exported from SpaceClaim / Discovery
- **Universal:**
  - **`.csv` / `.tsv`** — e.g. `samples/sample_wishbone.csv` (flexible column & alias matching)
  - **`.json`** — e.g. `samples/sample_faulty.json`
  - **`.txt` / `.dat` / `.sus` / `.pts`** — key-value (`UF = -120, 290, 292`) or whitespace tables
  - **Copy-Paste** directly from Excel, MATLAB, Lotus Shark, or OptimumG via **Paste Points**

## Features
1. **Automated Error Finder & Plain-English Explanations**: Checks linkage binding, camber gain, bump steer (with direction fix hints for `TRI`), roll center height & migration, caster, KPI/SAI, scrub radius, anti-dive/anti-squat, motion ratio leverage & progression, ride frequency, and shock stroke.
2. **Authentic MATLAB-Style Graphs**: Classic MATLAB R2024b styling, color order, major/minor grids, dual Y-axis (`yyaxis`), hover **yellow MATLAB Data Tips**, and one-click High-Res PNG export (individual figures or full 2×3 subplot sheet).
3. **Interactive 2D / 3D Kinematics Viewer**: Front View (full mirrored axle + Instant Center & Roll Center construction lines), Side View, Top View, and drag-to-rotate **3D Orbit View** with Play/Pause jounce-rebound animation.
4. **Runnable MATLAB / GNU Octave Export (`.m`)**: Generates a clean `.m` script with all exact computed arrays so you can reproduce and customize the figures inside MATLAB itself.

## Coordinate Convention
- **+X**: Longitudinal (positive rearward, axle centerline ≈ 0)
- **+Y**: Lateral (positive outboard from vehicle centerline `Y = 0`)
- **+Z**: Vertical (positive upward from ground plane `Z = 0`)
