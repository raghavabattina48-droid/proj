/* ============================================================================
 * System-Aware Suspension Advisor & Live What-If Optimizer (advisor.js)
 * Reads ALL data from the currently loaded suspension system (hardpoints,
 * vehicle params, 3D kinematic sweep, binding events, and diagnostics) to:
 *   - Find and prioritize all mistakes/errors in the system
 *   - Explain outcomes and physical causes in plain English
 *   - Run live numerical sensitivity / what-if solves to calculate EXACT fixes
 *   - Return one-click "Apply Fix" patches with Before -> After comparisons
 * ========================================================================== */
(function (global) {
  'use strict';

  const SA = (global.SuspAnalyzer = global.SuspAnalyzer || {});
  const fmt = (v, d = 2) => (isFinite(v) ? v.toFixed(d) : 'N/A');

  function clone(o) {
    return JSON.parse(JSON.stringify(o));
  }

  function evalDesign(d) {
    const r = SA.solveSuspension(d);
    const dg = SA.analyzeDesign(d, r);
    return { result: r, diag: dg };
  }

  // -------- Live What-If Sensitivity Optimizers --------

  // Find optimal TRI.Z to minimize bump steer (toeRangeDeg)
  function optimizeBumpSteer(design, baseResult, baseDiag) {
    if (design.type === 'trailing_arm' || !design.points.TRI) return null;
    if (!baseResult || !baseResult.ok) return null;
    const origZ = design.points.TRI[2];
    const origSpan = baseResult.summary.toeRangeDeg;
    const origBS = Math.abs(baseResult.summary.bumpSteerAtStaticDegPerM);
    if (!isFinite(origSpan)) return null;

    let bestZ = origZ;
    let bestSpan = origSpan;
    let bestScore = baseDiag.score;
    let bestRes = baseResult;

    // Coarse search (-100 to +100 mm)
    for (let dz = -100; dz <= 100; dz += 5) {
      const test = clone(design);
      test.points.TRI[2] = +(origZ + dz).toFixed(2);
      const { result, diag } = evalDesign(test);
      if (!result.ok || result.bindEvents.length > 0) continue;
      const sp = result.summary.toeRangeDeg;
      if (isFinite(sp) && sp < bestSpan - 0.002) {
        bestSpan = sp;
        bestZ = test.points.TRI[2];
        bestScore = diag.score;
        bestRes = result;
      }
    }
    // Fine search (±6 mm in 0.5 mm steps)
    const coarseZ = bestZ;
    for (let dz = -6; dz <= 6; dz += 0.5) {
      const test = clone(design);
      test.points.TRI[2] = +(coarseZ + dz).toFixed(2);
      const { result, diag } = evalDesign(test);
      if (!result.ok || result.bindEvents.length > 0) continue;
      const sp = result.summary.toeRangeDeg;
      if (isFinite(sp) && sp < bestSpan - 0.001) {
        bestSpan = sp;
        bestZ = test.points.TRI[2];
        bestScore = diag.score;
        bestRes = result;
      }
    }

    if (Math.abs(bestZ - origZ) < 0.5 || bestSpan >= origSpan * 0.85) return null;
    return {
      label: `Apply: Set TRI Z = ${bestZ.toFixed(1)} mm`,
      summary: `Move TRI Z from ${origZ.toFixed(1)} → ${bestZ.toFixed(1)} mm (${bestZ - origZ >= 0 ? '+' : ''}${(bestZ - origZ).toFixed(1)} mm). Bump steer span drops from ${origSpan.toFixed(2)}° → ${bestSpan.toFixed(2)}° (static ${fmt(origBS, 2)} → ${fmt(bestRes.summary.bumpSteerAtStaticDegPerM, 2)} °/m).`,
      scoreDelta: `${baseDiag.score} → ${bestScore}`,
      patch: { points: { TRI: [design.points.TRI[0], design.points.TRI[1], bestZ] } },
    };
  }

  // Fix negative or extreme caster by moving UBJ.X (or ST.X for MacPherson)
  function optimizeCaster(design, baseResult, baseDiag) {
    if (design.type === 'trailing_arm' || !baseResult || !baseResult.ok) return null;
    const isMac = design.type === 'macpherson';
    const topKey = isMac ? 'ST' : 'UBJ';
    const top = design.points[topKey];
    const lbj = design.points.LBJ;
    if (!top || !lbj) return null;
    const cur = baseResult.summary.staticCasterDeg;
    if (!isFinite(cur) || (cur >= 3.0 && cur <= 9.5)) return null;

    const targetDeg = 6.0;
    const dz = top[2] - lbj[2];
    const newX = +(lbj[0] + dz * Math.tan((targetDeg * Math.PI) / 180)).toFixed(1);
    const test = clone(design);
    test.points[topKey][0] = newX;
    const { result, diag } = evalDesign(test);
    if (!result.ok) return null;

    return {
      label: `Apply: Set ${topKey} X = ${newX.toFixed(1)} mm`,
      summary: `Move ${topKey} X from ${top[0].toFixed(1)} → ${newX.toFixed(1)} mm to shift caster from ${cur.toFixed(2)}° → ${result.summary.staticCasterDeg.toFixed(2)}° (stable self-centering range).`,
      scoreDelta: `${baseDiag.score} → ${diag.score}`,
      patch: { points: { [topKey]: [newX, top[1], top[2]] } },
    };
  }

  // Fix excessive scrub radius by shifting LBJ & UBJ outboard/inboard slightly
  function optimizeScrub(design, baseResult, baseDiag) {
    if (design.type === 'trailing_arm' || !baseResult || !baseResult.ok) return null;
    const scrub = baseResult.summary.staticScrubMm;
    if (!isFinite(scrub) || Math.abs(scrub) <= 45) return null;
    const targetScrub = scrub > 0 ? 20 : -5;
    const shift = scrub - targetScrub;
    const test = clone(design);
    const patchPts = {};
    if (test.points.LBJ) {
      test.points.LBJ[1] = +(test.points.LBJ[1] + shift).toFixed(1);
      patchPts.LBJ = [...test.points.LBJ];
    }
    if (test.points.UBJ) {
      test.points.UBJ[1] = +(test.points.UBJ[1] + shift * 0.8).toFixed(1);
      patchPts.UBJ = [...test.points.UBJ];
    }
    if (test.points.TRO) {
      test.points.TRO[1] = +(test.points.TRO[1] + shift * 0.9).toFixed(1);
      patchPts.TRO = [...test.points.TRO];
    }
    const { result, diag } = evalDesign(test);
    if (!result.ok) return null;
    return {
      label: `Apply: Reduce Scrub to ~${targetScrub} mm`,
      summary: `Shift LBJ/UBJ/TRO laterally by ~${shift >= 0 ? '+' : ''}${shift.toFixed(1)} mm to bring scrub radius from ${scrub.toFixed(1)} → ${result.summary.staticScrubMm.toFixed(1)} mm.`,
      scoreDelta: `${baseDiag.score} → ${diag.score}`,
      patch: { points: patchPts },
    };
  }

  // Fix low motion ratio (direct coilover double wishbone)
  function optimizeMotionRatio(design, baseResult, baseDiag) {
    if (design.type !== 'double_wishbone' || !design.points.SHK_BOT || !design.points.LBJ || !design.points.LF || !design.points.LR) {
      return null;
    }
    if (!baseResult || !baseResult.ok) return null;
    const mr = baseResult.summary.staticMotionRatio;
    if (!isFinite(mr) || mr >= 0.58) return null;

    const innerY = (design.points.LF[1] + design.points.LR[1]) / 2;
    const innerZ = (design.points.LF[2] + design.points.LR[2]) / 2;
    const t = 0.72; // 72% out along LCA
    const newY = +(innerY + (design.points.LBJ[1] - innerY) * t).toFixed(1);
    const newZ = +(innerZ + (design.points.LBJ[2] - innerZ) * t).toFixed(1);
    const test = clone(design);
    test.points.SHK_BOT[1] = newY;
    test.points.SHK_BOT[2] = newZ;
    const { result, diag } = evalDesign(test);
    if (!result.ok) return null;
    return {
      label: `Apply: Move SHK_BOT Outboard`,
      summary: `Move SHK_BOT Y/Z to (${newY}, ${newZ}) mm (~72% along LCA). Motion ratio improves from ${mr.toFixed(3)} → ${result.summary.staticMotionRatio.toFixed(3)} (wheel rate ${fmt(baseResult.summary.staticWheelRateNmm, 1)} → ${fmt(result.summary.staticWheelRateNmm, 1)} N/mm).`,
      scoreDelta: `${baseDiag.score} → ${diag.score}`,
      patch: { points: { SHK_BOT: [design.points.SHK_BOT[0], newY, newZ] } },
    };
  }

  // Recommend spring rate for target natural frequency (Hz)
  function optimizeSpringRate(design, baseResult, baseDiag, targetHz) {
    if (!baseResult || !baseResult.ok) return null;
    const mr = baseResult.summary.staticMotionRatio;
    const m = design.params.sprungMassKg || 300;
    if (!isFinite(mr) || mr < 0.1 || m <= 1) return null;
    // Choose sensible default targetHz if not specified
    if (!targetHz) {
      targetHz = m < 120 ? 2.6 : 1.45;
    }
    const reqWheelRateNmm = (Math.pow(2 * Math.PI * targetHz, 2) * m) / 1000;
    const reqSpringRateNmm = Math.max(5, +(reqWheelRateNmm / (mr * mr)).toFixed(1));
    const curK = design.params.springRateNmm || 50;
    const curHz = baseResult.summary.staticNatFreqHz;
    if (Math.abs(reqSpringRateNmm - curK) < 1) return null;
    const test = clone(design);
    test.params.springRateNmm = reqSpringRateNmm;
    const { diag } = evalDesign(test);
    return {
      label: `Apply: Set Spring Rate = ${reqSpringRateNmm} N/mm`,
      summary: `Change spring rate from ${curK} → ${reqSpringRateNmm} N/mm to tune natural ride frequency from ${fmt(curHz, 2)} → ${targetHz.toFixed(2)} Hz (wheel rate ${reqWheelRateNmm.toFixed(1)} N/mm at MR ${mr.toFixed(3)}).`,
      scoreDelta: `${baseDiag.score} → ${diag.score}`,
      patch: { params: { springRateNmm: reqSpringRateNmm } },
    };
  }

  // Compute all applicable auto-fixes for current system
  function computeAllFixes(design, result, diag) {
    const fixes = [];
    const bsFix = optimizeBumpSteer(design, result, diag);
    if (bsFix) fixes.push({ tag: 'Bump Steer', ...bsFix });
    const casFix = optimizeCaster(design, result, diag);
    if (casFix) fixes.push({ tag: 'Caster', ...casFix });
    const scrubFix = optimizeScrub(design, result, diag);
    if (scrubFix) fixes.push({ tag: 'Scrub Radius', ...scrubFix });
    const mrFix = optimizeMotionRatio(design, result, diag);
    if (mrFix) fixes.push({ tag: 'Motion Ratio', ...mrFix });
    // Spring rate fix if outside comfortable band
    if (result && result.ok && (result.summary.staticNatFreqHz < 0.9 || result.summary.staticNatFreqHz > 4.0)) {
      const spFix = optimizeSpringRate(design, result, diag);
      if (spFix) fixes.push({ tag: 'Ride Freq', ...spFix });
    }
    return fixes;
  }

  // -------- Main Natural-Language Query Engine --------
  function askAdvisor(rawQuery, design, result, diag) {
    const q = String(rawQuery || '').trim();
    const ql = q.toLowerCase();

    if (!q) {
      return askAdvisor('find all mistakes and give suggestions', design, result, diag);
    }

    const s = result && result.ok ? result.summary : null;
    const p = design.points || {};
    const prm = design.params || {};
    const findings = diag.findings || [];
    const crits = findings.filter((f) => f.severity === 'critical');
    const warns = findings.filter((f) => f.severity === 'warning');
    const passes = findings.filter((f) => f.severity === 'pass');

    // Helper: check if user asked about a specific hardpoint code (e.g. "UBJ", "TRI", "SHK_BOT")
    const mentionedPts = Object.keys(SA.POINT_LABELS).filter((code) => {
      const re = new RegExp(`\\b${code.toLowerCase()}\\b`);
      return re.test(ql) && p[code];
    });

    // 1. Specific Hardpoint Question
    if (mentionedPts.length > 0 && !/(all mistake|everything|full report|summary)/.test(ql)) {
      const blocks = mentionedPts.map((k) => {
        const pt = p[k];
        const info = describeHardpointRole(k, design, s);
        return `• **${k}** (${SA.POINT_LABELS[k] || k}): \`X=${pt[0].toFixed(1)}, Y=${pt[1].toFixed(1)}, Z=${pt[2].toFixed(1)} mm\`\n  ${info}`;
      });
      const actions = [];
      if (mentionedPts.includes('TRI')) {
        const f = optimizeBumpSteer(design, result, diag);
        if (f) actions.push(f);
      }
      if (mentionedPts.includes('UBJ') || mentionedPts.includes('ST')) {
        const f = optimizeCaster(design, result, diag);
        if (f) actions.push(f);
      }
      if (mentionedPts.includes('SHK_BOT')) {
        const f = optimizeMotionRatio(design, result, diag);
        if (f) actions.push(f);
      }
      return {
        title: `Hardpoint Inspection: ${mentionedPts.join(', ')}`,
        body: blocks.join('\n\n'),
        mistakes: crits.slice(0, 2).map((c) => c.title),
        suggestions: actions.map((a) => a.summary),
        actions,
      };
    }

    // 2. Bump Steer / Toe
    if (/bump\s*steer|\btoe\b|dart|wand|rack|tie\s*rod/.test(ql)) {
      const fix = optimizeBumpSteer(design, result, diag);
      const bsFinding = findings.find((f) => /bump steer/i.test(f.title));
      const body = !s
        ? 'Solver could not run—fix geometry input errors first.'
        : design.type === 'trailing_arm'
          ? `Your trailing arm has toe span **${fmt(s.toeRangeDeg, 2)}°** across travel (no steering rack / tie rod on this rear axle).`
          : `**Static Bump Steer:** \`${fmt(s.bumpSteerAtStaticDegPerM, 2)} °/m\`\n**Peak Slope:** \`${fmt(s.maxAbsBumpSteerDegPerM, 2)} °/m\`\n**Total Toe Span:** \`${fmt(s.toeRangeDeg, 2)}°\` over \`${fmt(s.achievedReboundMm, 0)} to +${fmt(s.achievedJounceMm, 0)} mm\` travel.\n**Status:** ${bsFinding ? `${bsFinding.severity.toUpperCase()} — ${bsFinding.explanation}` : 'OK'}`;
      return {
        title: 'Bump Steer & Steering Geometry Analysis',
        body,
        mistakes: bsFinding && bsFinding.severity !== 'pass' ? [bsFinding.title + ': ' + bsFinding.cause] : [],
        suggestions: fix ? [fix.summary] : bsFinding && bsFinding.severity !== 'pass' ? [bsFinding.fix] : ['Your bump steer is already well-tuned (< 0.25° span target).'],
        actions: fix ? [fix] : [],
      };
    }

    // 3. Caster / KPI / Scrub / Trail
    if (/caster|kpi|sai|scrub|trail|steering\s*feel|self.?center|kickback/.test(ql)) {
      const actions = [];
      const cFix = optimizeCaster(design, result, diag);
      const scFix = optimizeScrub(design, result, diag);
      if (cFix) actions.push(cFix);
      if (scFix) actions.push(scFix);
      const kpFindings = findings.filter((f) => /caster|kpi|scrub/i.test(f.title));
      return {
        title: 'Kingpin, Caster, KPI & Scrub Radius Check',
        body: s
          ? `• **Caster:** \`${fmt(s.staticCasterDeg, 2)}°\` (Target: +3° to +9°)\n• **Mechanical Trail:** \`${fmt(s.staticTrailMm, 1)} mm\`\n• **KPI / SAI:** \`${fmt(s.staticKpiDeg, 2)}°\` (Target: +4° to +14°)\n• **Scrub Radius:** \`${fmt(s.staticScrubMm, 1)} mm\` (Target: -15 to +35 mm)`
          : 'Fix input errors first to compute kingpin metrics.',
        mistakes: kpFindings.filter((f) => f.severity !== 'pass').map((f) => `${f.title} (${f.metric})`),
        suggestions: actions.length ? actions.map((a) => a.summary) : ['Kingpin steering geometry is inside healthy limits.'],
        actions,
      };
    }

    // 4. Camber / Grip / Tire Wear
    if (/camber|grip|contact\s*patch|tire\s*wear|understeer|oversteer|corner/.test(ql)) {
      const camFindings = findings.filter((f) => f.category === 'camber');
      const actions = [];
      if (design.type === 'double_wishbone' || design.type === 'pushrod_wishbone') {
        if (s && s.camberGainDegPerM > -8) {
          const test = clone(design);
          const ufz = test.points.UF[2] - 20;
          const urz = test.points.UR[2] - 20;
          test.points.UF[2] = ufz;
          test.points.UR[2] = urz;
          const ev = evalDesign(test);
          if (ev.result.ok && ev.result.summary.camberGainDegPerM < s.camberGainDegPerM) {
            actions.push({
              label: `Apply: Lower UF/UR Z by 20 mm`,
              summary: `Lowering UF/UR Z by 20 mm tilts the upper arm inward-downward, improving camber gain from ${fmt(s.camberGainDegPerM, 1)} → ${fmt(ev.result.summary.camberGainDegPerM, 1)} °/m.`,
              scoreDelta: `${diag.score} → ${ev.diag.score}`,
              patch: { points: { UF: test.points.UF, UR: test.points.UR } },
            });
          }
        }
      }
      return {
        title: 'Camber Gain & Cornering Grip Analysis',
        body: s
          ? `• **Static Camber:** \`${fmt(s.staticCamberDeg, 2)}°\`\n• **Camber Gain (at static):** \`${fmt(s.camberGainDegPerM, 1)} °/m\` (Target: -10 to -40 °/m)\n• **Full-Travel Range:** \`${fmt(s.camberMinDeg, 2)}° to ${fmt(s.camberMaxDeg, 2)}°\`\n• **FVSA Length:** \`${fmt(s.staticFvsaMm, 0)} mm\``
          : 'Fix input errors first to compute camber gain.',
        mistakes: camFindings.filter((f) => f.severity !== 'pass').map((f) => `${f.title}: ${f.explanation}`),
        suggestions: camFindings.filter((f) => f.severity !== 'pass').map((f) => f.fix).length
          ? camFindings.filter((f) => f.severity !== 'pass').map((f) => f.fix)
          : ['Camber gain is well-balanced—tire contact patch stays planted during roll.'],
        actions,
      };
    }

    // 5. Roll Center / Body Roll / Jacking
    if (/roll\s*center|\brc\b|body\s*roll|jack|instant\s*center|fvsa|anti.?dive|anti.?squat/.test(ql)) {
      const rcFindings = findings.filter((f) => f.category === 'rollCenter');
      const arm = s ? (prm.cgHeightMm || 400) - s.staticRcHeightMm : NaN;
      return {
        title: 'Roll Center, Body Roll & Anti-Geometry',
        body: s
          ? `• **Static Roll Center Height:** \`${fmt(s.staticRcHeightMm, 1)} mm\` (CG: \`${fmt(prm.cgHeightMm, 0)} mm\`)\n• **Roll Moment Arm (CG − RC):** \`${fmt(arm, 1)} mm\`\n• **RC Migration:** \`${fmt(s.rcMigrationMm, 1)} mm\` across travel (\`${fmt(s.rcMinMm, 1)} to ${fmt(s.rcMaxMm, 1)} mm\`)\n• **Anti-Dive / Anti-Squat:** \`${fmt(s.staticAntiPct, 1)}%\` (SVSA: \`${fmt(s.staticSvsaMm, 0)} mm\`)`
          : 'Fix input errors first to compute Roll Center.',
        mistakes: rcFindings.filter((f) => f.severity !== 'pass').map((f) => `${f.title} (${f.metric})`),
        suggestions: rcFindings.filter((f) => f.severity !== 'pass').map((f) => f.fix).length
          ? rcFindings.filter((f) => f.severity !== 'pass').map((f) => f.fix)
          : ['Roll center height and migration are well-balanced relative to CG height.'],
        actions: [],
      };
    }

    // 6. Spring Rate / Motion Ratio / Ride Frequency / Comfort / Stiff / Soft
    if (/spring|motion\s*ratio|\bmr\b|wheel\s*rate|freq|hz|stiff|soft|comfort|shock|damper|coil|fsae|track|street/.test(ql)) {
      let targetHz = null;
      if (/street|comfort|daily|soft/.test(ql)) targetHz = 1.35;
      else if (/track|race|circuit/.test(ql)) targetHz = 2.25;
      else if (/fsae|formula|aero|stiff/.test(ql)) targetHz = 2.95;

      const actions = [];
      const mrFix = optimizeMotionRatio(design, result, diag);
      if (mrFix) actions.push(mrFix);
      const spFix = optimizeSpringRate(design, result, diag, targetHz);
      if (spFix) actions.push(spFix);

      const sdFindings = findings.filter((f) => f.category === 'springDamper');
      const goalNote = targetHz ? `\n• **Target Applied:** \`${targetHz.toFixed(2)} Hz\` (${/street|comfort|daily|soft/.test(ql) ? 'Street' : /track|race/.test(ql) ? 'Track' : 'FSAE / Formula'})` : '';
      return {
        title: 'Motion Ratio, Wheel Rate & Spring Tuning',
        body: s
          ? `• **Motion Ratio:** \`${fmt(s.staticMotionRatio, 3)}\` (ΔMR: \`${fmt(s.mrProgression, 3)}\` ${s.mrProgression >= 0 ? 'rising-rate ✓' : 'regressive ⚠'})\n• **Spring Rate:** \`${prm.springRateNmm} N/mm\` → **Wheel Rate:** \`${fmt(s.staticWheelRateNmm, 1)} N/mm\`\n• **Natural Ride Frequency:** \`${fmt(s.staticNatFreqHz, 2)} Hz\` (Corner mass: \`${prm.sprungMassKg} kg\`)\n• **Shock Stroke Used:** \`${fmt(s.shockStrokeMm, 1)} mm\` (Static length: \`${fmt(s.staticShockLenMm, 1)} mm\`)${goalNote}`
          : 'Fix input errors first to evaluate spring & damper ratios.',
        mistakes: sdFindings.filter((f) => f.severity !== 'pass').map((f) => `${f.title} (${f.metric})`),
        suggestions: actions.length ? actions.map((a) => a.summary) : ['Your spring rate and motion ratio leverage are cleanly matched.'],
        actions,
      };
    }

    // 7. Binding / Travel / Lock-up
    if (/bind|lock|travel|droop|jounce|rebound|toggle|hit/.test(ql)) {
      const binds = (result && result.bindEvents) || [];
      return {
        title: 'Travel Clearance & Linkage Binding Check',
        body: s
          ? `• **Requested Travel:** \`-${s.requestedReboundMm} mm\` to \`+${s.requestedJounceMm} mm\`\n• **Achieved Travel:** \`${fmt(s.achievedReboundMm, 1)} mm\` to \`+${fmt(s.achievedJounceMm, 1)} mm\`\n• **Binding Events:** \`${binds.length}\``
          : 'System failed static assembly check — verify hardpoints are not inverted or collinear.',
        mistakes: binds.map((b) => `Binding in ${b.direction} at ${fmt(b.atTravelMm, 1)} mm: ${b.reason}`),
        suggestions: binds.length
          ? ['Lengthen control arms or tie rod, avoid steep near-vertical arm angles, or reduce requested jounce/rebound travel.']
          : ['No kinematic binding anywhere inside your requested suspension travel!'],
        actions: [],
      };
    }

    // 8. Default / Comprehensive System Audit ("find mistakes", "suggestions", "summary", "how is my system")
    const allFixes = computeAllFixes(design, result, diag);
    const worstCat = Object.entries(diag.subScores).sort((a, b) => a[1] - b[1])[0];
    const catNames = { geometry: 'Geometry', camber: 'Camber Gain', steering: 'Steering / Bump Steer', rollCenter: 'Roll Center', springDamper: 'Spring & MR' };

    const mistakeList = [...crits, ...warns].map(
      (f) => `[${f.severity.toUpperCase()}] ${f.title} — ${f.metric}`
    );
    const suggestionList = allFixes.length
      ? allFixes.map((fx) => `${fx.tag}: ${fx.summary}`)
      : [...crits, ...warns].map((f) => `${f.title}: ${f.fix}`);

    return {
      title: `Full System Audit — ${design.name || 'Current Design'} (${diag.score}/100)`,
      body: `**Grade:** ${diag.grade}  |  **${crits.length} Critical**, **${warns.length} Warnings**, **${passes.length} Passing**\n**Weakest Area:** ${catNames[worstCat[0]] || worstCat[0]} (\`${Math.round(worstCat[1])}/100\`)\n\n${diag.summaryText}`,
      mistakes: mistakeList,
      suggestions: suggestionList.length ? suggestionList : ['Excellent design! Zero critical errors or warnings detected. Next step: verify physical ball-joint angular limits, tube buckling, and bushing compliance in SolidWorks/ANSYS.'],
      actions: allFixes,
    };
  }

  function describeHardpointRole(k, design, s) {
    const roles = {
      UF: 'Upper arm front chassis pivot. Moving Z down increases negative camber gain; moving X changes side-view anti-dive.',
      UR: 'Upper arm rear chassis pivot. Works with UF to set upper arm hinge axis, camber gain, and anti-dive%.',
      UBJ: 'Upper ball joint on upright. Moving X rearward increases positive caster; moving Y inboard raises KPI and reduces scrub.',
      LF: 'Lower arm front chassis pivot. Keep near horizontal to minimize track-width change and tire scrub.',
      LR: 'Lower arm rear chassis pivot. Forms lower hinge axis with LF; affects anti-dive/squat pitch.',
      LBJ: 'Lower ball joint on upright. Moving Y outboard reduces scrub radius and raises KPI.',
      TRI: 'Inner steering tie rod (rack end). Primary bump-steer tuning point! Align vertically with the front-view Instant Center line.',
      TRO: 'Outer steering tie rod on upright steering arm. Controls steering ratio, Ackermann, and bump steer arc.',
      ST: 'MacPherson strut tower top mount. Controls caster (X), KPI/camber (Y), and upper virtual arm line.',
      SHK_TOP: 'Chassis shock top mount. Angle relative to LCA governs rising-rate Motion Ratio progression.',
      SHK_BOT: 'Lower shock mount on LCA. Moving further outboard toward LBJ raises Motion Ratio and wheel rate (MR²).',
      PR_BOT: 'Pushrod/pullrod lower pickup on LCA. Further outboard gives higher leverage and lower rod compression loads.',
      BELL_PIVOT: 'Rocker/bellcrank chassis pivot.',
      BELL_PR: 'Pushrod-to-bellcrank pickup. Changing radius tunes wheel-to-rocker ratio.',
      BELL_SHK: 'Shock-to-bellcrank pickup. Changing radius tunes rocker-to-shock Motion Ratio.',
      AF: 'Trailing arm inner pivot. Axis sweep controls rear camber gain and anti-squat.',
      AR: 'Trailing arm outer pivot. Should be forward of AF on semi-trailing arms for negative camber gain in bump.',
      WC: 'Wheel center (hub). Z equals static tire radius; Y equals half-track width.',
    };
    return roles[k] || 'Suspension hardpoint.';
  }

  SA.askAdvisor = askAdvisor;
})(window);
