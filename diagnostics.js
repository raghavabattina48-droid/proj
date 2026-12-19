/* ============================================================================
 * Automated Engineering Error Detection & Explanation Engine (diagnostics.js)
 * Evaluates suspension geometry & kinematic sweep results, flags Critical /
 * Warning / Good findings, explains physical causes, and recommends concrete
 * hardpoint modifications.
 * ========================================================================== */
(function (global) {
  'use strict';

  const SA = (global.SuspAnalyzer = global.SuspAnalyzer || {});

  function fmt(v, d = 2) {
    return isFinite(v) ? v.toFixed(d) : 'N/A';
  }

  function analyzeDesign(design, result) {
    const findings = [];
    const subScores = {
      geometry: 100,
      camber: 100,
      steering: 100,
      rollCenter: 100,
      springDamper: 100,
    };

    const addFinding = (item) => {
      findings.push(item);
      if (item.category && subScores[item.category] !== undefined && item.penalty) {
        subScores[item.category] = Math.max(0, subScores[item.category] - item.penalty);
      }
    };

    // 1. If solver itself failed on static input validation
    if (!result || !result.ok) {
      const errs = (result && result.inputErrors) || ['Unknown solver error'];
      for (const e of errs) {
        addFinding({
          severity: 'critical',
          category: 'geometry',
          penalty: 40,
          title: 'Invalid Suspension Geometry Input',
          metric: 'Solve Failed',
          target: 'All constraints satisfied',
          explanation: e,
          cause: 'One or more hardpoint coordinates are missing, collinear, inverted, or physically impossible to assemble.',
          fix: 'Review the highlighted hardpoint coordinates in the Input Editor table. Ensure LBJ is below UBJ/ST, pivot axes are separated by > 10 mm, and wheel radius is valid.',
        });
      }
      return finalize(findings, subScores, null, design);
    }

    const s = result.summary;
    const p = design.points;
    const prm = design.params;
    const type = design.type;
    const isSteered = type !== 'trailing_arm';

    // 2. Travel & Binding Checks
    if (result.bindEvents && result.bindEvents.length > 0) {
      for (const be of result.bindEvents) {
        addFinding({
          severity: 'critical',
          category: 'geometry',
          penalty: 35,
          title: `Linkage Binding in ${be.direction}`,
          metric: `Locked at ${fmt(be.atTravelMm, 1)} mm (target ${fmt(be.targetMm, 1)} mm)`,
          target: `Full ±${fmt(s.requestedJounceMm, 0)} / ${fmt(s.requestedReboundMm, 0)} mm travel`,
          explanation: `The suspension cannot physically reach its requested ${be.direction.toLowerCase()} travel. It hits a geometric lock-up around ${fmt(be.atTravelMm, 1)} mm.`,
          cause: be.reason,
          fix: 'Increase control arm / tie-rod length margins, avoid near-vertical arm angles at extreme droop/bump, or check whether the upper ball joint (UBJ) runs out of reach relative to UF/UR.',
        });
      }
    } else {
      addFinding({
        severity: 'pass',
        category: 'geometry',
        penalty: 0,
        title: 'Clean Full-Travel Kinematics',
        metric: `${fmt(s.achievedReboundMm, 1)} to +${fmt(s.achievedJounceMm, 1)} mm`,
        target: 'No binding or toggle points',
        explanation: 'Every rigid link and ball joint constraint solves smoothly throughout the entire requested jounce and rebound travel without locking up.',
        cause: 'Control arm, upright, and steering linkage lengths remain well inside their valid geometric workspace.',
        fix: 'No change needed. Verify physical ball-joint angular clearance (typically ±25°–35°) in CAD.',
      });
    }

    // 3. Wishbone specific arm ratio check (Short-Long Arm check)
    if (type === 'double_wishbone' || type === 'pushrod_wishbone') {
      const lcaLen = Math.abs(p.LBJ[1] - (p.LF[1] + p.LR[1]) / 2);
      const ucaLen = Math.abs(p.UBJ[1] - (p.UF[1] + p.UR[1]) / 2);
      const ratio = lcaLen > 1 ? ucaLen / lcaLen : NaN;
      if (isFinite(ratio)) {
        if (ratio > 1.02) {
          addFinding({
            severity: 'warning',
            category: 'camber',
            penalty: 18,
            title: 'Upper Arm Longer Than Lower Arm',
            metric: `UCA/LCA = ${fmt(ratio, 2)}`,
            target: '0.55 – 0.85 (SLA)',
            explanation: 'Your upper control arm is longer than the lower arm. This typically creates positive camber gain in bump, reducing outer-tire grip in corners.',
            cause: `Upper arm lateral length (${fmt(ucaLen, 1)} mm) exceeds lower arm (${fmt(lcaLen, 1)} mm).`,
            fix: 'Shorten the upper wishbone (move UF/UR outboard) or lengthen the lower wishbone so UCA/LCA is around 0.65–0.80.',
          });
        } else if (ratio < 0.45) {
          addFinding({
            severity: 'warning',
            category: 'camber',
            penalty: 12,
            title: 'Very Short Upper Arm Ratio',
            metric: `UCA/LCA = ${fmt(ratio, 2)}`,
            target: '0.55 – 0.85',
            explanation: 'An extremely short upper arm produces aggressive camber gain and rapid Roll Center migration with small bumps.',
            cause: `UCA (${fmt(ucaLen, 1)} mm) is less than 45% of LCA (${fmt(lcaLen, 1)} mm).`,
            fix: 'Move UF/UR further inboard to increase upper arm length toward 60–75% of lower arm length for smoother kinematics.',
          });
        } else {
          addFinding({
            severity: 'pass',
            category: 'camber',
            penalty: 0,
            title: 'Balanced SLA Arm Ratio',
            metric: `UCA/LCA = ${fmt(ratio, 2)}`,
            target: '0.55 – 0.85',
            explanation: 'Good Short-Long Arm proportion keeps camber gain progressive without excessive roll-center shift.',
            cause: `UCA = ${fmt(ucaLen, 1)} mm, LCA = ${fmt(lcaLen, 1)} mm.`,
            fix: 'No change needed.',
          });
        }
      }
    }

    // 4. Camber Gain Check
    if (isFinite(s.camberGainDegPerM)) {
      // Negative camber gain in jounce is desirable (deg/m < 0 means more negative camber as wheel moves up)
      if (s.camberGainDegPerM > 1.0) {
        addFinding({
          severity: 'critical',
          category: 'camber',
          penalty: 35,
          title: 'Positive Camber Gain in Bump (Grip Loss)',
          metric: `${fmt(s.camberGainDegPerM, 1)} °/m`,
          target: '-10 to -35 °/m',
          explanation: 'As the wheel compresses (jounce), the top of the tire tilts OUTBOARD (positive camber). Combined with body roll, the outside tire rides on its outer edge and loses cornering grip.',
          cause: 'Front-view Instant Center is too far outboard or too low/high (often from UCA being parallel/flatter than LCA or longer than LCA).',
          fix: 'Tilt the upper arm inner pivots (UF/UR) DOWN or shorten the UCA so the front-view IC moves closer to the wheel and below wheel-center height.',
        });
      } else if (s.camberGainDegPerM > -6.0) {
        addFinding({
          severity: 'warning',
          category: 'camber',
          penalty: 15,
          title: 'Low Negative Camber Gain',
          metric: `${fmt(s.camberGainDegPerM, 1)} °/m`,
          target: '-12 to -35 °/m',
          explanation: 'The suspension recovers relatively little negative camber during bump/roll, so the outside tire may still lose contact patch during hard cornering.',
          cause: 'Long front-view swing arm length (FVSA).',
          fix: 'Angle the upper arm slightly more downward inboard (lower UF/UR Z by 5–15 mm) to shorten FVSA and increase negative camber gain.',
        });
      } else if (s.camberGainDegPerM < -55.0) {
        addFinding({
          severity: 'warning',
          category: 'camber',
          penalty: 18,
          title: 'Excessive Camber Gain',
          metric: `${fmt(s.camberGainDegPerM, 1)} °/m`,
          target: '-12 to -40 °/m',
          explanation: 'Very aggressive negative camber gain can reduce straight-line braking grip on bumps and accelerate inner-shoulder tire wear.',
          cause: 'Very short front-view swing arm (FVSA).',
          fix: 'Raise UF/UR slightly or lengthen the upper wishbone to move the Instant Center further inboard.',
        });
      } else {
        addFinding({
          severity: 'pass',
          category: 'camber',
          penalty: 0,
          title: 'Healthy Negative Camber Gain',
          metric: `${fmt(s.camberGainDegPerM, 1)} °/m`,
          target: '-10 to -45 °/m',
          explanation: 'During jounce and body roll, the wheel naturally gains negative camber to keep the tire contact patch flat against the road.',
          cause: `Front-view swing arm length (FVSA) is ${fmt(s.staticFvsaMm, 0)} mm.`,
          fix: 'No change needed.',
        });
      }
    }

    // 5. Bump Steer (Toe Change in Jounce)
    if (isSteered && isFinite(s.maxAbsBumpSteerDegPerM)) {
      const staticBS = s.bumpSteerAtStaticDegPerM;
      // Diagnostic direction hint: if toe increases (+ = toe-in) on bump, tie rod inner may be too low or wrong length
      const directionHint = staticBS > 0
        ? 'Wheel toes-IN on bump (rear-steer tie rod: lower TRI Z or lengthen tie rod; front-steer: raise TRI Z).'
        : 'Wheel toes-OUT on bump (rear-steer tie rod: raise TRI Z or shorten tie rod; front-steer: lower TRI Z).';

      const absStatic = Math.abs(staticBS);
      const severeBS = s.toeRangeDeg > 0.75 || absStatic > 3.5;
      const moderateBS = s.toeRangeDeg > 0.28 || absStatic > 1.5 || s.maxAbsBumpSteerDegPerM > 6.5;

      if (severeBS) {
        addFinding({
          severity: 'critical',
          category: 'steering',
          penalty: 38,
          title: 'Severe Bump Steer Detected',
          metric: `${fmt(staticBS, 2)} °/m (peak ${fmt(s.maxAbsBumpSteerDegPerM, 2)} °/m, span ${fmt(s.toeRangeDeg, 2)}°)`,
          target: '< 1.5 °/m static (span < 0.25°)',
          explanation: 'The wheel steers significantly by itself as the suspension moves over bumps or during body roll. This causes nervous darting under braking, unpredictable mid-corner balance, and rapid tire wear.',
          cause: 'The tie-rod arc does not match the upright arc defined by the control arms — the tie-rod inner pivot (TRI) is misaligned with the front-view Instant Center line.',
          fix: `Align TRI so the tie-rod line passes through the front-view Instant Center and matches arm length proportion. ${directionHint}`,
        });
      } else if (moderateBS) {
        addFinding({
          severity: 'warning',
          category: 'steering',
          penalty: 14,
          title: 'Moderate Bump Steer',
          metric: `${fmt(staticBS, 2)} °/m (peak ${fmt(s.maxAbsBumpSteerDegPerM, 2)} °/m, span ${fmt(s.toeRangeDeg, 2)}°)`,
          target: '< 1.5 °/m static (span < 0.25°)',
          explanation: 'Noticeable toe change occurs across suspension travel (or curves upward near full bump/droop). Acceptable for mild street tuning if slight toe-in on bump, but ideally minimized for crisp handling.',
          cause: 'Small mismatch between tie-rod vertical slope/length and the Instant Center arc.',
          fix: `Shim TRI vertically in 1–3 mm increments and re-run the sweep. ${directionHint}`,
        });
      } else {
        addFinding({
          severity: 'pass',
          category: 'steering',
          penalty: 0,
          title: 'Minimal Bump Steer',
          metric: `${fmt(staticBS, 2)} °/m (span ${fmt(s.toeRangeDeg, 2)}°)`,
          target: '< 1.5 °/m static (span < 0.25°)',
          explanation: 'The steering tie rod tracks the suspension arc cleanly, keeping the wheel pointing consistently over bumps and during braking.',
          cause: 'Tie rod inner pivot (TRI) is well-aligned with the Instant Center projection.',
          fix: 'No change needed.',
        });
      }
    }

    // 6. Roll Center Height & Migration
    if (isFinite(s.staticRcHeightMm)) {
      const cg = prm.cgHeightMm || 450;
      if (s.staticRcHeightMm > cg * 0.75) {
        addFinding({
          severity: 'critical',
          category: 'rollCenter',
          penalty: 35,
          title: 'Dangerously High Roll Center (Jacking Risk)',
          metric: `${fmt(s.staticRcHeightMm, 1)} mm (CG: ${fmt(cg, 0)} mm)`,
          target: '0 – 120 mm (front)',
          explanation: 'The roll center is extremely close to or above the Center of Gravity. High lateral cornering force will lift ("jack") the chassis upward, severely increasing rollover risk and sudden oversteer/snap.',
          cause: 'Steep upward-inward control arm angles produce a very high front-view Instant Center.',
          fix: 'Flatten or slightly lower the inner arm pivots (or raise ball joints via taller upright) to bring the static roll center down into the 20–100 mm range.',
        });
      } else if (s.staticRcHeightMm > 130) {
        addFinding({
          severity: 'warning',
          category: 'rollCenter',
          penalty: 18,
          title: 'High Static Roll Center (Mild Jacking)',
          metric: `${fmt(s.staticRcHeightMm, 1)} mm (CG: ${fmt(cg, 0)} mm)`,
          target: '-20 to +120 mm (front)',
          explanation: 'The roll center is higher than typical front/balanced targets, which increases lateral jacking forces during hard cornering and can make turn-in feel edgy.',
          cause: 'Control arm inclination angles intersect at a high front-view Instant Center.',
          fix: 'Lower inner control arm pivots slightly or raise outer ball joints to bring static RC closer to 20–100 mm.',
        });
      } else if (s.staticRcHeightMm < -80) {
        addFinding({
          severity: 'warning',
          category: 'rollCenter',
          penalty: 20,
          title: 'Very Low / Sub-Ground Roll Center',
          metric: `${fmt(s.staticRcHeightMm, 1)} mm`,
          target: '-20 to +120 mm',
          explanation: 'A roll center far below ground creates a long roll moment arm (CG height minus RC height), causing heavier body roll unless compensated by very stiff springs and anti-roll bars.',
          cause: 'Front-view Instant Center lies below ground plane or slopes steeply downward inboard.',
          fix: 'Raise inner control arm pivots (or lower outer ball joints) slightly if you want less body roll and lower spring/ARB demand.',
        });
      } else {
        addFinding({
          severity: 'pass',
          category: 'rollCenter',
          penalty: 0,
          title: 'Reasonable Static Roll Center Height',
          metric: `${fmt(s.staticRcHeightMm, 1)} mm`,
          target: '-20 to +120 mm (front)',
          explanation: 'Roll moment arm relative to CG height is balanced, giving controllable body roll without excessive vertical jacking forces.',
          cause: `CG height = ${fmt(cg, 0)} mm, roll moment arm ≈ ${fmt(cg - s.staticRcHeightMm, 0)} mm.`,
          fix: 'No change needed.',
        });
      }

      if (isFinite(s.rcMigrationMm) && s.rcMigrationMm > 75) {
        addFinding({
          severity: 'warning',
          category: 'rollCenter',
          penalty: 18,
          title: 'Large Roll Center Migration',
          metric: `${fmt(s.rcMigrationMm, 1)} mm vertical shift`,
          target: '< 50 mm over full travel',
          explanation: 'The Roll Center jumps significantly upward/downward as the suspension travels, which makes lateral load transfer and steering feel inconsistent mid-corner.',
          cause: 'Rapidly changing control arm inclination angles (often from a very short FVSA or steep static arm angles).',
          fix: 'Lengthen the front-view swing arm (bring UCA/LCA angles closer to parallel) to stabilize the roll center.',
        });
      } else if (isFinite(s.rcMigrationMm)) {
        addFinding({
          severity: 'pass',
          category: 'rollCenter',
          penalty: 0,
          title: 'Stable Roll Center Migration',
          metric: `${fmt(s.rcMigrationMm, 1)} mm vertical shift`,
          target: '< 60 mm',
          explanation: 'Roll Center height stays well-controlled across bump and rebound, providing predictable cornering balance.',
          cause: 'Well-matched upper and lower arm inclination slopes.',
          fix: 'No change needed.',
        });
      }
    }

    // 7. Kingpin Geometry (Scrub Radius, Caster, KPI, Trail)
    if (isSteered && isFinite(s.staticScrubMm)) {
      const absScrub = Math.abs(s.staticScrubMm);
      if (absScrub > 55) {
        addFinding({
          severity: 'warning',
          category: 'steering',
          penalty: 18,
          title: 'Excessive Scrub Radius',
          metric: `${fmt(s.staticScrubMm, 1)} mm`,
          target: '-15 to +35 mm',
          explanation: `A large ${s.staticScrubMm > 0 ? 'positive' : 'negative'} scrub radius increases steering kickback over one-wheel bumps, braking pull on split-μ surfaces, and heavy parking steering effort.`,
          cause: 'Kingpin axis (LBJ→UBJ/ST) intersects the ground too far from the tire contact patch centerline.',
          fix: 'Increase wheel offset/move WC slightly inboard, or increase KPI/SAI by moving LBJ outboard or UBJ/ST inboard.',
        });
      } else {
        addFinding({
          severity: 'pass',
          category: 'steering',
          penalty: 0,
          title: 'Well-Controlled Scrub Radius',
          metric: `${fmt(s.staticScrubMm, 1)} mm`,
          target: '-15 to +35 mm',
          explanation: 'Scrub radius is inside a clean range, balancing road feedback with resistance to bump kickback and brake pull.',
          cause: 'Good lateral alignment between kingpin ground intercept and contact patch.',
          fix: 'No change needed.',
        });
      }
    }

    if (isSteered && isFinite(s.staticCasterDeg)) {
      if (s.staticCasterDeg < 0) {
        addFinding({
          severity: 'critical',
          category: 'steering',
          penalty: 30,
          title: 'Negative Caster Angle (Unstable Steering)',
          metric: `${fmt(s.staticCasterDeg, 2)}°`,
          target: '+3.0° to +9.0°',
          explanation: 'Negative caster removes self-centering steering torque and makes the car wander or feel dangerously unstable at highway speeds.',
          cause: 'Upper ball joint (UBJ) or strut top (ST) is positioned forward (-X) of the lower ball joint (LBJ).',
          fix: 'Move UBJ/ST rearward (+X) or LBJ forward (-X) to achieve positive caster between +3° and +8°.',
        });
      } else if (s.staticCasterDeg > 13) {
        addFinding({
          severity: 'warning',
          category: 'steering',
          penalty: 12,
          title: 'Very High Caster Angle',
          metric: `${fmt(s.staticCasterDeg, 2)}°`,
          target: '+3.0° to +10.0°',
          explanation: 'Excessive caster causes very heavy steering effort and high chassis jacking during large steering angles.',
          cause: 'Large longitudinal offset between UBJ/ST and LBJ.',
          fix: 'Reduce rearward inclination of the kingpin axis slightly unless running high-power steering / drift setup.',
        });
      } else {
        addFinding({
          severity: 'pass',
          category: 'steering',
          penalty: 0,
          title: 'Good Positive Caster',
          metric: `${fmt(s.staticCasterDeg, 2)}° (trail ${fmt(s.staticTrailMm, 1)} mm)`,
          target: '+3.0° to +10.0°',
          explanation: 'Positive caster delivers natural self-centering steering feel, straight-line stability, and favorable negative camber gain while turning.',
          cause: 'UBJ/ST is cleanly positioned rearward of LBJ.',
          fix: 'No change needed.',
        });
      }
    }

    if (isSteered && isFinite(s.staticKpiDeg)) {
      if (s.staticKpiDeg < 0) {
        addFinding({
          severity: 'warning',
          category: 'steering',
          penalty: 15,
          title: 'Negative Kingpin Inclination (KPI/SAI)',
          metric: `${fmt(s.staticKpiDeg, 2)}°`,
          target: '+4° to +14°',
          explanation: 'Negative KPI leans the kingpin outward at the top, typically causing huge positive scrub radius and awkward steering geometry.',
          cause: 'UBJ/ST is further outboard (+Y) than LBJ.',
          fix: 'Move UBJ/ST inboard (-Y) relative to LBJ to achieve positive KPI.',
        });
      } else if (s.staticKpiDeg > 16) {
        addFinding({
          severity: 'warning',
          category: 'steering',
          penalty: 10,
          title: 'High Kingpin Inclination (KPI/SAI)',
          metric: `${fmt(s.staticKpiDeg, 2)}°`,
          target: '+4° to +15°',
          explanation: 'Very high KPI tends to tilt the outside wheel toward positive camber when turning sharply, partially fighting the benefit of caster.',
          cause: 'Steep inward tilt of the kingpin axis.',
          fix: 'If packaging permits, move LBJ slightly inboard or UBJ slightly outboard while monitoring scrub radius.',
        });
      }
    }

    // 8. Track Width Change
    if (isFinite(s.trackChangeTotalMm)) {
      if (s.trackChangeTotalMm > 25) {
        addFinding({
          severity: 'warning',
          category: 'geometry',
          penalty: 12,
          title: 'High Track Width Change (Tire Scrub)',
          metric: `${fmt(s.trackChangeTotalMm, 1)} mm total`,
          target: '< 15 mm',
          explanation: 'Large lateral scrubbing of the tire across the road during vertical travel causes tire overheating, wear, and reduced bump compliance.',
          cause: 'Steep lower arm angle or short swing arm length.',
          fix: 'Keep the lower control arm closer to horizontal at ride height to minimize lateral arc movement.',
        });
      }
    }

    // 9. Anti-Dive / Anti-Squat
    if (isFinite(s.staticAntiPct)) {
      if (s.staticAntiPct > 75) {
        addFinding({
          severity: 'warning',
          category: 'rollCenter',
          penalty: 12,
          title: 'Excessive Anti-Dive / Anti-Squat',
          metric: `${fmt(s.staticAntiPct, 1)}%`,
          target: '10% – 55%',
          explanation: 'Very high anti-geometry binds suspension compliance under braking/acceleration, making the car skitter over bumps when stopping or accelerating.',
          cause: 'Steep side-view pitch of control arm pivots creating a short side-view swing arm (SVSA).',
          fix: 'Reduce the side-view inclination angle between front and rear inner arm pivots.',
        });
      } else if (s.staticAntiPct < -15) {
        addFinding({
          severity: 'warning',
          category: 'rollCenter',
          penalty: 10,
          title: 'Negative Anti-Dive (Pro-Dive)',
          metric: `${fmt(s.staticAntiPct, 1)}%`,
          target: '0% – 55%',
          explanation: 'The geometry actually increases nose dive during braking beyond pure spring compression, which can bottom out the front suspension sooner.',
          cause: 'Side-view Instant Center lies ahead of the wheel center (inverted pitch angle).',
          fix: 'Tilt the upper arm rear pivot (UR) downward or lower arm rear pivot (LR) upward slightly.',
        });
      }
    }

    // 10. Motion Ratio, Progression & Ride Frequency
    if (isFinite(s.staticMotionRatio)) {
      if (s.staticMotionRatio < 0.48) {
        addFinding({
          severity: 'warning',
          category: 'springDamper',
          penalty: 20,
          title: 'Low Motion Ratio (Poor Leverage)',
          metric: `MR = ${fmt(s.staticMotionRatio, 3)}`,
          target: '0.65 – 1.00',
          explanation: 'Because wheel rate scales with MR², a low motion ratio requires very stiff, heavy springs and causes dampers to operate at tiny shaft velocities (reduced damping precision).',
          cause: 'Shock/pushrod lower mount is too close to the inner chassis pivot relative to the wheel center.',
          fix: 'Move SHK_BOT (or PR_BOT) further outboard closer to LBJ, or re-ratio the bellcrank rocker arm.',
        });
      } else if (s.staticMotionRatio > 1.25) {
        addFinding({
          severity: 'warning',
          category: 'springDamper',
          penalty: 15,
          title: 'Very High Motion Ratio (> 1.25)',
          metric: `MR = ${fmt(s.staticMotionRatio, 3)}`,
          target: '0.65 – 1.05',
          explanation: 'Shock strokes faster than the wheel, demanding unusually long-travel dampers and soft springs.',
          cause: 'Bellcrank ratio amplifies shock stroke more than 1:1.',
          fix: 'Adjust bellcrank pickup ratio so static MR sits near 0.85–1.05.',
        });
      } else {
        addFinding({
          severity: 'pass',
          category: 'springDamper',
          penalty: 0,
          title: 'Effective Motion Ratio',
          metric: `MR = ${fmt(s.staticMotionRatio, 3)} (Wheel Rate = ${fmt(s.staticWheelRateNmm, 1)} N/mm)`,
          target: '0.60 – 1.05',
          explanation: 'Strong mechanical leverage lets the spring and damper control wheel motion smoothly without excessive shaft forces.',
          cause: `Spring rate ${fmt(prm.springRateNmm || 50, 1)} N/mm × MR² = ${fmt(s.staticWheelRateNmm, 1)} N/mm.`,
          fix: 'No change needed.',
        });
      }

      if (s.mrProgression < -0.04) {
        addFinding({
          severity: 'warning',
          category: 'springDamper',
          penalty: 14,
          title: 'Regressive (Falling-Rate) Motion Ratio',
          metric: `ΔMR = ${fmt(s.mrProgression, 3)}`,
          target: '≥ 0 (rising-rate preferred)',
          explanation: 'The wheel gets effectively SOFTER as it compresses deeper into bump, which increases the chance of harsh bottoming out.',
          cause: 'The shock/pushrod angle becomes less perpendicular to the lower arm during jounce.',
          fix: 'Re-angle SHK_TOP / bellcrank so the damper line approaches 90° to the control arm as the wheel compresses.',
        });
      }
    }

    if (isFinite(s.staticNatFreqHz)) {
      if (s.staticNatFreqHz < 0.8) {
        addFinding({
          severity: 'warning',
          category: 'springDamper',
          penalty: 12,
          title: 'Very Soft Ride Frequency',
          metric: `${fmt(s.staticNatFreqHz, 2)} Hz`,
          target: '1.0 – 1.5 Hz (street), 1.8 – 3.5 Hz (track/FSAE)',
          explanation: 'Low natural frequency feels floaty and allows excessive pitch, dive, and body roll.',
          cause: `Low wheel rate (${fmt(s.staticWheelRateNmm, 1)} N/mm) relative to corner sprung mass (${fmt(prm.sprungMassKg || 300, 0)} kg).`,
          fix: 'Increase spring rate or improve motion ratio.',
        });
      } else if (s.staticNatFreqHz > 4.2) {
        addFinding({
          severity: 'warning',
          category: 'springDamper',
          penalty: 12,
          title: 'Extremely Stiff Ride Frequency',
          metric: `${fmt(s.staticNatFreqHz, 2)} Hz`,
          target: '1.0 – 3.5 Hz',
          explanation: 'A ride frequency above 4 Hz is very stiff (formula/aero-car territory). On bumpy surfaces, tires can skip and lose mechanical grip.',
          cause: `High wheel rate (${fmt(s.staticWheelRateNmm, 1)} N/mm) for corner sprung mass (${fmt(prm.sprungMassKg || 300, 0)} kg).`,
          fix: 'Soften spring rate slightly unless your vehicle carries heavy aerodynamic downforce.',
        });
      }
    }

    // Check shock stroke sanity
    if (isFinite(s.shockStrokeMm) && s.shockStrokeMm > s.staticShockLenMm * 0.45) {
      addFinding({
        severity: 'warning',
        category: 'springDamper',
        penalty: 15,
        title: 'Shock Stroke Tight vs. Static Length',
        metric: `${fmt(s.shockStrokeMm, 1)} mm stroke / ${fmt(s.staticShockLenMm, 1)} mm eye-to-eye`,
        target: '< 40% of static length',
        explanation: 'Required shock stroke is large compared to the eye-to-eye length, risking coil bind or bump-stop contact before full travel.',
        cause: 'Compact packaging or high motion ratio over large wheel travel.',
        fix: 'Verify damper datasheet stroke, dead length, and spring coil-bind clearance.',
      });
    }

    return finalize(findings, subScores, s, design);
  }

  function finalize(findings, subScores, s, design) {
    // Sort critical -> warning -> pass
    const order = { critical: 0, warning: 1, pass: 2 };
    findings.sort((a, b) => order[a.severity] - order[b.severity]);

    const weights = { geometry: 0.25, camber: 0.20, steering: 0.25, rollCenter: 0.15, springDamper: 0.15 };
    let score = 0;
    for (const k in weights) score += subScores[k] * weights[k];
    score = Math.round(score);

    const nCrit = findings.filter((f) => f.severity === 'critical').length;
    const nWarn = findings.filter((f) => f.severity === 'warning').length;
    const nPass = findings.filter((f) => f.severity === 'pass').length;

    let grade = 'A — Excellent';
    if (score < 50 || nCrit >= 2) grade = 'D — Critical Redesign Needed';
    else if (score < 68 || nCrit === 1) grade = 'C — Needs Fixes';
    else if (score < 85 || nWarn >= 2) grade = 'B — Good (Minor Tuning)';

    // Plain-English Executive Summary
    let summaryText = '';
    if (!s) {
      summaryText = `Analysis could not complete because the input design has ${nCrit} critical geometry error(s). Fix the listed hardpoint issues first, then re-run.`;
    } else {
      const camBehavior = s.camberGainDegPerM < -5
        ? `gains healthy negative camber (${fmt(s.camberGainDegPerM, 1)} °/m) in bump`
        : s.camberGainDegPerM > 1
          ? `incorrectly gains POSITIVE camber (${fmt(s.camberGainDegPerM, 1)} °/m) in bump — reducing cornering grip`
          : `has minimal camber gain (${fmt(s.camberGainDegPerM, 1)} °/m)`;

      const bsBehavior = design.type === 'trailing_arm'
        ? ''
        : isFinite(s.toeRangeDeg) && (s.toeRangeDeg > 0.75 || Math.abs(s.bumpSteerAtStaticDegPerM) > 3.5)
          ? ` Severe bump steer (${fmt(s.bumpSteerAtStaticDegPerM, 2)} °/m static, ${fmt(s.toeRangeDeg, 2)}° span) makes handling twitchy over bumps.`
          : ` Bump steer is controlled at ${fmt(s.bumpSteerAtStaticDegPerM, 2)} °/m static (${fmt(s.toeRangeDeg, 2)}° total span).`;

      const bindBehavior = s.bindEvents.length > 0
        ? ` WARNING: linkage locks up early at ${fmt(s.bindEvents[0].atTravelMm, 1)} mm!`
        : ` It clears full travel (${fmt(s.achievedReboundMm, 0)} to +${fmt(s.achievedJounceMm, 0)} mm) with zero binding.`;

      summaryText = `Your ${design.name || 'suspension'} scores ${score}/100 (${grade}). `
        + `It ${camBehavior}, with a static roll center of ${fmt(s.staticRcHeightMm, 1)} mm `
        + `and ${fmt(s.rcMigrationMm, 1)} mm migration over travel.`
        + bsBehavior
        + ` Motion ratio is ${fmt(s.staticMotionRatio, 3)} yielding a ${fmt(s.staticWheelRateNmm, 1)} N/mm wheel rate (${fmt(s.staticNatFreqHz, 2)} Hz).`
        + bindBehavior;
    }

    return {
      score,
      grade,
      subScores,
      counts: { critical: nCrit, warning: nWarn, pass: nPass },
      findings,
      summaryText,
    };
  }

  SA.analyzeDesign = analyzeDesign;
})(window);
