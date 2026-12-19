/* ============================================================================
 * Suspension Kinematics Solver Engine (kinematics.js)
 * Rigid-body 3D geometric solver for:
 *   - double_wishbone (SLA)
 *   - pushrod_wishbone (Double Wishbone + Pushrod/Pullrod Bellcrank)
 *   - macpherson (MacPherson Strut)
 *   - trailing_arm (Trailing / Semi-Trailing Arm)
 *
 * Coordinate System (Corner view, Left Front / Right Front symmetric):
 *   +X : Longitudinal, positive rearward (axle plane ~ X = 0)
 *   +Y : Lateral, positive outboard from vehicle centerline (Y = 0)
 *   +Z : Vertical, positive upward from ground plane (Z = 0)
 * Units internally: millimeters (mm), degrees (deg), Newtons (N), kg.
 * ========================================================================== */
(function (global) {
  'use strict';

  const SA = (global.SuspAnalyzer = global.SuspAnalyzer || {});

  // -------- Vector3 Helpers --------
  const V = {
    add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
    sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
    scale: (a, s) => [a[0] * s, a[1] * s, a[2] * s],
    dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
    cross: (a, b) => [
      a[1] * b[2] - a[2] * b[1],
      a[2] * b[0] - a[0] * b[2],
      a[0] * b[1] - a[1] * b[0],
    ],
    lenSq: (a) => a[0] * a[0] + a[1] * a[1] + a[2] * a[2],
    len: (a) => Math.sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2]),
    dist: (a, b) => V.len(V.sub(a, b)),
    norm: (a) => {
      const l = V.len(a);
      return l > 1e-12 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 0];
    },
    lerp: (a, b, t) => [
      a[0] + (b[0] - a[0]) * t,
      a[1] + (b[1] - a[1]) * t,
      a[2] + (b[2] - a[2]) * t,
    ],
    clone: (a) => [a[0], a[1], a[2]],
  };

  // Rodrigues rotation of point P around line through O along unit axis u by angle rad
  function rotateAroundAxis(P, O, u, rad) {
    const r = V.sub(P, O);
    const c = Math.cos(rad);
    const s = Math.sin(rad);
    const uxR = V.cross(u, r);
    const uDotR = V.dot(u, r);
    return [
      O[0] + r[0] * c + uxR[0] * s + u[0] * uDotR * (1 - c),
      O[1] + r[1] * c + uxR[1] * s + u[1] * uDotR * (1 - c),
      O[2] + r[2] * c + uxR[2] * s + u[2] * uDotR * (1 - c),
    ];
  }

  // Exact 3-sphere intersection (trilateration)
  // Returns { ok, solutions: [p1, p2], minGap, err } picking branch later
  function intersect3Spheres(p1, r1, p2, r2, p3, r3) {
    const p21 = V.sub(p2, p1);
    const d = V.len(p21);
    if (d < 1e-9) return { ok: false, reason: 'Coincident sphere centers (p1, p2)' };
    const ex = V.scale(p21, 1 / d);
    const p31 = V.sub(p3, p1);
    const i = V.dot(ex, p31);
    const temp = V.sub(p31, V.scale(ex, i));
    const j = V.len(temp);
    if (j < 1e-9) return { ok: false, reason: 'Collinear pivot/joint points' };
    const ey = V.scale(temp, 1 / j);
    const ez = V.cross(ex, ey);

    const x = (r1 * r1 - r2 * r2 + d * d) / (2 * d);
    const y = (r1 * r1 - r3 * r3 + i * i + j * j) / (2 * j) - (i / j) * x;
    const zSq = r1 * r1 - x * x - y * y;

    if (zSq < -1e-6) {
      return { ok: false, reason: 'Linkage bind / reach limit exceeded', zSq };
    }
    const z = zSq > 0 ? Math.sqrt(zSq) : 0;
    const base = V.add(p1, V.add(V.scale(ex, x), V.scale(ey, y)));
    const off = V.scale(ez, z);
    return {
      ok: true,
      solutions: [V.add(base, off), V.sub(base, off)],
      zSq,
    };
  }

  // Pick closest solution to reference point
  function pickClosest(solutions, ref) {
    if (!solutions || solutions.length === 0) return null;
    if (solutions.length === 1) return solutions[0];
    return V.dist(solutions[0], ref) <= V.dist(solutions[1], ref) ? solutions[0] : solutions[1];
  }

  // 2D line intersection: line through a1->a2 and b1->b2
  // Returns [x, y] or null if nearly parallel
  function intersectLines2D(a1, a2, b1, b2) {
    const dax = a2[0] - a1[0];
    const day = a2[1] - a1[1];
    const dbx = b2[0] - b1[0];
    const dby = b2[1] - b1[1];
    const denom = dax * dby - day * dbx;
    if (Math.abs(denom) < 1e-8) return null;
    const t = ((b1[0] - a1[0]) * dby - (b1[1] - a1[1]) * dbx) / denom;
    return [a1[0] + t * dax, a1[1] + t * day];
  }

  // Build effective 2D Instant Center line of an A-arm (defined by pivot F, R and ball joint B)
  // For any A-arm, the plane through F, R, B intersects the Y-Z plane (at X = xRef) in a line passing through B's projection
  // or more accurately, the intersection of the arm plane with the plane X = xRef!
  function armPlaneLineAtX(F, R, B, xRef, view) {
    // view = 'front' => plane X = xRef, returns [[Y, Z], [Y2, Z2]]
    // view = 'side'  => plane Y = xRef, returns [[X, Z], [X2, Z2]]
    const n = V.cross(V.sub(R, F), V.sub(B, F));
    const nLen = V.len(n);
    if (nLen < 1e-8) return null;
    // Plane equation: n . (P - B) = 0
    if (view === 'front') {
      // Fix X = xRef => n1*Y + n2*Z = n.B - n0*xRef
      const c = V.dot(n, B) - n[0] * xRef;
      const ny = n[1], nz = n[2];
      if (Math.hypot(ny, nz) < 1e-8) return null;
      // Pick two points on line
      if (Math.abs(nz) >= Math.abs(ny)) {
        const y1 = 0, z1 = (c - ny * y1) / nz;
        const y2 = 1000, z2 = (c - ny * y2) / nz;
        return [[y1, z1], [y2, z2]];
      } else {
        const z1 = 0, y1 = (c - nz * z1) / ny;
        const z2 = 1000, y2 = (c - nz * z2) / ny;
        return [[y1, z1], [y2, z2]];
      }
    } else {
      // Fix Y = xRef => n0*X + n2*Z = n.B - n1*xRef
      const c = V.dot(n, B) - n[1] * xRef;
      const nx = n[0], nz = n[2];
      if (Math.hypot(nx, nz) < 1e-8) return null;
      if (Math.abs(nz) >= Math.abs(nx)) {
        const x1 = -1000, z1 = (c - nx * x1) / nz;
        const x2 = 1000, z2 = (c - nx * x2) / nz;
        return [[x1, z1], [x2, z2]];
      } else {
        const z1 = 0, x1 = (c - nz * z1) / nx;
        const z2 = 1000, x2 = (c - nz * z2) / nx;
        return [[x1, z1], [x2, z2]];
      }
    }
  }

  // Orthonormal frame attached to rigid upright defined by 3 non-collinear points (o, a, b)
  function makeRigidFrame(o, a, b) {
    const e1 = V.norm(V.sub(a, o));
    const v2 = V.sub(b, o);
    const proj = V.scale(e1, V.dot(v2, e1));
    const e2Raw = V.sub(v2, proj);
    const e2 = V.norm(e2Raw);
    if (V.len(e1) < 0.5 || V.len(e2) < 0.5) return null;
    const e3 = V.cross(e1, e2);
    return { o: V.clone(o), e1, e2, e3 };
  }

  function toLocal(frame, p) {
    const d = V.sub(p, frame.o);
    return [V.dot(d, frame.e1), V.dot(d, frame.e2), V.dot(d, frame.e3)];
  }

  function toWorld(frame, local) {
    return V.add(
      frame.o,
      V.add(
        V.scale(frame.e1, local[0]),
        V.add(V.scale(frame.e2, local[1]), V.scale(frame.e3, local[2]))
      )
    );
  }

  function dirToLocal(frame, d) {
    return [V.dot(d, frame.e1), V.dot(d, frame.e2), V.dot(d, frame.e3)];
  }

  function dirToWorld(frame, local) {
    return V.add(
      V.scale(frame.e1, local[0]),
      V.add(V.scale(frame.e2, local[1]), V.scale(frame.e3, local[2]))
    );
  }

  const DEG = 180 / Math.PI;
  const RAD = Math.PI / 180;

  // Build static wheel spin axis (pointing outboard, +Y) from static camber & toe
  // Camber negative => top of wheel leans inboard (-Y) => outward normal tilts UP (+Z)
  // Toe-in positive => front of wheel (-X) points inboard (-Y) => outward normal tilts slightly FORWARD (-X)
  function staticWheelAxis(camberDeg, toeDeg) {
    const c = camberDeg * RAD;
    const t = toeDeg * RAD;
    // Start with [0, 1, 0]
    // Rotate camber around X: y = cos(c), z = -sin(c) (neg camber tilts axis +Z so top of tire goes -Y)
    // Rotate toe around Z: x = -sin(t)*y_c, y = cos(t)*y_c
    const y0 = Math.cos(c);
    const z0 = -Math.sin(c);
    return V.norm([-Math.sin(t) * y0, Math.cos(t) * y0, z0]);
  }

  // Extract camber (deg) & toe (deg) from wheel spin axis (outboard +Y)
  function wheelAnglesFromAxis(w) {
    const u = V.norm(w);
    // Negative camber = top of tire leans inboard => u.z > 0
    const camberDeg = -Math.asin(Math.max(-1, Math.min(1, u[2]))) * DEG;
    // Positive toe-in = front (-X) points inboard (-Y) => u.x < 0
    const toeDeg = Math.atan2(-u[0], u[1]) * DEG;
    return { camberDeg, toeDeg };
  }

  // Extract kingpin KPI (deg), Caster (deg), Scrub Radius (mm), Mechanical Trail (mm)
  // Kingpin axis vector k = UBJ - LBJ (pointing upward)
  function kingpinMetrics(lbj, ubj, cp) {
    const k = V.sub(ubj, lbj);
    if (Math.abs(k[2]) < 1e-6) {
      return { kpiDeg: NaN, casterDeg: NaN, scrubMm: NaN, trailMm: NaN, groundPt: null };
    }
    // KPI (SAI): front view angle (in Y-Z plane), positive when top (UBJ) is inboard (-Y) of LBJ
    const kpiDeg = Math.atan2(-(ubj[1] - lbj[1]), ubj[2] - lbj[2]) * DEG;
    // Caster: side view angle (in X-Z plane), positive when top (UBJ) is rearward (+X) of LBJ
    const casterDeg = Math.atan2(ubj[0] - lbj[0], ubj[2] - lbj[2]) * DEG;
    // Ground intercept (Z = 0)
    const t = -lbj[2] / k[2];
    const groundPt = [lbj[0] + t * k[0], lbj[1] + t * k[1], 0];
    // Scrub radius: positive when kingpin hits ground INBOARD of contact patch center
    const scrubMm = cp[1] - groundPt[1];
    // Mechanical trail: positive when kingpin hits ground AHEAD (-X) of contact patch center
    const trailMm = cp[0] - groundPt[0];
    return { kpiDeg, casterDeg, scrubMm, trailMm, groundPt };
  }

  // Compute wheel contact patch from wheel center, outward wheel axis, and tire radius
  function computeContactPatch(wc, wAxis, wheelRadius) {
    // Ground plane normal is Z = [0, 0, 1]
    // Radial direction down inside the wheel plane: perpendicular to wAxis, pointing maximally -Z
    const w = V.norm(wAxis);
    const down = [0, 0, -1];
    const proj = V.scale(w, V.dot(down, w));
    const rDir = V.norm(V.sub(down, proj));
    if (V.len(rDir) < 0.5) return [wc[0], wc[1], 0];
    return V.add(wc, V.scale(rDir, wheelRadius));
  }

  // Exact circle-sphere intersection for MacPherson strut
  // Circle lies in plane with center C, unit normal n, radius R.
  // Sphere has center S, radius rS.
  // Finds points P on circle with |P - S| = rS.
  function intersectCircleSphere(C, n, R, S, rS) {
    const sc = V.sub(S, C);
    const h = V.dot(sc, n); // signed distance from plane to S
    const rPlaneSq = rS * rS - h * h;
    if (rPlaneSq < -1e-6) return { ok: false, reason: 'Tie rod cannot reach strut plane (bind)' };
    const rPlane = rPlaneSq > 0 ? Math.sqrt(rPlaneSq) : 0;
    const Sproj = V.sub(S, V.scale(n, h));
    const dVec = V.sub(Sproj, C);
    const d = V.len(dVec);
    if (d < 1e-8) return { ok: false, reason: 'Degenerate tie rod geometry on strut' };
    if (d > R + rPlane + 1e-6 || d < Math.abs(R - rPlane) - 1e-6) {
      return { ok: false, reason: 'Tie rod length exceeded during strut travel (bind)' };
    }
    const u = V.scale(dVec, 1 / d);
    const v = V.cross(n, u);
    const a = (R * R - rPlane * rPlane + d * d) / (2 * d);
    const bSq = Math.max(0, R * R - a * a);
    const b = Math.sqrt(bSq);
    const base = V.add(C, V.scale(u, a));
    const off = V.scale(v, b);
    return { ok: true, solutions: [V.add(base, off), V.sub(base, off)] };
  }

  // Solve bellcrank (pushrod / pullrod) rotation around BELL_PIVOT given new PR_BOT
  function solveBellcrank(prBot, pts0, params) {
    const pivot = pts0.BELL_PIVOT;
    const pr0 = pts0.BELL_PR;
    const shkBell0 = pts0.BELL_SHK;
    const shkTop = pts0.SHK_TOP;
    if (!pivot || !pr0 || !shkBell0 || !shkTop) return null;

    // Define bellcrank rotation plane normal from (pivot, pr0, shkBell0) or fallback to [1,0,0]
    let planeN = V.cross(V.sub(pr0, pivot), V.sub(shkBell0, pivot));
    if (V.len(planeN) < 1e-4) planeN = [1, 0, 0];
    planeN = V.norm(planeN);

    const R = V.dist(pr0, pivot);
    const Lpr = V.dist(pts0.PR_BOT, pr0);
    const res = intersectCircleSphere(pivot, planeN, R, prBot, Lpr);
    if (!res.ok) return { ok: false, reason: 'Pushrod / Bellcrank bind' };
    const prNew = pickClosest(res.solutions, pr0);

    // Angle rotated from pr0 to prNew about planeN
    const v0 = V.norm(V.sub(pr0, pivot));
    const v1 = V.norm(V.sub(prNew, pivot));
    const sinA = V.dot(V.cross(v0, v1), planeN);
    const cosA = V.dot(v0, v1);
    const angle = Math.atan2(sinA, cosA);

    const shkBellNew = rotateAroundAxis(shkBell0, pivot, planeN, angle);
    const shockLen = V.dist(shkTop, shkBellNew);
    return { ok: true, BELL_PR: prNew, BELL_SHK: shkBellNew, shockLen, bellAngleDeg: angle * DEG };
  }

  // -------- Pre-Validation of Required Hardpoints --------
  function getRequiredPoints(type) {
    switch (type) {
      case 'double_wishbone':
        return ['UF', 'UR', 'UBJ', 'LF', 'LR', 'LBJ', 'TRI', 'TRO', 'SHK_TOP', 'SHK_BOT', 'WC'];
      case 'pushrod_wishbone':
        return [
          'UF', 'UR', 'UBJ', 'LF', 'LR', 'LBJ', 'TRI', 'TRO',
          'PR_BOT', 'BELL_PIVOT', 'BELL_PR', 'BELL_SHK', 'SHK_TOP', 'WC',
        ];
      case 'macpherson':
        return ['LF', 'LR', 'LBJ', 'ST', 'TRI', 'TRO', 'WC'];
      case 'trailing_arm':
        return ['AF', 'AR', 'SHK_TOP', 'SHK_BOT', 'WC'];
      default:
        return [];
    }
  }

  const POINT_LABELS = {
    UF: 'Upper Arm Front Pivot (Chassis)',
    UR: 'Upper Arm Rear Pivot (Chassis)',
    UBJ: 'Upper Ball Joint (Upright)',
    LF: 'Lower Arm Front Pivot (Chassis)',
    LR: 'Lower Arm Rear Pivot (Chassis)',
    LBJ: 'Lower Ball Joint (Upright)',
    TRI: 'Tie Rod Inner (Rack End)',
    TRO: 'Tie Rod Outer (Upright Arm)',
    ST: 'Strut Top Mount (Tower)',
    SHK_TOP: 'Shock / Coilover Top Mount (Chassis)',
    SHK_BOT: 'Shock / Coilover Bottom Mount (LCA)',
    PR_BOT: 'Pushrod / Pullrod Lower Mount (LCA)',
    BELL_PIVOT: 'Bellcrank / Rocker Pivot (Chassis)',
    BELL_PR: 'Bellcrank Pushrod Pickup',
    BELL_SHK: 'Bellcrank Shock Pickup',
    AF: 'Trailing Arm Inner Pivot',
    AR: 'Trailing Arm Outer Pivot',
    WC: 'Wheel Center (Hub)',
  };

  function validateInput(design) {
    const errors = [];
    const req = getRequiredPoints(design.type);
    if (!req.length) {
      errors.push(`Unknown suspension type: "${design.type}"`);
      return errors;
    }
    const pts = design.points || {};
    for (const k of req) {
      const p = pts[k];
      if (!Array.isArray(p) || p.length !== 3 || p.some((v) => typeof v !== 'number' || !isFinite(v))) {
        errors.push(`Missing or invalid 3D coordinates for hardpoint "${k}" (${POINT_LABELS[k] || k}).`);
      }
    }
    if (errors.length) return errors;

    if (design.type === 'double_wishbone' || design.type === 'pushrod_wishbone') {
      if (V.dist(pts.LF, pts.LR) < 10) errors.push('Lower control arm pivot axis (LF–LR) is degenerate (< 10 mm).');
      if (V.dist(pts.UF, pts.UR) < 10) errors.push('Upper control arm pivot axis (UF–UR) is degenerate (< 10 mm).');
      if (V.dist(pts.LBJ, pts.UBJ) < 30) errors.push('Upright kingpin distance (LBJ–UBJ) is too short (< 30 mm).');
      if (pts.LBJ[2] >= pts.UBJ[2]) errors.push('Inverted upright detected: LBJ Z must be below UBJ Z.');
      if (V.dist(pts.TRI, pts.TRO) < 20) errors.push('Tie rod length (TRI–TRO) is too short (< 20 mm).');
      const lcaArea = V.len(V.cross(V.sub(pts.LR, pts.LF), V.sub(pts.LBJ, pts.LF)));
      if (lcaArea < 100) errors.push('Lower control arm points (LF, LR, LBJ) are nearly collinear.');
      const ucaArea = V.len(V.cross(V.sub(pts.UR, pts.UF), V.sub(pts.UBJ, pts.UF)));
      if (ucaArea < 100) errors.push('Upper control arm points (UF, UR, UBJ) are nearly collinear.');
    } else if (design.type === 'macpherson') {
      if (V.dist(pts.LF, pts.LR) < 10) errors.push('Lower arm pivot axis (LF–LR) is degenerate (< 10 mm).');
      if (pts.LBJ[2] >= pts.ST[2]) errors.push('Inverted strut detected: LBJ Z must be below Strut Top (ST) Z.');
      if (V.dist(pts.TRI, pts.TRO) < 20) errors.push('Tie rod length (TRI–TRO) is too short (< 20 mm).');
    } else if (design.type === 'trailing_arm') {
      if (V.dist(pts.AF, pts.AR) < 10) errors.push('Trailing arm pivot axis (AF–AR) is degenerate (< 10 mm).');
    }

    const prm = design.params || {};
    if (!(prm.wheelRadius > 50)) errors.push('Wheel radius must be greater than 50 mm.');
    return errors;
  }

  // -------- Single Pose Solver at LCA angle theta (rad) --------
  function solvePose(design, theta, refs, prevState) {
    const type = design.type;
    const p0 = design.points;
    const prm = design.params;

    if (type === 'double_wishbone' || type === 'pushrod_wishbone') {
      const lbj = rotateAroundAxis(p0.LBJ, p0.LF, refs.lcaAxis, theta);
      const ubjRes = intersect3Spheres(
        p0.UF, refs.L_uf,
        p0.UR, refs.L_ur,
        lbj, refs.L_kp
      );
      if (!ubjRes.ok) return { ok: false, reason: 'Upper wishbone / upright bind: ' + ubjRes.reason };
      const ubj = pickClosest(ubjRes.solutions, prevState ? prevState.UBJ : p0.UBJ);

      const troRes = intersect3Spheres(
        p0.TRI, refs.L_tie,
        lbj, refs.L_lbj_tro,
        ubj, refs.L_ubj_tro
      );
      if (!troRes.ok) return { ok: false, reason: 'Steering tie rod bind: ' + troRes.reason };
      const tro = pickClosest(troRes.solutions, prevState ? prevState.TRO : p0.TRO);

      const frame = makeRigidFrame(lbj, ubj, tro);
      if (!frame) return { ok: false, reason: 'Degenerate upright frame' };
      const wc = toWorld(frame, refs.wcLocal);
      const wAxis = V.norm(dirToWorld(frame, refs.wAxisLocal));
      const cp = computeContactPatch(wc, wAxis, prm.wheelRadius);
      const { camberDeg, toeDeg } = wheelAnglesFromAxis(wAxis);
      const kp = kingpinMetrics(lbj, ubj, cp);

      let shkBot = null, shockLen = NaN, prBot = null, bellPr = null, bellShk = null, bellAngleDeg = 0;
      if (type === 'double_wishbone') {
        shkBot = rotateAroundAxis(p0.SHK_BOT, p0.LF, refs.lcaAxis, theta);
        shockLen = V.dist(p0.SHK_TOP, shkBot);
      } else {
        prBot = rotateAroundAxis(p0.PR_BOT, p0.LF, refs.lcaAxis, theta);
        const bc = solveBellcrank(prBot, p0, prm);
        if (!bc || !bc.ok) return { ok: false, reason: bc ? bc.reason : 'Bellcrank solver failed' };
        bellPr = bc.BELL_PR;
        bellShk = bc.BELL_SHK;
        shockLen = bc.shockLen;
        bellAngleDeg = bc.bellAngleDeg;
        shkBot = prBot;
      }

      // Front-view Instant Center & Roll Center
      const lcaLineFV = armPlaneLineAtX(p0.LF, p0.LR, lbj, wc[0], 'front');
      const ucaLineFV = armPlaneLineAtX(p0.UF, p0.UR, ubj, wc[0], 'front');
      let icFV = null, rcHeight = NaN, fvsaMm = NaN;
      if (lcaLineFV && ucaLineFV) {
        icFV = intersectLines2D(lcaLineFV[0], lcaLineFV[1], ucaLineFV[0], ucaLineFV[1]);
        if (icFV && isFinite(icFV[0]) && isFinite(icFV[1]) && Math.abs(icFV[0]) < 1e5 && Math.abs(icFV[1]) < 1e5) {
          fvsaMm = Math.abs(cp[1] - icFV[0]);
          const rcLine = intersectLines2D([cp[1], cp[2]], icFV, [0, 0], [0, 1000]);
          if (rcLine) rcHeight = rcLine[1];
        }
      }

      // Side-view Instant Center & Anti-Dive / Anti-Squat
      const lcaLineSV = armPlaneLineAtX(p0.LF, p0.LR, lbj, wc[1], 'side');
      const ucaLineSV = armPlaneLineAtX(p0.UF, p0.UR, ubj, wc[1], 'side');
      let icSV = null, svsaMm = NaN, antiPct = NaN;
      if (lcaLineSV && ucaLineSV) {
        icSV = intersectLines2D(lcaLineSV[0], lcaLineSV[1], ucaLineSV[0], ucaLineSV[1]);
        if (icSV && Math.abs(icSV[0]) < 1e6 && Math.abs(icSV[1]) < 1e6) {
          svsaMm = icSV[0] - cp[0]; // positive = IC rearward of wheel center (front anti-dive)
          if (Math.abs(svsaMm) > 10 && prm.cgHeightMm > 10 && prm.wheelbaseMm > 100) {
            const slope = (icSV[1] - cp[2]) / svsaMm;
            const brakeBias = (prm.frontBrakeBiasPct || 65) / 100;
            // Classic front anti-dive% = (tan(theta_SVSA) / (h_CG / wheelbase)) * brakeBias * 100
            antiPct = (slope / (prm.cgHeightMm / prm.wheelbaseMm)) * brakeBias * 100;
          }
        }
      }

      return {
        ok: true,
        thetaDeg: theta * DEG,
        wheelTravel: wc[2] - p0.WC[2],
        trackChange: wc[1] - p0.WC[1],
        wheelbaseChange: wc[0] - p0.WC[0],
        camberDeg,
        toeDeg,
        kpiDeg: kp.kpiDeg,
        casterDeg: kp.casterDeg,
        scrubMm: kp.scrubMm,
        trailMm: kp.trailMm,
        rcHeight,
        fvsaMm,
        svsaMm,
        antiPct,
        icFV,
        icSV,
        shockLen,
        bellAngleDeg,
        points: {
          UF: p0.UF, UR: p0.UR, UBJ: ubj,
          LF: p0.LF, LR: p0.LR, LBJ: lbj,
          TRI: p0.TRI, TRO: tro,
          SHK_TOP: p0.SHK_TOP, SHK_BOT: shkBot,
          PR_BOT: prBot, BELL_PIVOT: p0.BELL_PIVOT, BELL_PR: bellPr, BELL_SHK: bellShk,
          WC: wc, CP: cp, KP_GROUND: kp.groundPt,
        },
        wAxis,
      };
    }

    if (type === 'macpherson') {
      const lbj = rotateAroundAxis(p0.LBJ, p0.LF, refs.lcaAxis, theta);
      const strutVec = V.sub(p0.ST, lbj);
      const shockLen = V.len(strutVec);
      if (shockLen < 40) return { ok: false, reason: 'Strut fully collapsed / bind' };
      const strutUnit = V.scale(strutVec, 1 / shockLen);

      // TRO lies on circle perpendicular to strutUnit centered at C = lbj + strutUnit * troAxial
      const C = V.add(lbj, V.scale(strutUnit, refs.troAxial));
      const troRes = intersectCircleSphere(C, strutUnit, refs.troRadial, p0.TRI, refs.L_tie);
      if (!troRes.ok) return { ok: false, reason: troRes.reason };
      const tro = pickClosest(troRes.solutions, prevState ? prevState.TRO : p0.TRO);

      // Upright virtual second point along strut axis
      const virtTop = V.add(lbj, V.scale(strutUnit, refs.L_kp));
      const frame = makeRigidFrame(lbj, virtTop, tro);
      if (!frame) return { ok: false, reason: 'Degenerate strut upright frame' };
      const wc = toWorld(frame, refs.wcLocal);
      const wAxis = V.norm(dirToWorld(frame, refs.wAxisLocal));
      const cp = computeContactPatch(wc, wAxis, prm.wheelRadius);
      const { camberDeg, toeDeg } = wheelAnglesFromAxis(wAxis);
      const kp = kingpinMetrics(lbj, p0.ST, cp);

      // Front-view IC: intersection of LCA line and line perpendicular to strut passing through ST
      const lcaLineFV = armPlaneLineAtX(p0.LF, p0.LR, lbj, wc[0], 'front');
      const sY = strutUnit[1], sZ = strutUnit[2];
      // Perpendicular to (sY, sZ) is (-sZ, sY)
      const upperVirtLineFV = [
        [p0.ST[1], p0.ST[2]],
        [p0.ST[1] - sZ * 1000, p0.ST[2] + sY * 1000],
      ];
      let icFV = null, rcHeight = NaN, fvsaMm = NaN;
      if (lcaLineFV) {
        icFV = intersectLines2D(lcaLineFV[0], lcaLineFV[1], upperVirtLineFV[0], upperVirtLineFV[1]);
        if (icFV && Math.abs(icFV[0]) < 1e5 && Math.abs(icFV[1]) < 1e5) {
          fvsaMm = Math.abs(cp[1] - icFV[0]);
          const rcLine = intersectLines2D([cp[1], cp[2]], icFV, [0, 0], [0, 1000]);
          if (rcLine) rcHeight = rcLine[1];
        }
      }

      // Side-view IC (approximate using strut normal through ST)
      const lcaLineSV = armPlaneLineAtX(p0.LF, p0.LR, lbj, wc[1], 'side');
      const upperVirtLineSV = [
        [p0.ST[0], p0.ST[2]],
        [p0.ST[0] - strutUnit[0] * 1000, p0.ST[2] + strutUnit[2] * 1000],
      ];
      let icSV = null, svsaMm = NaN, antiPct = NaN;
      if (lcaLineSV) {
        icSV = intersectLines2D(lcaLineSV[0], lcaLineSV[1], upperVirtLineSV[0], upperVirtLineSV[1]);
        if (icSV && Math.abs(icSV[0]) < 1e6 && Math.abs(icSV[1]) < 1e6) {
          svsaMm = icSV[0] - cp[0];
          if (Math.abs(svsaMm) > 10 && prm.cgHeightMm > 10 && prm.wheelbaseMm > 100) {
            const slope = (icSV[1] - cp[2]) / svsaMm;
            const brakeBias = (prm.frontBrakeBiasPct || 65) / 100;
            antiPct = (slope / (prm.cgHeightMm / prm.wheelbaseMm)) * brakeBias * 100;
          }
        }
      }

      return {
        ok: true,
        thetaDeg: theta * DEG,
        wheelTravel: wc[2] - p0.WC[2],
        trackChange: wc[1] - p0.WC[1],
        wheelbaseChange: wc[0] - p0.WC[0],
        camberDeg,
        toeDeg,
        kpiDeg: kp.kpiDeg,
        casterDeg: kp.casterDeg,
        scrubMm: kp.scrubMm,
        trailMm: kp.trailMm,
        rcHeight,
        fvsaMm,
        svsaMm,
        antiPct,
        icFV,
        icSV,
        shockLen,
        bellAngleDeg: 0,
        points: {
          LF: p0.LF, LR: p0.LR, LBJ: lbj,
          ST: p0.ST, TRI: p0.TRI, TRO: tro,
          SHK_TOP: p0.ST, SHK_BOT: lbj,
          WC: wc, CP: cp, KP_GROUND: kp.groundPt,
        },
        wAxis,
      };
    }

    if (type === 'trailing_arm') {
      const wc = rotateAroundAxis(p0.WC, p0.AF, refs.armAxis, theta);
      const shkBot = rotateAroundAxis(p0.SHK_BOT, p0.AF, refs.armAxis, theta);
      const wAxis = V.norm(rotateAroundAxis(refs.wAxis0, [0, 0, 0], refs.armAxis, theta));
      const cp = computeContactPatch(wc, wAxis, prm.wheelRadius);
      const { camberDeg, toeDeg } = wheelAnglesFromAxis(wAxis);
      const shockLen = V.dist(p0.SHK_TOP, shkBot);

      // Front-view IC: intersect pivot axis with plane X = wc[0]
      let icFV = null, rcHeight = NaN, fvsaMm = NaN;
      if (Math.abs(refs.armAxis[0]) > 1e-4) {
        const tFV = (wc[0] - p0.AF[0]) / refs.armAxis[0];
        const pt = V.add(p0.AF, V.scale(refs.armAxis, tFV));
        if (Math.abs(pt[1]) < 1e5 && Math.abs(pt[2]) < 1e5) {
          icFV = [pt[1], pt[2]];
          fvsaMm = Math.abs(cp[1] - icFV[0]);
          const rcLine = intersectLines2D([cp[1], cp[2]], icFV, [0, 0], [0, 1000]);
          if (rcLine) rcHeight = rcLine[1];
        }
      }

      // Side-view IC: intersect pivot axis with plane Y = wc[1]
      let icSV = null, svsaMm = NaN, antiPct = NaN;
      if (Math.abs(refs.armAxis[1]) > 1e-4) {
        const tSV = (wc[1] - p0.AF[1]) / refs.armAxis[1];
        const pt = V.add(p0.AF, V.scale(refs.armAxis, tSV));
        if (Math.abs(pt[0]) < 1e5 && Math.abs(pt[2]) < 1e5) {
          icSV = [pt[0], pt[2]];
          svsaMm = cp[0] - icSV[0]; // forward distance for rear anti-squat
          if (Math.abs(svsaMm) > 10 && prm.cgHeightMm > 10 && prm.wheelbaseMm > 100) {
            const slope = (icSV[1] - cp[2]) / svsaMm;
            antiPct = (slope / (prm.cgHeightMm / prm.wheelbaseMm)) * 100;
          }
        }
      }

      return {
        ok: true,
        thetaDeg: theta * DEG,
        wheelTravel: wc[2] - p0.WC[2],
        trackChange: wc[1] - p0.WC[1],
        wheelbaseChange: wc[0] - p0.WC[0],
        camberDeg,
        toeDeg,
        kpiDeg: NaN,
        casterDeg: NaN,
        scrubMm: NaN,
        trailMm: NaN,
        rcHeight,
        fvsaMm,
        svsaMm,
        antiPct,
        icFV,
        icSV,
        shockLen,
        bellAngleDeg: 0,
        points: {
          AF: p0.AF, AR: p0.AR,
          SHK_TOP: p0.SHK_TOP, SHK_BOT: shkBot,
          WC: wc, CP: cp, KP_GROUND: null,
        },
        wAxis,
      };
    }

    return { ok: false, reason: 'Unsupported suspension type' };
  }

  // -------- Full Kinematic Sweep Solver --------
  function solveSuspension(design) {
    const inputErrors = validateInput(design);
    if (inputErrors.length) {
      return { ok: false, inputErrors, steps: [], summary: null, bindEvents: [] };
    }

    const type = design.type;
    const p0 = design.points;
    const prm = design.params;
    const wAxis0 = staticWheelAxis(prm.staticCamberDeg || 0, prm.staticToeDeg || 0);

    // Precompute reference rigid-body lengths & local upright frame
    const refs = { wAxis0 };
    if (type === 'double_wishbone' || type === 'pushrod_wishbone') {
      refs.lcaAxis = V.norm(V.sub(p0.LR, p0.LF));
      refs.L_uf = V.dist(p0.UF, p0.UBJ);
      refs.L_ur = V.dist(p0.UR, p0.UBJ);
      refs.L_kp = V.dist(p0.LBJ, p0.UBJ);
      refs.L_tie = V.dist(p0.TRI, p0.TRO);
      refs.L_lbj_tro = V.dist(p0.LBJ, p0.TRO);
      refs.L_ubj_tro = V.dist(p0.UBJ, p0.TRO);
      const frame0 = makeRigidFrame(p0.LBJ, p0.UBJ, p0.TRO);
      if (!frame0) {
        return {
          ok: false,
          inputErrors: ['Upright points (LBJ, UBJ, TRO) are collinear — cannot build 3D upright frame.'],
          steps: [], summary: null, bindEvents: [],
        };
      }
      refs.wcLocal = toLocal(frame0, p0.WC);
      refs.wAxisLocal = dirToLocal(frame0, wAxis0);
    } else if (type === 'macpherson') {
      refs.lcaAxis = V.norm(V.sub(p0.LR, p0.LF));
      const strut0 = V.sub(p0.ST, p0.LBJ);
      refs.L_kp = V.len(strut0);
      const sUnit0 = V.scale(strut0, 1 / refs.L_kp);
      const lbjToTro0 = V.sub(p0.TRO, p0.LBJ);
      refs.troAxial = V.dot(lbjToTro0, sUnit0);
      refs.troRadial = V.len(V.sub(lbjToTro0, V.scale(sUnit0, refs.troAxial)));
      refs.L_tie = V.dist(p0.TRI, p0.TRO);
      const virtTop0 = V.add(p0.LBJ, V.scale(sUnit0, refs.L_kp));
      const frame0 = makeRigidFrame(p0.LBJ, virtTop0, p0.TRO);
      if (!frame0) {
        return {
          ok: false,
          inputErrors: ['MacPherson upright points (LBJ, ST, TRO) are collinear.'],
          steps: [], summary: null, bindEvents: [],
        };
      }
      refs.wcLocal = toLocal(frame0, p0.WC);
      refs.wAxisLocal = dirToLocal(frame0, wAxis0);
    } else if (type === 'trailing_arm') {
      refs.armAxis = V.norm(V.sub(p0.AR, p0.AF));
    }

    // Solve static pose (theta = 0)
    const staticPose = solvePose(design, 0, refs, null);
    if (!staticPose.ok) {
      return {
        ok: false,
        inputErrors: ['Static design pose failed to solve: ' + staticPose.reason],
        steps: [], summary: null, bindEvents: [],
      };
    }

    // Determine angular sign: positive theta should move wheel UP (+Z) in jounce
    const testPos = solvePose(design, 0.005, refs, staticPose.points);
    const dirSign = testPos.ok && testPos.wheelTravel > 0 ? 1 : -1;

    // March in both directions from 0 to target jounce and -rebound
    const jounceTarget = Math.max(10, Math.abs(prm.jounceTravelMm || 75));
    const reboundTarget = Math.max(10, Math.abs(prm.reboundTravelMm || 75));
    const nPerSide = 36;
    const bindEvents = [];

    function sweepDirection(targetMm, signMm) {
      // Bisect/find theta that matches travelMm using Newton-ish stepping
      const pts = [];
      let prevTheta = 0;
      let prevPose = staticPose;
      let dTravelPrev = null;
      for (let k = 1; k <= nPerSide; k++) {
        const goal = (targetMm * k) / nPerSide * signMm;
        // Estimate next theta
        let theta = prevTheta;
        let solved = null;
        const stepGuess = dTravelPrev ? (goal - prevPose.wheelTravel) / dTravelPrev : 0.015 * dirSign * signMm;
        theta = prevTheta + stepGuess;
        let ok = false;
        for (let iter = 0; iter < 12; iter++) {
          const trial = solvePose(design, theta, refs, prevPose.points);
          if (!trial.ok) {
            // Try smaller step closer to prevTheta
            theta = prevTheta + (theta - prevTheta) * 0.5;
            if (Math.abs(theta - prevTheta) < 1e-6) {
              bindEvents.push({
                direction: signMm > 0 ? 'Jounce (Bump)' : 'Rebound (Droop)',
                atTravelMm: prevPose.wheelTravel,
                targetMm: goal,
                reason: trial.reason,
              });
              break;
            }
            continue;
          }
          const err = trial.wheelTravel - goal;
          if (Math.abs(err) < 0.02) {
            solved = trial;
            ok = true;
            break;
          }
          // Numerical derivative
          const h = 1e-4 * dirSign;
          const t2 = solvePose(design, theta + h, refs, trial.points);
          if (!t2.ok) {
            solved = trial;
            ok = Math.abs(err) < 1.5;
            break;
          }
          const slope = (t2.wheelTravel - trial.wheelTravel) / h;
          if (Math.abs(slope) < 1e-3) {
            bindEvents.push({
              direction: signMm > 0 ? 'Jounce (Bump)' : 'Rebound (Droop)',
              atTravelMm: trial.wheelTravel,
              targetMm: goal,
              reason: 'Linkage reached toggle / vertical lock-up point',
            });
            break;
          }
          const nextTheta = theta - err / slope;
          // Clamp giant jumps
          if (Math.abs(nextTheta - theta) > 0.35) {
            theta += Math.sign(nextTheta - theta) * 0.35;
          } else {
            theta = nextTheta;
          }
        }
        if (!ok || !solved) break;
        const dTheta = solved.thetaDeg - prevPose.thetaDeg;
        if (Math.abs(dTheta) > 1e-5) {
          dTravelPrev = (solved.wheelTravel - prevPose.wheelTravel) / ((dTheta) * RAD);
        }
        pts.push(solved);
        prevTheta = theta;
        prevPose = solved;
      }
      return pts;
    }

    const reboundSteps = sweepDirection(reboundTarget, -1).reverse();
    const jounceSteps = sweepDirection(jounceTarget, +1);
    const steps = [...reboundSteps, staticPose, ...jounceSteps];

    // Compute Motion Ratio (|d(shockLen)/d(wheelTravel)|), Wheel Rate, Natural Frequency, Bump Steer Rate
    const kSpring = prm.springRateNmm || 50; // N/mm
    const mSprung = prm.sprungMassKg || 300; // corner sprung mass kg

    for (let i = 0; i < steps.length; i++) {
      let dShk = 0, dWhl = 1;
      let dToe = 0, dCamber = 0;
      if (i === 0 && steps.length > 1) {
        dWhl = steps[1].wheelTravel - steps[0].wheelTravel;
        dShk = steps[1].shockLen - steps[0].shockLen;
        dToe = steps[1].toeDeg - steps[0].toeDeg;
        dCamber = steps[1].camberDeg - steps[0].camberDeg;
      } else if (i === steps.length - 1 && steps.length > 1) {
        dWhl = steps[i].wheelTravel - steps[i - 1].wheelTravel;
        dShk = steps[i].shockLen - steps[i - 1].shockLen;
        dToe = steps[i].toeDeg - steps[i - 1].toeDeg;
        dCamber = steps[i].camberDeg - steps[i - 1].camberDeg;
      } else if (steps.length > 2) {
        dWhl = steps[i + 1].wheelTravel - steps[i - 1].wheelTravel;
        dShk = steps[i + 1].shockLen - steps[i - 1].shockLen;
        dToe = steps[i + 1].toeDeg - steps[i - 1].toeDeg;
        dCamber = steps[i + 1].camberDeg - steps[i - 1].camberDeg;
      }
      const mr = Math.abs(dWhl) > 1e-6 ? Math.abs(dShk / dWhl) : NaN;
      const wheelRate = isFinite(mr) ? kSpring * mr * mr : NaN; // N/mm
      const natFreqHz = isFinite(wheelRate) && mSprung > 1
        ? (1 / (2 * Math.PI)) * Math.sqrt((wheelRate * 1000) / mSprung)
        : NaN;
      steps[i].motionRatio = mr;
      steps[i].wheelRateNmm = wheelRate;
      steps[i].natFreqHz = natFreqHz;
      steps[i].bumpSteerDegPerM = Math.abs(dWhl) > 1e-6 ? (dToe / dWhl) * 1000 : NaN;
      steps[i].camberGainDegPerM = Math.abs(dWhl) > 1e-6 ? (dCamber / dWhl) * 1000 : NaN;
      steps[i].shockTravel = steps[i].shockLen - staticPose.shockLen;
    }

    // Find static index & build summary stats
    const staticIdx = reboundSteps.length;
    const st = steps[staticIdx];
    const halfTrack = Math.abs(p0.WC[1]);
    const fullTrack = halfTrack * 2;

    const validRC = steps.map((s) => s.rcHeight).filter((v) => isFinite(v));
    const validMR = steps.map((s) => s.motionRatio).filter((v) => isFinite(v));
    const validToe = steps.map((s) => s.toeDeg).filter((v) => isFinite(v));
    const validCamber = steps.map((s) => s.camberDeg).filter((v) => isFinite(v));
    const validTrack = steps.map((s) => s.trackChange).filter((v) => isFinite(v));
    const validBS = steps.map((s) => Math.abs(s.bumpSteerDegPerM)).filter((v) => isFinite(v));
    const validShk = steps.map((s) => s.shockTravel).filter((v) => isFinite(v));

    // Roll sweep (approximate single-axle opposite wheel motion for body roll ±4°)
    const rollSweep = [];
    for (let roll = -4; roll <= 4.001; roll += 0.25) {
      // Positive roll = body leans outboard (wheel in jounce on outside)
      const travelMm = halfTrack * Math.sin(roll * RAD);
      const sample = interpolateStep(steps, travelMm);
      if (sample) {
        // Camber relative to ground = camber_rel_chassis + roll
        rollSweep.push({
          rollDeg: roll,
          wheelTravelMm: travelMm,
          camberToGroundDeg: sample.camberDeg + roll,
          camberToChassisDeg: sample.camberDeg,
          rcHeight: sample.rcHeight,
          toeDeg: sample.toeDeg,
        });
      }
    }

    // Compute shock MR progression (rising rate check: MR at +40mm vs -40mm or max vs min)
    const mrJounce = jounceSteps.length ? jounceSteps[Math.min(jounceSteps.length - 1, Math.floor(jounceSteps.length * 0.7))].motionRatio : st.motionRatio;
    const mrRebound = reboundSteps.length ? reboundSteps[Math.floor(reboundSteps.length * 0.3)].motionRatio : st.motionRatio;

    const summary = {
      type,
      staticIdx,
      halfTrackMm: halfTrack,
      fullTrackMm: fullTrack,
      staticCamberDeg: st.camberDeg,
      staticToeDeg: st.toeDeg,
      staticCasterDeg: st.casterDeg,
      staticKpiDeg: st.kpiDeg,
      staticScrubMm: st.scrubMm,
      staticTrailMm: st.trailMm,
      staticRcHeightMm: st.rcHeight,
      staticFvsaMm: st.fvsaMm,
      staticSvsaMm: st.svsaMm,
      staticAntiPct: st.antiPct,
      staticShockLenMm: st.shockLen,
      staticMotionRatio: st.motionRatio,
      staticWheelRateNmm: st.wheelRateNmm,
      staticNatFreqHz: st.natFreqHz,
      camberGainDegPerM: st.camberGainDegPerM,
      bumpSteerAtStaticDegPerM: st.bumpSteerDegPerM,
      maxAbsBumpSteerDegPerM: validBS.length ? Math.max(...validBS) : NaN,
      toeRangeDeg: validToe.length ? Math.max(...validToe) - Math.min(...validToe) : NaN,
      camberMinDeg: validCamber.length ? Math.min(...validCamber) : NaN,
      camberMaxDeg: validCamber.length ? Math.max(...validCamber) : NaN,
      rcMinMm: validRC.length ? Math.min(...validRC) : NaN,
      rcMaxMm: validRC.length ? Math.max(...validRC) : NaN,
      rcMigrationMm: validRC.length ? Math.max(...validRC) - Math.min(...validRC) : NaN,
      mrMin: validMR.length ? Math.min(...validMR) : NaN,
      mrMax: validMR.length ? Math.max(...validMR) : NaN,
      mrProgression: isFinite(mrJounce) && isFinite(mrRebound) ? mrJounce - mrRebound : 0,
      trackChangeTotalMm: validTrack.length ? Math.max(...validTrack) - Math.min(...validTrack) : NaN,
      shockStrokeMm: validShk.length ? Math.max(...validShk) - Math.min(...validShk) : NaN,
      achievedJounceMm: jounceSteps.length ? jounceSteps[jounceSteps.length - 1].wheelTravel : 0,
      achievedReboundMm: reboundSteps.length ? reboundSteps[0].wheelTravel : 0,
      requestedJounceMm: jounceTarget,
      requestedReboundMm: reboundTarget,
      bindEvents,
    };

    return { ok: true, inputErrors: [], steps, staticIdx, summary, rollSweep, bindEvents };
  }

  function interpolateStep(steps, travelMm) {
    if (!steps.length) return null;
    if (travelMm <= steps[0].wheelTravel || travelMm >= steps[steps.length - 1].wheelTravel) return null;
    for (let i = 0; i < steps.length - 1; i++) {
      const a = steps[i], b = steps[i + 1];
      if (travelMm >= a.wheelTravel && travelMm <= b.wheelTravel) {
        const span = b.wheelTravel - a.wheelTravel;
        const t = span > 1e-6 ? (travelMm - a.wheelTravel) / span : 0;
        const lerp = (k) => (isFinite(a[k]) && isFinite(b[k]) ? a[k] + (b[k] - a[k]) * t : NaN);
        return {
          wheelTravel: travelMm,
          camberDeg: lerp('camberDeg'),
          toeDeg: lerp('toeDeg'),
          rcHeight: lerp('rcHeight'),
          motionRatio: lerp('motionRatio'),
          wheelRateNmm: lerp('wheelRateNmm'),
          trackChange: lerp('trackChange'),
        };
      }
    }
    return null;
  }

  SA.V = V;
  SA.POINT_LABELS = POINT_LABELS;
  SA.getRequiredPoints = getRequiredPoints;
  SA.validateInput = validateInput;
  SA.solveSuspension = solveSuspension;
})(window);
