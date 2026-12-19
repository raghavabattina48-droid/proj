/* ============================================================================
 * MATLAB-Style High-DPI Plotting Engine & 2D/3D Geometry Viewer (matlab-plots.js)
 * Authentic MATLAB R2024b styling, dual Y-axes (yyaxis), hover data tips,
 * PNG export, animated kinematics viewer (Front/Side/Top/3D Orbit), and
 * runnable MATLAB (.m) script generator.
 * ========================================================================== */
(function (global) {
  'use strict';

  const SA = (global.SuspAnalyzer = global.SuspAnalyzer || {});

  // Authentic MATLAB default color order (R2014b–R2025)
  const MATLAB_COLORS = [
    '#0072BD', // blue
    '#D95319', // orange-red
    '#EDB120', // yellow-gold
    '#7E2F8E', // purple
    '#77AC30', // green
    '#4DBEEE', // cyan
    '#A2142F', // maroon
  ];

  function getTheme(dark) {
    if (dark) {
      return {
        figBg: '#12161f',
        axBg: '#171c27',
        text: '#e6edf7',
        textMuted: '#98a6bd',
        border: '#4a566b',
        grid: 'rgba(200,215,240,0.14)',
        minorGrid: 'rgba(200,215,240,0.06)',
        legendBg: 'rgba(20,25,36,0.92)',
        legendBorder: '#445066',
        tipBg: '#273144',
        tipBorder: '#6fa8dc',
        tipText: '#f0f6ff',
        zeroLine: 'rgba(255,255,255,0.28)',
        bandFill: 'rgba(119,172,48,0.14)',
        warnBand: 'rgba(217,83,25,0.13)',
        staticLine: '#7c8ba6',
      };
    }
    // Authentic MATLAB Classic Light Figure Theme
    return {
      figBg: '#FFFFFF',
      axBg: '#FFFFFF',
      text: '#262626',
      textMuted: '#4D4D4D',
      border: '#262626',
      grid: 'rgba(38,38,38,0.16)',
      minorGrid: 'rgba(38,38,38,0.07)',
      legendBg: 'rgba(255,255,255,0.94)',
      legendBorder: '#A6A6A6',
      tipBg: '#FFFFDC',
      tipBorder: '#666666',
      tipText: '#1A1A1A',
      zeroLine: 'rgba(38,38,38,0.38)',
      bandFill: 'rgba(119,172,48,0.13)',
      warnBand: 'rgba(217,83,25,0.10)',
      staticLine: '#808080',
    };
  }

  // Nice axis tick calculation (MATLAB-style 1, 2, 5 multiples)
  function niceTicks(min, max, targetCount = 6) {
    if (!isFinite(min) || !isFinite(max)) return { min: 0, max: 1, step: 0.25, ticks: [0, 0.25, 0.5, 0.75, 1] };
    if (min === max) {
      const pad = Math.abs(min) * 0.2 || 1;
      min -= pad;
      max += pad;
    }
    const range = max - min;
    const roughStep = range / targetCount;
    const pow10 = Math.pow(10, Math.floor(Math.log10(roughStep)));
    const frac = roughStep / pow10;
    let niceFrac = 1;
    if (frac <= 1.2) niceFrac = 1;
    else if (frac <= 2.4) niceFrac = 2;
    else if (frac <= 3.5) niceFrac = 2.5;
    else if (frac <= 7) niceFrac = 5;
    else niceFrac = 10;
    const step = niceFrac * pow10;
    const lo = Math.floor(min / step) * step;
    const hi = Math.ceil(max / step) * step;
    const ticks = [];
    for (let v = lo; v <= hi + step * 0.001; v += step) {
      ticks.push(Math.abs(v) < step * 1e-9 ? 0 : v);
    }
    return { min: lo, max: hi, step, ticks };
  }

  function fmtTick(v, step) {
    const decimals = step < 0.01 ? 3 : step < 0.1 ? 2 : step < 1 ? 1 : 0;
    const s = v.toFixed(decimals);
    return s === '-0' || s === '-0.0' || s === '-0.00' ? '0' : s;
  }

  function getExtent(arr, padFrac = 0.09) {
    const vals = arr.filter((v) => isFinite(v));
    if (!vals.length) return [-1, 1];
    let lo = Math.min(...vals);
    let hi = Math.max(...vals);
    const span = hi - lo;
    const pad = span > 1e-9 ? span * padFrac : Math.abs(lo) * 0.15 || 1;
    return [lo - pad, hi + pad];
  }

  // -------- Core Single MATLAB Axes Plotter --------
  function drawMatlabPlot(canvas, cfg, opts = {}) {
    const dpr = opts.dpr || Math.min(window.devicePixelRatio || 1, 2);
    const cssW = opts.width || canvas.clientWidth || 520;
    const cssH = opts.height || canvas.clientHeight || 320;
    if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
      canvas.width = Math.round(cssW * dpr);
      canvas.height = Math.round(cssH * dpr);
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const T = getTheme(!!opts.dark);
    const showGrid = opts.showGrid !== false;
    const showMinor = opts.showMinor !== false;
    const showMarkers = !!opts.showMarkers;
    const hasRight = cfg.series.some((s) => s.axis === 'right');

    // Fill figure background
    ctx.fillStyle = T.figBg;
    ctx.fillRect(0, 0, cssW, cssH);

    // Margins (extra right margin for yyaxis right)
    const mL = 62;
    const mR = hasRight ? 62 : 20;
    const mT = cfg.title ? 34 : 18;
    const mB = 46;
    const pW = Math.max(80, cssW - mL - mR);
    const pH = Math.max(60, cssH - mT - mB);

    // Gather extents
    const allX = [];
    const leftY = [];
    const rightY = [];
    for (const s of cfg.series) {
      for (let i = 0; i < s.x.length; i++) {
        if (isFinite(s.x[i])) allX.push(s.x[i]);
        if (isFinite(s.y[i])) {
          if (s.axis === 'right') rightY.push(s.y[i]);
          else leftY.push(s.y[i]);
        }
      }
    }
    if (!allX.length || (!leftY.length && !rightY.length)) {
      ctx.fillStyle = T.textMuted;
      ctx.font = '13px "Segoe UI", Helvetica, Arial, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('No valid data to plot', cssW / 2, cssH / 2);
      return null;
    }

    const xExt = cfg.xRange || [Math.min(...allX), Math.max(...allX)];
    const xScale = niceTicks(xExt[0], xExt[1], 6);
    const yLScale = niceTicks(...(cfg.yRange || getExtent(leftY)), 5);
    const yRScale = hasRight ? niceTicks(...(cfg.yRightRange || getExtent(rightY)), 5) : null;

    const toPx = (x) => mL + ((x - xScale.min) / (xScale.max - xScale.min)) * pW;
    const toPyL = (y) => mT + pH - ((y - yLScale.min) / (yLScale.max - yLScale.min)) * pH;
    const toPyR = (y) => (yRScale ? mT + pH - ((y - yRScale.min) / (yRScale.max - yRScale.min)) * pH : toPyL(y));

    // Axes box fill
    ctx.fillStyle = T.axBg;
    ctx.fillRect(mL, mT, pW, pH);

    // Clip to axes interior
    ctx.save();
    ctx.beginPath();
    ctx.rect(mL, mT, pW, pH);
    ctx.clip();

    // Optional shaded safe/target band (left Y)
    if (cfg.targetBand) {
      const y1 = toPyL(cfg.targetBand[1]);
      const y2 = toPyL(cfg.targetBand[0]);
      ctx.fillStyle = cfg.targetBand[2] === 'warn' ? T.warnBand : T.bandFill;
      ctx.fillRect(mL, Math.min(y1, y2), pW, Math.abs(y2 - y1));
    }

    // Minor grid
    if (showGrid && showMinor) {
      ctx.strokeStyle = T.minorGrid;
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 2]);
      ctx.beginPath();
      for (let i = 0; i < xScale.ticks.length - 1; i++) {
        const xm = (xScale.ticks[i] + xScale.ticks[i + 1]) / 2;
        const px = toPx(xm);
        ctx.moveTo(px, mT);
        ctx.lineTo(px, mT + pH);
      }
      for (let i = 0; i < yLScale.ticks.length - 1; i++) {
        const ym = (yLScale.ticks[i] + yLScale.ticks[i + 1]) / 2;
        const py = toPyL(ym);
        ctx.moveTo(mL, py);
        ctx.lineTo(mL + pW, py);
      }
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Major grid
    if (showGrid) {
      ctx.strokeStyle = T.grid;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (const tx of xScale.ticks) {
        const px = Math.round(toPx(tx)) + 0.5;
        ctx.moveTo(px, mT);
        ctx.lineTo(px, mT + pH);
      }
      for (const ty of yLScale.ticks) {
        const py = Math.round(toPyL(ty)) + 0.5;
        ctx.moveTo(mL, py);
        ctx.lineTo(mL + pW, py);
      }
      ctx.stroke();
    }

    // Zero reference lines
    ctx.strokeStyle = T.zeroLine;
    ctx.lineWidth = 1;
    if (xScale.min < 0 && xScale.max > 0) {
      const px = toPx(0);
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(px, mT);
      ctx.lineTo(px, mT + pH);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    if (yLScale.min < 0 && yLScale.max > 0) {
      const py = toPyL(0);
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(mL, py);
      ctx.lineTo(mL + pW, py);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Active animation vertical cursor line (if provided)
    if (isFinite(opts.activeX)) {
      const ax = toPx(opts.activeX);
      ctx.strokeStyle = opts.dark ? '#f5b041' : '#A2142F';
      ctx.lineWidth = 1.25;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(ax, mT);
      ctx.lineTo(ax, mT + pH);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Draw series curves
    cfg.series.forEach((s, idx) => {
      const color = s.color || MATLAB_COLORS[idx % MATLAB_COLORS.length];
      const pyFn = s.axis === 'right' ? toPyR : toPyL;
      ctx.strokeStyle = color;
      ctx.lineWidth = s.lineWidth || 2.1;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      if (s.dash) ctx.setLineDash(s.dash);
      else ctx.setLineDash([]);

      ctx.beginPath();
      let started = false;
      for (let i = 0; i < s.x.length; i++) {
        const xv = s.x[i], yv = s.y[i];
        if (!isFinite(xv) || !isFinite(yv)) {
          started = false;
          continue;
        }
        const px = toPx(xv), py = pyFn(yv);
        if (!started) {
          ctx.moveTo(px, py);
          started = true;
        } else {
          ctx.lineTo(px, py);
        }
      }
      ctx.stroke();
      ctx.setLineDash([]);

      // Optional markers
      if (showMarkers || s.markers) {
        const step = Math.max(1, Math.floor(s.x.length / 18));
        ctx.fillStyle = color;
        for (let i = 0; i < s.x.length; i += step) {
          if (!isFinite(s.x[i]) || !isFinite(s.y[i])) continue;
          ctx.beginPath();
          ctx.arc(toPx(s.x[i]), pyFn(s.y[i]), 3, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // Highlight static marker (where x = 0)
      if (s.staticIdx !== undefined && s.staticIdx >= 0 && s.staticIdx < s.x.length) {
        const sx = s.x[s.staticIdx], sy = s.y[s.staticIdx];
        if (isFinite(sx) && isFinite(sy)) {
          ctx.fillStyle = opts.dark ? '#171c27' : '#FFFFFF';
          ctx.strokeStyle = color;
          ctx.lineWidth = 2.2;
          ctx.beginPath();
          ctx.arc(toPx(sx), pyFn(sy), 4.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
      }
    });

    ctx.restore(); // end clip

    // Axes Box Border (4 sides, authentic MATLAB box on)
    ctx.strokeStyle = T.border;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(mL + 0.5, mT + 0.5, pW - 1, pH - 1);

    // Inward Tick Marks
    const tickLen = 5;
    ctx.strokeStyle = T.border;
    ctx.lineWidth = 1;
    ctx.font = '11px "Segoe UI", Helvetica, Arial, sans-serif';

    // X ticks & labels
    ctx.fillStyle = T.text;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (const tx of xScale.ticks) {
      const px = toPx(tx);
      if (px < mL - 1 || px > mL + pW + 1) continue;
      ctx.beginPath();
      ctx.moveTo(px, mT + pH);
      ctx.lineTo(px, mT + pH - tickLen);
      ctx.moveTo(px, mT);
      ctx.lineTo(px, mT + tickLen);
      ctx.stroke();
      ctx.fillText(fmtTick(tx, xScale.step), px, mT + pH + 6);
    }

    // Left Y ticks & labels
    const leftColor = hasRight ? (cfg.series.find((s) => s.axis !== 'right')?.color || MATLAB_COLORS[0]) : T.text;
    ctx.fillStyle = leftColor;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (const ty of yLScale.ticks) {
      const py = toPyL(ty);
      if (py < mT - 1 || py > mT + pH + 1) continue;
      ctx.beginPath();
      ctx.moveTo(mL, py);
      ctx.lineTo(mL + tickLen, py);
      if (!hasRight) {
        ctx.moveTo(mL + pW, py);
        ctx.lineTo(mL + pW - tickLen, py);
      }
      ctx.stroke();
      ctx.fillText(fmtTick(ty, yLScale.step), mL - 7, py);
    }

    // Right Y ticks & labels (yyaxis right)
    if (hasRight && yRScale) {
      const rightColor = cfg.series.find((s) => s.axis === 'right')?.color || MATLAB_COLORS[1];
      ctx.fillStyle = rightColor;
      ctx.strokeStyle = rightColor;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      for (const ty of yRScale.ticks) {
        const py = toPyR(ty);
        if (py < mT - 1 || py > mT + pH + 1) continue;
        ctx.beginPath();
        ctx.moveTo(mL + pW, py);
        ctx.lineTo(mL + pW - tickLen, py);
        ctx.stroke();
        ctx.fillText(fmtTick(ty, yRScale.step), mL + pW + 7, py);
      }
    }

    // Title
    if (cfg.title) {
      ctx.fillStyle = T.text;
      ctx.font = 'bold 13px "Segoe UI", Helvetica, Arial, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.fillText(cfg.title, mL + pW / 2, mT - 9);
    }

    // X Label
    if (cfg.xLabel) {
      ctx.fillStyle = T.text;
      ctx.font = '12px "Segoe UI", Helvetica, Arial, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.fillText(cfg.xLabel, mL + pW / 2, cssH - 6);
    }

    // Left Y Label
    if (cfg.yLabel) {
      ctx.save();
      ctx.translate(15, mT + pH / 2);
      ctx.rotate(-Math.PI / 2);
      ctx.fillStyle = leftColor;
      ctx.font = '12px "Segoe UI", Helvetica, Arial, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(cfg.yLabel, 0, -2);
      ctx.restore();
    }

    // Right Y Label
    if (hasRight && cfg.yRightLabel) {
      const rightColor = cfg.series.find((s) => s.axis === 'right')?.color || MATLAB_COLORS[1];
      ctx.save();
      ctx.translate(cssW - 14, mT + pH / 2);
      ctx.rotate(Math.PI / 2);
      ctx.fillStyle = rightColor;
      ctx.font = '12px "Segoe UI", Helvetica, Arial, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(cfg.yRightLabel, 0, -2);
      ctx.restore();
    }

    // MATLAB-style Boxed Legend
    if (cfg.series.length > 1 || cfg.showSingleLegend) {
      ctx.font = '11px "Segoe UI", Helvetica, Arial, sans-serif';
      const padX = 8, padY = 5, lineH = 16, swatchW = 20;
      const maxTextW = Math.max(...cfg.series.map((s) => ctx.measureText(s.label).width));
      const boxW = swatchW + 6 + maxTextW + padX * 2;
      const boxH = cfg.series.length * lineH + padY * 2;
      const loc = cfg.legendPos || 'tr';
      const bx = loc.includes('l') ? mL + 8 : mL + pW - boxW - 8;
      const by = loc.includes('b') ? mT + pH - boxH - 8 : mT + 8;

      ctx.fillStyle = T.legendBg;
      ctx.strokeStyle = T.legendBorder;
      ctx.lineWidth = 1;
      ctx.fillRect(bx, by, boxW, boxH);
      ctx.strokeRect(bx + 0.5, by + 0.5, boxW - 1, boxH - 1);

      cfg.series.forEach((s, idx) => {
        const ly = by + padY + idx * lineH + lineH / 2;
        ctx.strokeStyle = s.color || MATLAB_COLORS[idx % MATLAB_COLORS.length];
        ctx.lineWidth = 2.1;
        if (s.dash) ctx.setLineDash(s.dash);
        else ctx.setLineDash([]);
        ctx.beginPath();
        ctx.moveTo(bx + padX, ly);
        ctx.lineTo(bx + padX + swatchW, ly);
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.fillStyle = T.text;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(s.label, bx + padX + swatchW + 6, ly);
      });
    }

    // Hover MATLAB Data Tip Box
    if (opts.hover && opts.hover.x >= mL && opts.hover.x <= mL + pW && opts.hover.y >= mT && opts.hover.y <= mT + pH) {
      let best = null;
      let bestDist = Infinity;
      cfg.series.forEach((s, sIdx) => {
        const pyFn = s.axis === 'right' ? toPyR : toPyL;
        for (let i = 0; i < s.x.length; i++) {
          if (!isFinite(s.x[i]) || !isFinite(s.y[i])) continue;
          const px = toPx(s.x[i]), py = pyFn(s.y[i]);
          const dx = Math.abs(px - opts.hover.x);
          const dy = Math.abs(py - opts.hover.y);
          const dist = dx * 1.4 + dy * 0.4;
          if (dist < bestDist) {
            bestDist = dist;
            best = { px, py, x: s.x[i], y: s.y[i], label: s.label, color: s.color || MATLAB_COLORS[sIdx % MATLAB_COLORS.length] };
          }
        }
      });

      if (best && bestDist < 85) {
        // Crosshair dot
        ctx.fillStyle = '#000000';
        ctx.strokeStyle = '#FFFFFF';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.rect(best.px - 4, best.py - 4, 8, 8);
        ctx.fill();
        ctx.stroke();

        // Yellow MATLAB Data Tip
        const l1 = `X: ${best.x.toFixed(2)}`;
        const l2 = `Y: ${best.y.toFixed(3)}`;
        const l3 = best.label;
        ctx.font = '11px Consolas, "Courier New", monospace';
        const tw = Math.max(ctx.measureText(l1).width, ctx.measureText(l2).width, ctx.measureText(l3).width) + 14;
        const th = 46;
        let tx = best.px + 10;
        let ty = best.py - th - 10;
        if (tx + tw > cssW - 6) tx = best.px - tw - 10;
        if (ty < 6) ty = best.py + 12;

        ctx.fillStyle = T.tipBg;
        ctx.strokeStyle = T.tipBorder;
        ctx.lineWidth = 1;
        ctx.fillRect(tx, ty, tw, th);
        ctx.strokeRect(tx + 0.5, ty + 0.5, tw - 1, th - 1);

        ctx.fillStyle = T.tipText;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillText(l3, tx + 7, ty + 4);
        ctx.fillText(l1, tx + 7, ty + 18);
        ctx.fillText(l2, tx + 7, ty + 31);
      }
    }

    return { mL, mT, pW, pH, xScale, yLScale, yRScale };
  }

  // -------- Build All 6 Standard Suspension MATLAB Plot Specs --------
  function buildPlotSpecs(result, design) {
    if (!result || !result.ok || !result.steps.length) return [];
    const st = result.steps;
    const travel = st.map((s) => s.wheelTravel);
    const sIdx = result.staticIdx;
    const isSteered = design.type !== 'trailing_arm';

    const specs = [
      {
        id: 'camber',
        title: 'Camber Angle vs. Wheel Travel',
        xLabel: 'Wheel Travel [mm]  (- Rebound  |  + Jounce)',
        yLabel: 'Camber Angle [deg]',
        legendPos: 'tr',
        series: [
          {
            label: 'Camber [deg]',
            x: travel,
            y: st.map((s) => s.camberDeg),
            color: MATLAB_COLORS[0],
            staticIdx: sIdx,
          },
        ],
        showSingleLegend: true,
        caption: 'Negative slope going right (+jounce) is desirable: the tire leans inward on bump to maintain contact patch grip during body roll.',
      },
      {
        id: 'bumpsteer',
        title: isSteered ? 'Bump Steer (Toe Angle) vs. Wheel Travel' : 'Toe Angle vs. Wheel Travel',
        xLabel: 'Wheel Travel [mm]',
        yLabel: 'Toe Angle [deg]  (+ In  |  - Out)',
        legendPos: 'tl',
        targetBand: [
          (design.params.staticToeDeg || 0) - 0.25,
          (design.params.staticToeDeg || 0) + 0.25,
          'safe',
        ],
        series: [
          {
            label: 'Toe [deg]',
            x: travel,
            y: st.map((s) => s.toeDeg),
            color: MATLAB_COLORS[1],
            staticIdx: sIdx,
          },
        ],
        showSingleLegend: true,
        caption: 'Green band shows ±0.25° stability zone. A flat line means zero bump steer; steep slope causes darting over bumps.',
      },
      {
        id: 'rc',
        title: 'Roll Center Height vs. Wheel Travel',
        xLabel: 'Wheel Travel [mm]',
        yLabel: 'Roll Center Height [mm]',
        legendPos: 'tl',
        targetBand: [0, 110, 'safe'],
        series: [
          {
            label: 'Roll Center Z [mm]',
            x: travel,
            y: st.map((s) => s.rcHeight),
            color: MATLAB_COLORS[3],
            staticIdx: sIdx,
          },
        ],
        showSingleLegend: true,
        caption: 'Shows how Roll Center migrates vertically with suspension travel. Flatter curves produce more predictable mid-corner balance.',
      },
      {
        id: 'mr',
        title: 'Motion Ratio & Wheel Rate vs. Wheel Travel',
        xLabel: 'Wheel Travel [mm]',
        yLabel: 'Motion Ratio [dShk/dWhl]',
        yRightLabel: 'Wheel Rate [N/mm]',
        legendPos: 'tl',
        series: [
          {
            label: 'Motion Ratio',
            x: travel,
            y: st.map((s) => s.motionRatio),
            color: MATLAB_COLORS[0],
            axis: 'left',
            staticIdx: sIdx,
          },
          {
            label: 'Wheel Rate [N/mm]',
            x: travel,
            y: st.map((s) => s.wheelRateNmm),
            color: MATLAB_COLORS[1],
            axis: 'right',
            dash: [6, 3],
            staticIdx: sIdx,
          },
        ],
        caption: 'MATLAB yyaxis dual plot. Rising Motion Ratio in jounce (+travel) gives progressive wheel stiffness to resist bottoming out.',
      },
      {
        id: 'kingpin',
        title: isSteered
          ? 'Caster, KPI (SAI) & Scrub Radius vs. Travel'
          : 'Ride Frequency & Shock Travel vs. Wheel Travel',
        xLabel: 'Wheel Travel [mm]',
        yLabel: isSteered ? 'Angle [deg]' : 'Shock Travel [mm]',
        yRightLabel: isSteered ? 'Scrub Radius [mm]' : 'Natural Freq [Hz]',
        legendPos: 'tl',
        series: isSteered
          ? [
              {
                label: 'Caster [deg]',
                x: travel,
                y: st.map((s) => s.casterDeg),
                color: MATLAB_COLORS[4],
                axis: 'left',
                staticIdx: sIdx,
              },
              {
                label: 'KPI / SAI [deg]',
                x: travel,
                y: st.map((s) => s.kpiDeg),
                color: MATLAB_COLORS[0],
                axis: 'left',
                staticIdx: sIdx,
              },
              {
                label: 'Scrub Radius [mm]',
                x: travel,
                y: st.map((s) => s.scrubMm),
                color: MATLAB_COLORS[1],
                axis: 'right',
                dash: [5, 3],
                staticIdx: sIdx,
              },
            ]
          : [
              {
                label: 'Shock Travel [mm]',
                x: travel,
                y: st.map((s) => s.shockTravel),
                color: MATLAB_COLORS[0],
                axis: 'left',
                staticIdx: sIdx,
              },
              {
                label: 'Ride Freq [Hz]',
                x: travel,
                y: st.map((s) => s.natFreqHz),
                color: MATLAB_COLORS[4],
                axis: 'right',
                dash: [5, 3],
                staticIdx: sIdx,
              },
            ],
        caption: isSteered
          ? 'Monitors steering feel and self-centering stability across suspension movement.'
          : 'Tracks shock displacement and effective ride natural frequency across rear wheel travel.',
      },
      {
        id: 'track',
        title: 'Track Width & Wheelbase Change vs. Travel',
        xLabel: 'Wheel Travel [mm]',
        yLabel: 'Half-Track ΔY [mm]',
        yRightLabel: 'Wheelbase ΔX [mm]',
        legendPos: 'tl',
        series: [
          {
            label: 'Track Change ΔY [mm]',
            x: travel,
            y: st.map((s) => s.trackChange),
            color: MATLAB_COLORS[4],
            axis: 'left',
            staticIdx: sIdx,
          },
          {
            label: 'Wheelbase ΔX [mm]',
            x: travel,
            y: st.map((s) => s.wheelbaseChange),
            color: MATLAB_COLORS[6],
            axis: 'right',
            dash: [5, 3],
            staticIdx: sIdx,
          },
        ],
        caption: 'Smaller lateral track change minimizes tire scrub, overheating, and bump-steer feedback.',
      },
    ];

    // Add 7th Roll Sweep plot
    if (result.rollSweep && result.rollSweep.length > 2) {
      specs.push({
        id: 'roll_sweep',
        title: 'Camber to Ground vs. Body Roll Angle',
        xLabel: 'Body Roll Angle [deg]',
        yLabel: 'Camber Relative to Ground [deg]',
        legendPos: 'tl',
        series: [
          {
            label: 'Camber vs Ground [deg]',
            x: result.rollSweep.map((r) => r.rollDeg),
            y: result.rollSweep.map((r) => r.camberToGroundDeg),
            color: MATLAB_COLORS[0],
          },
          {
            label: 'Camber vs Chassis [deg]',
            x: result.rollSweep.map((r) => r.rollDeg),
            y: result.rollSweep.map((r) => r.camberToChassisDeg),
            color: MATLAB_COLORS[1],
            dash: [6, 3],
          },
        ],
        caption: 'Crucial cornering plot: shows how much camber the outside tire maintains relative to the road surface as the car rolls.',
      });
    }

    return specs;
  }

  // Export composite 2×3 MATLAB subplot sheet as high-res PNG
  function exportSubplotSheetPNG(result, design, dark = false) {
    const specs = buildPlotSpecs(result, design).slice(0, 6);
    if (!specs.length) return;
    const cols = 3, rows = 2;
    const cellW = 540, cellH = 340, headerH = 56, pad = 16;
    const totalW = cols * cellW + (cols + 1) * pad;
    const totalH = rows * cellH + (rows + 1) * pad + headerH;

    const sheet = document.createElement('canvas');
    sheet.width = totalW;
    sheet.height = totalH;
    const ctx = sheet.getContext('2d');
    ctx.fillStyle = dark ? '#0d1118' : '#F4F6F9';
    ctx.fillRect(0, 0, totalW, totalH);

    // Header
    ctx.fillStyle = dark ? '#f0f6ff' : '#1E242B';
    ctx.font = 'bold 20px "Segoe UI", Helvetica, Arial, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(`MATLAB-Style Suspension Kinematics Report — ${design.name || 'Untitled Design'}`, pad, 34);
    ctx.font = '12px Consolas, monospace';
    ctx.fillStyle = dark ? '#98a6bd' : '#555';
    ctx.fillText(`Type: ${design.type} | Generated ${new Date().toLocaleString()}`, pad, 50);

    const tmp = document.createElement('canvas');
    specs.forEach((sp, i) => {
      const col = i % cols;
      const row = Math.floor(i / cols);
      drawMatlabPlot(tmp, sp, { width: cellW, height: cellH, dpr: 1, dark, showGrid: true, showMinor: true });
      ctx.drawImage(tmp, pad + col * (cellW + pad), headerH + pad + row * (cellH + pad));
    });

    const link = document.createElement('a');
    link.download = `${(design.name || 'suspension').replace(/[^a-z0-9_-]/gi, '_')}_matlab_plots.png`;
    link.href = sheet.toDataURL('image/png');
    link.click();
  }

  // -------- Interactive 2D/3D Suspension Geometry Viewer --------
  function drawGeometryViewer(canvas, pose, design, opts = {}) {
    if (!pose || !pose.points) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cssW = canvas.clientWidth || 640;
    const cssH = canvas.clientHeight || 420;
    if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
      canvas.width = Math.round(cssW * dpr);
      canvas.height = Math.round(cssH * dpr);
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const dark = !!opts.dark;
    const view = opts.view || 'front'; // 'front' | 'side' | 'top' | '3d'
    const yaw = opts.yaw !== undefined ? opts.yaw : 0.65;
    const pitch = opts.pitch !== undefined ? opts.pitch : 0.35;
    const showIC = opts.showIC !== false;
    const showLabels = opts.showLabels !== false;
    const mirror = opts.mirror !== false && view === 'front';

    const bg = dark ? '#0f141e' : '#FFFFFF';
    const gridCol = dark ? 'rgba(180,200,235,0.08)' : 'rgba(38,38,38,0.08)';
    const textCol = dark ? '#dbe6f7' : '#262626';
    const groundCol = dark ? '#64748b' : '#334155';

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, cssW, cssH);

    const p = pose.points;
    const wc = p.WC;
    const rTire = design.params.wheelRadius || 250;
    const wTire = design.params.tireWidth || 200;

    // 3D -> 2D projection functions
    let project;
    let axisLabelX = '', axisLabelY = '';
    if (view === 'front') {
      const spanY = mirror ? wc[1] * 2.55 : Math.max(850, wc[1] * 1.45);
      const spanZ = Math.max(700, rTire * 3.1, (p.ST ? p.ST[2] + 150 : 620));
      const scale = Math.min((cssW - 80) / spanY, (cssH - 70) / spanZ);
      const cy = mirror ? 0 : wc[1] * 0.45;
      const cz = spanZ * 0.42;
      project = (pt) => [cssW / 2 + (pt[1] - cy) * scale, cssH / 2 - (pt[2] - cz) * scale + 25];
      axisLabelX = 'Y — Lateral [mm] (Front View, looking rearward)';
      axisLabelY = 'Z [mm]';
    } else if (view === 'side') {
      const spanX = 950;
      const spanZ = Math.max(700, rTire * 3.1, (p.ST ? p.ST[2] + 150 : 620));
      const scale = Math.min((cssW - 80) / spanX, (cssH - 70) / spanZ);
      const cz = spanZ * 0.42;
      project = (pt) => [cssW / 2 + pt[0] * scale, cssH / 2 - (pt[2] - cz) * scale + 25];
      axisLabelX = 'X — Longitudinal [mm] (+Rearward, Side View)';
      axisLabelY = 'Z [mm]';
    } else if (view === 'top') {
      const spanX = 900;
      const spanY = Math.max(750, wc[1] * 1.35);
      const scale = Math.min((cssW - 80) / spanY, (cssH - 70) / spanX);
      const cy = wc[1] * 0.48;
      project = (pt) => [cssW / 2 + (pt[1] - cy) * scale, cssH / 2 + pt[0] * scale];
      axisLabelX = 'Y — Lateral [mm] (Top View)';
      axisLabelY = 'X (+Rear)';
    } else {
      // 3D Orbit
      const cx = wc[0];
      const cy = wc[1] * 0.55;
      const cz = Math.max(220, rTire * 0.9);
      const scale = Math.min(cssW, cssH) / Math.max(920, wc[1] * 1.65);
      const cY = Math.cos(yaw), sY = Math.sin(yaw);
      const cP = Math.cos(pitch), sP = Math.sin(pitch);
      project = (pt) => {
        const dx = pt[0] - cx;
        const dy = pt[1] - cy;
        const dz = pt[2] - cz;
        const x1 = dy * cY - dx * sY;
        const y1 = dy * sY + dx * cY;
        const z2 = dz * cP - y1 * sP;
        const depth = dz * sP + y1 * cP;
        const persp = 1800 / (1800 + depth * 0.7);
        return [cssW / 2 + x1 * scale * persp, cssH / 2 - z2 * scale * persp + 12];
      };
      axisLabelX = '3D Orbit View — Drag mouse to rotate';
    }

    // Background grid (simple Cartesian for 2D, floor grid for 3D)
    ctx.strokeStyle = gridCol;
    ctx.lineWidth = 1;
    if (view !== '3d') {
      const step = 45;
      ctx.beginPath();
      for (let x = 0; x < cssW; x += step) {
        ctx.moveTo(x, 0);
        ctx.lineTo(x, cssH);
      }
      for (let y = 0; y < cssH; y += step) {
        ctx.moveTo(0, y);
        ctx.lineTo(cssW, y);
      }
      ctx.stroke();
    } else {
      ctx.beginPath();
      for (let x = -400; x <= 400; x += 100) {
        const a = project([x, -100, 0]);
        const b = project([x, Math.max(850, wc[1] + 200), 0]);
        ctx.moveTo(a[0], a[1]);
        ctx.lineTo(b[0], b[1]);
      }
      for (let y = -100; y <= Math.max(850, wc[1] + 200); y += 100) {
        const a = project([-400, y, 0]);
        const b = project([400, y, 0]);
        ctx.moveTo(a[0], a[1]);
        ctx.lineTo(b[0], b[1]);
      }
      ctx.stroke();
    }

    // Ground plane line & Centerline (2D)
    if (view === 'front' || view === 'side') {
      const g1 = project([-1500, -1500, 0]);
      const g2 = project([1500, 1500, 0]);
      ctx.strokeStyle = groundCol;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(0, g1[1]);
      ctx.lineTo(cssW, g2[1]);
      ctx.stroke();
      ctx.fillStyle = dark ? 'rgba(100,116,139,0.12)' : 'rgba(100,116,139,0.08)';
      ctx.fillRect(0, g1[1], cssW, cssH - g1[1]);
    }
    if (view === 'front' || view === 'top') {
      const c1 = project([0, 0, -500]);
      const c2 = project([0, 0, 1000]);
      ctx.strokeStyle = dark ? 'rgba(148,163,184,0.4)' : 'rgba(100,116,139,0.45)';
      ctx.lineWidth = 1.2;
      ctx.setLineDash([8, 5]);
      ctx.beginPath();
      ctx.moveTo(c1[0], 0);
      ctx.lineTo(c2[0], cssH);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Helper drawing primitives
    const line = (a, b, color, width = 2.5, dash = null) => {
      if (!a || !b) return;
      const pa = project(a), pb = project(b);
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.lineCap = 'round';
      if (dash) ctx.setLineDash(dash);
      else ctx.setLineDash([]);
      ctx.beginPath();
      ctx.moveTo(pa[0], pa[1]);
      ctx.lineTo(pb[0], pb[1]);
      ctx.stroke();
      ctx.setLineDash([]);
    };

    const drawCoilover = (top, bot, color = '#7E2F8E') => {
      if (!top || !bot) return;
      line(top, bot, dark ? '#94a3b8' : '#475569', 3.5);
      const a = project(top), b = project(bot);
      const dx = b[0] - a[0], dy = b[1] - a[1];
      const len = Math.hypot(dx, dy);
      if (len < 20) return;
      const ux = dx / len, uy = dy / len;
      const nx = -uy, ny = ux;
      const coils = 7;
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      const s0 = 0.22, s1 = 0.78;
      for (let i = 0; i <= coils * 2; i++) {
        const t = s0 + ((s1 - s0) * i) / (coils * 2);
        const side = i === 0 || i === coils * 2 ? 0 : i % 2 === 0 ? -7 : 7;
        const px = a[0] + ux * len * t + nx * side;
        const py = a[1] + uy * len * t + ny * side;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
    };

    const drawTire = (side = 1) => {
      const m = (pt) => [pt[0], pt[1] * side, pt[2]];
      const wAxis = [pose.wAxis[0], pose.wAxis[1] * side, pose.wAxis[2]];
      const w = SA.V.norm(wAxis);
      const up = SA.V.norm(SA.V.sub([0, 0, 1], SA.V.scale(w, w[2])));
      const fwd = SA.V.norm(SA.V.cross(up, w));
      const c = m(wc);
      const hw = wTire / 2;
      const ptsInner = [], ptsOuter = [];
      const segs = 24;
      for (let i = 0; i <= segs; i++) {
        const a = (i / segs) * Math.PI * 2;
        const rad = SA.V.add(SA.V.scale(up, Math.sin(a) * rTire), SA.V.scale(fwd, Math.cos(a) * rTire));
        ptsInner.push(project(SA.V.add(c, SA.V.add(rad, SA.V.scale(w, -hw)))));
        ptsOuter.push(project(SA.V.add(c, SA.V.add(rad, SA.V.scale(w, hw)))));
      }
      ctx.strokeStyle = dark ? 'rgba(148,163,184,0.65)' : 'rgba(51,65,85,0.65)';
      ctx.fillStyle = dark ? 'rgba(71,85,105,0.18)' : 'rgba(100,116,139,0.10)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ptsInner.forEach((pt, i) => (i === 0 ? ctx.moveTo(pt[0], pt[1]) : ctx.lineTo(pt[0], pt[1])));
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      ctx.beginPath();
      ptsOuter.forEach((pt, i) => (i === 0 ? ctx.moveTo(pt[0], pt[1]) : ctx.lineTo(pt[0], pt[1])));
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Connect cross-section bars in front/top/3D
      ctx.strokeStyle = dark ? 'rgba(148,163,184,0.28)' : 'rgba(51,65,85,0.25)';
      ctx.lineWidth = 1;
      for (let i = 0; i < segs; i += 3) {
        ctx.beginPath();
        ctx.moveTo(ptsInner[i][0], ptsInner[i][1]);
        ctx.lineTo(ptsOuter[i][0], ptsOuter[i][1]);
        ctx.stroke();
      }
    };

    const drawCorner = (side = 1, drawText = true) => {
      const m = (pt) => (pt ? [pt[0], pt[1] * side, pt[2]] : null);
      const isAlpha = side < 0 ? 0.55 : 1.0;
      ctx.save();
      ctx.globalAlpha = isAlpha;

      drawTire(side);

      // Instant center & roll center construction (front view only)
      if (showIC && view === 'front' && side > 0 && pose.icFV && isFinite(pose.rcHeight)) {
        const ic3 = [wc[0], pose.icFV[0], pose.icFV[1]];
        const rc3 = [wc[0], 0, pose.rcHeight];
        const cp3 = p.CP;
        if (p.LBJ && p.UBJ) {
          line(m(p.LBJ), ic3, 'rgba(0,114,189,0.38)', 1.2, [5, 5]);
          line(m(p.UBJ), ic3, 'rgba(217,83,25,0.38)', 1.2, [5, 5]);
        }
        line(cp3, rc3, '#77AC30', 1.6, [6, 4]);
        // RC dot
        const prc = project(rc3);
        ctx.fillStyle = '#A2142F';
        ctx.strokeStyle = '#FFFFFF';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(prc[0], prc[1], 6, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        if (drawText) {
          ctx.fillStyle = dark ? '#fca5a5' : '#A2142F';
          ctx.font = 'bold 11px Consolas, monospace';
          ctx.textAlign = 'center';
          ctx.fillText(`RC = ${pose.rcHeight.toFixed(1)} mm`, prc[0], prc[1] - 11);
        }
      }

      // Kingpin axis extended to ground
      if (p.LBJ && (p.UBJ || p.ST) && p.KP_GROUND) {
        line(m(p.LBJ), m(p.UBJ || p.ST), '#EDB120', 2, [4, 3]);
        line(m(p.LBJ), m(p.KP_GROUND), 'rgba(237,177,32,0.65)', 1.4, [4, 4]);
      }

      // Suspension links by type
      if (design.type === 'double_wishbone' || design.type === 'pushrod_wishbone') {
        line(m(p.LF), m(p.LBJ), '#0072BD', 3.4);
        line(m(p.LR), m(p.LBJ), '#0072BD', 3.4);
        line(m(p.LF), m(p.LR), 'rgba(0,114,189,0.45)', 1.6, [3, 3]);

        line(m(p.UF), m(p.UBJ), '#D95319', 3.4);
        line(m(p.UR), m(p.UBJ), '#D95319', 3.4);
        line(m(p.UF), m(p.UR), 'rgba(217,83,25,0.45)', 1.6, [3, 3]);

        line(m(p.LBJ), m(p.UBJ), dark ? '#e2e8f0' : '#1e293b', 4.5);
        line(m(p.LBJ), m(p.WC), dark ? '#94a3b8' : '#334155', 2.4);
        line(m(p.UBJ), m(p.WC), dark ? '#94a3b8' : '#334155', 2.4);
        line(m(p.LBJ), m(p.TRO), dark ? '#94a3b8' : '#334155', 2.2);

        line(m(p.TRI), m(p.TRO), '#77AC30', 3.0);

        if (design.type === 'pushrod_wishbone' && p.BELL_PIVOT) {
          line(m(p.PR_BOT), m(p.BELL_PR), '#4DBEEE', 3.2);
          // Bellcrank triangle
          const bp = project(m(p.BELL_PIVOT));
          const bpr = project(m(p.BELL_PR));
          const bsh = project(m(p.BELL_SHK));
          ctx.fillStyle = 'rgba(237,177,32,0.35)';
          ctx.strokeStyle = '#EDB120';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(bp[0], bp[1]);
          ctx.lineTo(bpr[0], bpr[1]);
          ctx.lineTo(bsh[0], bsh[1]);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
          drawCoilover(m(p.SHK_TOP), m(p.BELL_SHK), '#7E2F8E');
        } else {
          drawCoilover(m(p.SHK_TOP), m(p.SHK_BOT), '#7E2F8E');
        }
      } else if (design.type === 'macpherson') {
        line(m(p.LF), m(p.LBJ), '#0072BD', 3.6);
        line(m(p.LR), m(p.LBJ), '#0072BD', 3.6);
        line(m(p.LBJ), m(p.ST), '#475569', 5.0);
        drawCoilover(m(p.ST), m(p.LBJ), '#7E2F8E');
        line(m(p.TRI), m(p.TRO), '#77AC30', 3.0);
        line(m(p.LBJ), m(p.WC), dark ? '#94a3b8' : '#334155', 2.8);
      } else if (design.type === 'trailing_arm') {
        line(m(p.AF), m(p.AR), '#0072BD', 3.5);
        line(m(p.AF), m(p.WC), '#D95319', 3.8);
        line(m(p.AR), m(p.WC), '#D95319', 3.8);
        drawCoilover(m(p.SHK_TOP), m(p.SHK_BOT), '#7E2F8E');
      }

      // Draw Joints
      const jointStyle = {
        UF: '#D95319', UR: '#D95319', UBJ: '#F59E0B',
        LF: '#0072BD', LR: '#0072BD', LBJ: '#38BDF8',
        TRI: '#77AC30', TRO: '#77AC30',
        ST: '#7E2F8E', SHK_TOP: '#7E2F8E', SHK_BOT: '#7E2F8E',
        PR_BOT: '#4DBEEE', BELL_PIVOT: '#EDB120', BELL_PR: '#EDB120', BELL_SHK: '#EDB120',
        AF: '#0072BD', AR: '#0072BD',
        WC: '#A2142F',
      };
      for (const [k, pt] of Object.entries(p)) {
        if (!pt || k === 'CP' || k === 'KP_GROUND') continue;
        const pj = project(m(pt));
        ctx.fillStyle = jointStyle[k] || '#0072BD';
        ctx.strokeStyle = dark ? '#0f141e' : '#FFFFFF';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(pj[0], pj[1], k === 'WC' ? 5.5 : 4.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        if (drawText && showLabels && side > 0) {
          const offsets = {
            LBJ: [6, 12],
            TRO: [-30, 12],
            SHK_BOT: [-52, -8],
            UBJ: [6, -7],
            WC: [7, 4],
            TRI: [-26, -7],
          };
          const [ox, oy] = offsets[k] || [6, -5];
          ctx.fillStyle = textCol;
          ctx.font = 'bold 10px Consolas, monospace';
          ctx.textAlign = 'left';
          ctx.fillText(k, pj[0] + ox, pj[1] + oy);
        }
      }
      ctx.restore();
    };

    if (mirror) drawCorner(-1, false);
    drawCorner(1, true);

    // Axis/View HUD badge
    ctx.fillStyle = textCol;
    ctx.font = '11px "Segoe UI", Helvetica, Arial, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(axisLabelX, 12, cssH - 10);
    if (axisLabelY) {
      ctx.textAlign = 'left';
      ctx.fillText(axisLabelY, 12, 18);
    }
    // Live readout badge (top right)
    const badge = `Travel: ${pose.wheelTravel.toFixed(1)} mm  |  Camber: ${pose.camberDeg.toFixed(2)}°  |  Toe: ${pose.toeDeg.toFixed(2)}°  |  MR: ${isFinite(pose.motionRatio) ? pose.motionRatio.toFixed(3) : 'N/A'}`;
    ctx.font = 'bold 11px Consolas, monospace';
    const bw = ctx.measureText(badge).width + 16;
    ctx.fillStyle = dark ? 'rgba(15,20,30,0.85)' : 'rgba(255,255,255,0.9)';
    ctx.strokeStyle = dark ? '#334155' : '#cbd5e1';
    ctx.lineWidth = 1;
    ctx.fillRect(cssW - bw - 10, 10, bw, 24);
    ctx.strokeRect(cssW - bw - 10, 10, bw, 24);
    ctx.fillStyle = textCol;
    ctx.textAlign = 'right';
    ctx.fillText(badge, cssW - 18, 26);
  }

  // -------- Generate Runnable MATLAB (.m) Script --------
  function generateMatlabScript(result, design) {
    if (!result || !result.ok) return '% Solver did not produce valid data.';
    const st = result.steps;
    const vec = (arr, d = 4) => `[${arr.map((v) => (isFinite(v) ? v.toFixed(d) : 'NaN')).join(', ')}]`;
    const safeName = (design.name || 'Suspension').replace(/'/g, "''");

    return `%% MATLAB Suspension Kinematics Analysis Script
% Generated by Suspension Geometry Analyzer
% Design: ${safeName}
% Type:   ${design.type}
% Date:   ${new Date().toISOString()}
clear; clc; close all;

%% Hardpoint Coordinates [X, Y, Z] in mm
${Object.entries(design.points)
  .map(([k, v]) => `pts.${k} = [${v[0].toFixed(3)}, ${v[1].toFixed(3)}, ${v[2].toFixed(3)}];`)
  .join('\n')}

%% Kinematic Sweep Vectors
wheelTravel_mm = ${vec(st.map((s) => s.wheelTravel), 3)};
camber_deg     = ${vec(st.map((s) => s.camberDeg), 4)};
toe_deg        = ${vec(st.map((s) => s.toeDeg), 4)};
rcHeight_mm    = ${vec(st.map((s) => s.rcHeight), 3)};
motionRatio    = ${vec(st.map((s) => s.motionRatio), 4)};
wheelRate_Nmm  = ${vec(st.map((s) => s.wheelRateNmm), 3)};
caster_deg     = ${vec(st.map((s) => s.casterDeg), 4)};
kpi_deg        = ${vec(st.map((s) => s.kpiDeg), 4)};
scrub_mm       = ${vec(st.map((s) => s.scrubMm), 3)};
trackChange_mm = ${vec(st.map((s) => s.trackChange), 3)};
wheelbase_mm   = ${vec(st.map((s) => s.wheelbaseChange), 3)};

%% 2x3 MATLAB Subplot Figure Dashboard
figure('Name', '${safeName} — Suspension Kinematics', 'Color', 'w', 'Position', [80 80 1280 760]);

subplot(2,3,1);
plot(wheelTravel_mm, camber_deg, 'LineWidth', 2); grid on; grid minor; box on;
xlabel('Wheel Travel [mm]'); ylabel('Camber Angle [deg]');
title('Camber Angle vs. Wheel Travel');

subplot(2,3,2);
plot(wheelTravel_mm, toe_deg, 'Color', [0.8500 0.3250 0.0980], 'LineWidth', 2); grid on; grid minor; box on;
xlabel('Wheel Travel [mm]'); ylabel('Toe Angle [deg]');
title('Bump Steer (Toe) vs. Wheel Travel');

subplot(2,3,3);
plot(wheelTravel_mm, rcHeight_mm, 'Color', [0.4940 0.1840 0.5560], 'LineWidth', 2); grid on; grid minor; box on;
xlabel('Wheel Travel [mm]'); ylabel('Roll Center Height [mm]');
title('Roll Center Height vs. Wheel Travel');

subplot(2,3,4);
yyaxis left; plot(wheelTravel_mm, motionRatio, 'LineWidth', 2); ylabel('Motion Ratio');
yyaxis right; plot(wheelTravel_mm, wheelRate_Nmm, '--', 'LineWidth', 2); ylabel('Wheel Rate [N/mm]');
grid on; grid minor; box on;
xlabel('Wheel Travel [mm]'); title('Motion Ratio & Wheel Rate');

subplot(2,3,5);
yyaxis left; plot(wheelTravel_mm, caster_deg, 'LineWidth', 1.8); hold on;
plot(wheelTravel_mm, kpi_deg, 'LineWidth', 1.8); ylabel('Angle [deg]');
yyaxis right; plot(wheelTravel_mm, scrub_mm, '--', 'LineWidth', 1.8); ylabel('Scrub Radius [mm]');
grid on; grid minor; box on; legend('Caster', 'KPI/SAI', 'Scrub', 'Location', 'best');
xlabel('Wheel Travel [mm]'); title('Kingpin Geometry vs. Travel');

subplot(2,3,6);
yyaxis left; plot(wheelTravel_mm, trackChange_mm, 'LineWidth', 2); ylabel('Track Change \\DeltaY [mm]');
yyaxis right; plot(wheelTravel_mm, wheelbase_mm, '--', 'LineWidth', 2); ylabel('Wheelbase \\DeltaX [mm]');
grid on; grid minor; box on;
xlabel('Wheel Travel [mm]'); title('Track & Wheelbase Change');

sgtitle('${safeName} — Suspension Kinematics Report');
`;
  }

  SA.MATLAB_COLORS = MATLAB_COLORS;
  SA.drawMatlabPlot = drawMatlabPlot;
  SA.buildPlotSpecs = buildPlotSpecs;
  SA.exportSubplotSheetPNG = exportSubplotSheetPNG;
  SA.drawGeometryViewer = drawGeometryViewer;
  SA.generateMatlabScript = generateMatlabScript;
})(window);
