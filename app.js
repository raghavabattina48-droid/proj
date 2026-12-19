/* ============================================================================
 * SuspLab Main Application Controller (app.js)
 * Connects sidebar inputs, file parser, kinematics solver, diagnostics engine,
 * interactive MATLAB plots, 2D/3D animation viewer, and export generators.
 * ========================================================================== */
(function (global) {
  'use strict';

  const SA = global.SuspAnalyzer;

  const state = {
    design: SA.cloneDesign(SA.PRESETS.fsae_wishbone),
    result: null,
    diag: null,
    plotSpecs: [],
    darkPlots: false,
    showGrid: true,
    showMinor: true,
    showMarkers: false,
    diagFilter: 'all',
    activeTab: 'overview',
    viewerView: 'front',
    yaw: 0.65,
    pitch: 0.35,
    showIC: true,
    showLabels: true,
    mirror: true,
    animIdx: 0,
    playing: false,
    animDir: 1,
    animRaf: null,
    lastFrameTime: 0,
    hoverByPlot: {},
    dxfPending: null,
  };

  // -------- DOM Helpers --------
  const $ = (id) => document.getElementById(id);
  const fmt = (v, d = 2) => (isFinite(v) ? v.toFixed(d) : 'N/A');

  function esc(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function downloadText(filename, content, mime = 'text/plain') {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function showStatus(el, msg, ok) {
    el.textContent = msg;
    el.className = 'import-status show ' + (ok ? 'ok' : 'err');
  }

  // -------- Initialize UI --------
  function init() {
    // Populate preset dropdown
    const sel = $('presetSelect');
    Object.values(SA.PRESETS).forEach((p) => {
      const opt = document.createElement('option');
      opt.value = p.id;
      opt.textContent = p.name;
      sel.appendChild(opt);
    });
    sel.addEventListener('change', () => {
      const preset = SA.PRESETS[sel.value];
      if (preset) loadDesign(SA.cloneDesign(preset), `Loaded preset: ${preset.name}`);
    });

    // Top bar buttons
    $('btnTheme').addEventListener('click', () => {
      state.darkPlots = !state.darkPlots;
      $('btnTheme').textContent = state.darkPlots ? 'MATLAB Dark' : 'MATLAB Light';
      renderMatlabPlots();
      renderViewer();
    });
    $('btnExportPNG').addEventListener('click', () => {
      if (state.result && state.result.ok) {
        SA.exportSubplotSheetPNG(state.result, state.design, state.darkPlots);
      }
    });
    $('btnSheetPNG').addEventListener('click', () => {
      if (state.result && state.result.ok) {
        SA.exportSubplotSheetPNG(state.result, state.design, state.darkPlots);
      }
    });
    $('btnExportM').addEventListener('click', exportMatlabFile);
    $('btnDlM').addEventListener('click', exportMatlabFile);
    $('btnExportCSV').addEventListener('click', exportCSVFile);
    $('btnExportJSON').addEventListener('click', () => {
      downloadText(
        `${safeSlug()}.json`,
        JSON.stringify(state.design, null, 2),
        'application/json'
      );
    });

    // Tabs
    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.activeTab = btn.dataset.tab;
        document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b === btn));
        document.querySelectorAll('.tab-content').forEach((c) => c.classList.toggle('active', c.id === 'tab-' + state.activeTab));
        if (state.activeTab === 'plots') setTimeout(renderMatlabPlots, 10);
        if (state.activeTab === 'viewer') setTimeout(renderViewer, 10);
      });
    });

    // File Drag/Drop & Browse
    const dz = $('dropzone');
    const fi = $('fileInput');
    dz.addEventListener('click', () => fi.click());
    dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('dragover'); });
    dz.addEventListener('dragleave', () => dz.classList.remove('dragover'));
    dz.addEventListener('drop', (e) => {
      e.preventDefault();
      dz.classList.remove('dragover');
      if (e.dataTransfer.files && e.dataTransfer.files[0]) handleFile(e.dataTransfer.files[0]);
    });
    fi.addEventListener('change', () => {
      if (fi.files && fi.files[0]) handleFile(fi.files[0]);
      fi.value = '';
    });

    // Import helper buttons
    $('btnOpenSW').addEventListener('click', () => openCadGuide('solidworks'));
    $('btnOpenANSYS').addEventListener('click', () => openCadGuide('ansys'));
    $('btnCloseCadGuide').addEventListener('click', () => $('cadGuideModal').classList.remove('open'));
    $('btnLoadCadSample').addEventListener('click', loadBuiltInCadSample);

    const cdz = $('cadDropzone');
    const cfi = $('cadFileInput');
    cdz.addEventListener('click', () => cfi.click());
    cdz.addEventListener('dragover', (e) => { e.preventDefault(); cdz.classList.add('dragover'); });
    cdz.addEventListener('dragleave', () => cdz.classList.remove('dragover'));
    cdz.addEventListener('drop', (e) => {
      e.preventDefault();
      cdz.classList.remove('dragover');
      if (e.dataTransfer.files && e.dataTransfer.files[0]) handleFile(e.dataTransfer.files[0], true);
    });
    cfi.addEventListener('change', () => {
      if (cfi.files && cfi.files[0]) handleFile(cfi.files[0], true);
      cfi.value = '';
    });

    // Populate axis dropdowns
    const axisOpts = Object.values(SA.AXIS_PRESETS)
      .map((a) => `<option value="${a.id}">${esc(a.label)}</option>`)
      .join('');
    $('cadGuideAxis').innerHTML = axisOpts;
    $('mapperAxis').innerHTML = axisOpts;

    $('btnLoadFaulty').addEventListener('click', () => {
      $('presetSelect').value = 'faulty_demo';
      loadDesign(SA.cloneDesign(SA.PRESETS.faulty_demo), 'Loaded intentionally flawed demo to showcase error detection.');
      document.querySelector('.tab-btn[data-tab="overview"]').click();
    });
    $('btnSampleCSV').addEventListener('click', () => {
      const lines = [
        `name = ${state.design.name}`,
        `type = ${state.design.type}`,
        'unit = mm',
        'Point, X, Y, Z',
        ...Object.entries(state.design.points).map(([k, v]) => `${k}, ${v[0]}, ${v[1]}, ${v[2]}`),
      ];
      downloadText('suspension_template.csv', lines.join('\n'), 'text/csv');
    });

    // Paste Modal
    $('btnPasteModal').addEventListener('click', () => {
      $('pasteStatus').className = 'import-status';
      $('pasteModal').classList.add('open');
    });
    $('btnClosePaste').addEventListener('click', () => $('pasteModal').classList.remove('open'));
    $('btnPasteSample').addEventListener('click', () => {
      const d = SA.PRESETS.fsae_wishbone;
      $('pasteTextarea').value = [
        `name = Custom Pasted Wishbone`,
        `type = ${d.type}`,
        `unit = mm`,
        `Point, X, Y, Z`,
        ...Object.entries(d.points).map(([k, v]) => `${k}, ${v[0]}, ${v[1]}, ${v[2]}`),
      ].join('\n');
    });
    $('btnApplyPaste').addEventListener('click', () => {
      const txt = $('pasteTextarea').value;
      const parsed = SA.parseDesignInput(txt, 'paste.txt', $('importUnit').value);
      if (!parsed.ok) {
        showStatus($('pasteStatus'), parsed.note, false);
        return;
      }
      applyParsedDesign(parsed);
      $('pasteModal').classList.remove('open');
    });

    // CAD / FEA Mapper Modal controls
    $('btnCloseDxf').addEventListener('click', () => $('dxfModal').classList.remove('open'));
    $('btnCancelMapper').addEventListener('click', () => $('dxfModal').classList.remove('open'));
    $('btnApplyDxf').addEventListener('click', applyDxfMapping);
    $('mapperAxis').addEventListener('change', renderMapperRows);
    $('mapperUnit').addEventListener('change', renderMapperRows);
    $('mapperSearch').addEventListener('input', renderMapperRows);

    // Design form inputs
    $('designName').addEventListener('input', () => {
      state.design.name = $('designName').value;
      runAnalysis();
    });
    $('suspType').addEventListener('change', () => {
      const newType = $('suspType').value;
      state.design.type = newType;
      // Ensure required points exist with sensible defaults
      const req = SA.getRequiredPoints(newType);
      const fallback = Object.values(SA.PRESETS).find((p) => p.type === newType);
      for (const k of req) {
        if (!state.design.points[k]) {
          state.design.points[k] = fallback && fallback.points[k] ? [...fallback.points[k]] : [0, 300, 200];
        }
      }
      syncHardpointTable();
      runAnalysis();
    });

    const paramBindings = [
      ['pWheelRadius', 'wheelRadius'],
      ['pTireWidth', 'tireWidth'],
      ['pStaticCamber', 'staticCamberDeg'],
      ['pStaticToe', 'staticToeDeg'],
      ['pJounce', 'jounceTravelMm'],
      ['pRebound', 'reboundTravelMm'],
      ['pSpringRate', 'springRateNmm'],
      ['pSprungMass', 'sprungMassKg'],
      ['pWheelbase', 'wheelbaseMm'],
      ['pCGHeight', 'cgHeightMm'],
    ];
    paramBindings.forEach(([id, key]) => {
      $(id).addEventListener('input', () => {
        const val = parseFloat($(id).value);
        if (isFinite(val)) {
          state.design.params[key] = val;
          runAnalysis();
        }
      });
    });

    // Diagnostic filter pills
    document.querySelectorAll('.filter-pills .btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.diagFilter = btn.dataset.filter;
        document.querySelectorAll('.filter-pills .btn').forEach((b) => b.classList.toggle('active', b === btn));
        renderDiagnostics();
      });
    });

    // Plot toggles
    $('chkGrid').addEventListener('change', (e) => { state.showGrid = e.target.checked; renderMatlabPlots(); });
    $('chkMinor').addEventListener('change', (e) => { state.showMinor = e.target.checked; renderMatlabPlots(); });
    $('chkMarkers').addEventListener('change', (e) => { state.showMarkers = e.target.checked; renderMatlabPlots(); });

    // Viewer controls
    document.querySelectorAll('[data-view]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.viewerView = btn.dataset.view;
        document.querySelectorAll('[data-view]').forEach((b) => b.classList.toggle('active', b === btn));
        renderViewer();
      });
    });
    $('chkIC').addEventListener('change', (e) => { state.showIC = e.target.checked; renderViewer(); });
    $('chkLabels').addEventListener('change', (e) => { state.showLabels = e.target.checked; renderViewer(); });
    $('chkMirror').addEventListener('change', (e) => { state.mirror = e.target.checked; renderViewer(); });

    $('animSlider').addEventListener('input', (e) => {
      state.animIdx = parseInt(e.target.value, 10) || 0;
      renderViewer();
    });
    $('btnResetPose').addEventListener('click', () => {
      stopAnimation();
      if (state.result && state.result.ok) {
        state.animIdx = state.result.staticIdx;
        $('animSlider').value = state.animIdx;
        renderViewer();
      }
    });
    $('btnPlay').addEventListener('click', () => {
      if (state.playing) stopAnimation();
      else startAnimation();
    });

    // 3D Orbit mouse drag
    const vc = $('viewerCanvas');
    let dragging = false, lastX = 0, lastY = 0;
    vc.addEventListener('mousedown', (e) => {
      if (state.viewerView !== '3d') return;
      dragging = true; lastX = e.clientX; lastY = e.clientY;
    });
    window.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      state.yaw += (e.clientX - lastX) * 0.008;
      state.pitch = Math.max(-1.2, Math.min(1.2, state.pitch + (e.clientY - lastY) * 0.008));
      lastX = e.clientX; lastY = e.clientY;
      renderViewer();
    });
    window.addEventListener('mouseup', () => { dragging = false; });

    // Copy buttons
    $('btnCopyCSV').addEventListener('click', () => copyText(buildCSVString(), $('btnCopyCSV'), 'Copied!'));
    $('btnCopyM').addEventListener('click', () => copyText($('matlabCodeBox').textContent, $('btnCopyM'), 'Copied!'));

    // Window resize re-render
    window.addEventListener('resize', () => {
      if (state.activeTab === 'plots') renderMatlabPlots();
      if (state.activeTab === 'viewer') renderViewer();
    });

    // Initial load
    loadDesign(SA.cloneDesign(SA.PRESETS.fsae_wishbone));
  }

  function safeSlug() {
    return (state.design.name || 'suspension').replace(/[^a-z0-9_-]+/gi, '_').replace(/^_|_$/g, '');
  }

  function copyText(txt, btn, okLabel) {
    if (!txt) return;
    navigator.clipboard?.writeText(txt).then(() => {
      const orig = btn.textContent;
      btn.textContent = okLabel;
      setTimeout(() => (btn.textContent = orig), 1200);
    });
  }

  function handleFile(file, fromGuide = false) {
    const reader = new FileReader();
    reader.onload = () => {
      const parsed = SA.parseDesignInput(String(reader.result || ''), file.name, $('importUnit').value);
      if (!parsed.ok) {
        showStatus(fromGuide ? $('cadGuideStatus') : $('importStatus'), parsed.note, false);
        return;
      }
      if (fromGuide) $('cadGuideModal').classList.remove('open');
      if (['DXF', 'STEP', 'IGES', 'SLDCRV', 'STL', 'APDL/CDB', 'XML'].includes(parsed.format)) {
        const preferredAxis = fromGuide ? $('cadGuideAxis').value : (parsed.defaultAxis || 'z_up');
        openDxfMapper(parsed, file.name, preferredAxis);
        return;
      }
      applyParsedDesign(parsed);
    };
    reader.readAsText(file);
  }

  const CAD_GUIDES = {
    solidworks: {
      title: 'Import from SolidWorks',
      accept: '.step,.stp,.iges,.igs,.sldcrv,.xyz,.stl,.dxf,.csv,.txt,.sldprt,.sldasm',
      dropMain: 'Drop your SolidWorks export file here or click to browse',
      dropSub: 'Supports .STEP / .STP, .IGES / .IGS, .SLDCRV / .XYZ, .DXF, .STL (ASCII), .CSV',
      defaultAxis: 'sw_y_up',
      html: `
        <strong>Recommended SolidWorks Export Methods:</strong>
        <ol>
          <li><strong>3D CAD (Best):</strong> <code>File → Save As → STEP AP214 (.step)</code> or <code>IGES (.igs)</code>. Name sketch points <code>UF, UR, UBJ, LF, LR, LBJ, TRI, TRO, WC, SHK_TOP, SHK_BOT</code> for automatic mapping!</li>
          <li><strong>Hardpoint List:</strong> Use <code>Insert → Curve → Curve Through XYZ Points</code> and export as <code>.sldcrv</code> / <code>.txt</code> / <code>.csv</code>.</li>
          <li><strong>2D Layout:</strong> Export Front/Side sketch as <code>.dxf</code>.</li>
        </ol>
        <div style="margin-top:6px;font-size:11px;color:#93a4bc;">Note: SolidWorks defaults to <strong>Y-Up</strong>, while vehicles use <strong>Z-Up</strong>. Select the axis frame below to auto-swap Y &amp; Z cleanly.</div>
      `,
    },
    ansys: {
      title: 'Import from ANSYS Mechanical / APDL / Workbench',
      accept: '.cdb,.inp,.mac,.dat,.anf,.xml,.csv,.txt,.step,.stp,.iges,.igs,.wbpj,.wbpz,.rst',
      dropMain: 'Drop your ANSYS export file here or click to browse',
      dropSub: 'Supports .CDB, .INP, .MAC, .DAT, .ANF, .XML, .CSV (X/Y/Z Location), .STEP/.IGES',
      defaultAxis: 'z_up',
      html: `
        <strong>Recommended ANSYS Export Methods:</strong>
        <ol>
          <li><strong>Mesh / Named Selections (Best):</strong> In ANSYS Mechanical, create Named Selections (<code>UF, UR, UBJ, LF, LR, LBJ, TRI, TRO, WC</code>) and export via <code>Write Input File (.cdb / .inp / .dat)</code>. SuspLab automatically extracts node centroids from <code>CMBLOCK</code>!</li>
          <li><strong>Locations Table:</strong> Right-click a Named Selection / Coordinate Probe → <code>Export Text / CSV</code> (units like <code>(mm)</code> or <code>(m)</code> are auto-detected from column headers).</li>
          <li><strong>Workbench XML / SpaceClaim:</strong> Export coordinate XML or SpaceClaim <code>.step/.igs</code>.</li>
        </ol>
      `,
    },
  };

  function openCadGuide(kind) {
    const g = CAD_GUIDES[kind];
    if (!g) return;
    state.activeCadGuide = kind;
    $('cadGuideTitle').textContent = g.title;
    $('cadGuideSteps').innerHTML = g.html;
    $('cadDropMain').textContent = g.dropMain;
    $('cadDropSub').textContent = g.dropSub;
    $('cadFileInput').accept = g.accept;
    $('cadGuideAxis').value = g.defaultAxis;
    $('cadGuideStatus').className = 'import-status';
    $('btnLoadCadSample').textContent = kind === 'solidworks' ? 'Test Sample SolidWorks STEP' : 'Test Sample ANSYS CDB';
    $('cadGuideModal').classList.add('open');
  }

  function loadBuiltInCadSample() {
    const kind = state.activeCadGuide;
    let filename, content;
    if (kind === 'solidworks') {
      filename = 'sample_solidworks_front_wishbone.step';
      // SolidWorks Y-Up coordinates (X rearward, Y UP, Z outboard)
      content = [
        'ISO-10303-21;',
        'HEADER;',
        "FILE_DESCRIPTION(('SolidWorks Suspension Hardpoints'),'2;1');",
        "FILE_NAME('front_wishbone.step','2026-12-20T00:00:00',('Engineer'),('SuspLab'),'SW','SolidWorks','');",
        "FILE_SCHEMA(('AP214_IS'));",
        'ENDSEC;',
        'DATA;',
        "#1 = (LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.));",
        "#10 = CARTESIAN_POINT('UF',(-120.0, 292.0, 290.0));",
        "#11 = CARTESIAN_POINT('UR',(135.0, 300.0, 290.0));",
        "#12 = CARTESIAN_POINT('UBJ',(18.0, 325.0, 530.0));",
        "#13 = CARTESIAN_POINT('LF',(-155.0, 118.0, 225.0));",
        "#14 = CARTESIAN_POINT('LR',(145.0, 122.0, 225.0));",
        "#15 = CARTESIAN_POINT('LBJ',(-4.0, 125.0, 558.0));",
        "#16 = CARTESIAN_POINT('TRI',(95.0, 154.3, 240.0));",
        "#17 = CARTESIAN_POINT('TRO',(95.0, 165.0, 535.0));",
        "#18 = CARTESIAN_POINT('SHK_TOP',(10.0, 445.0, 275.0));",
        "#19 = CARTESIAN_POINT('SHK_BOT',(0.0, 130.0, 465.0));",
        "#20 = CARTESIAN_POINT('WC',(0.0, 228.6, 600.0));",
        'ENDSEC;',
        'END-ISO-10303-21;',
      ].join('\n');
    } else {
      filename = 'sample_ansys_suspension.cdb';
      content = [
        '/TITLE, ANSYS Suspension Hardpoint Export',
        '/UNITS,MPA',
        'NBLOCK,3,,11',
        '(3i9,6e20.13e3)',
        '        1        0        0  -1.2000000000000E+02   2.9000000000000E+02   2.9200000000000E+02',
        '        2        0        0   1.3500000000000E+02   2.9000000000000E+02   3.0000000000000E+02',
        '        3        0        0   1.8000000000000E+01   5.3000000000000E+02   3.2500000000000E+02',
        '        4        0        0  -1.5500000000000E+02   2.2500000000000E+02   1.1800000000000E+02',
        '        5        0        0   1.4500000000000E+02   2.2500000000000E+02   1.2200000000000E+02',
        '        6        0        0  -4.0000000000000E+00   5.5800000000000E+02   1.2500000000000E+02',
        '        7        0        0   9.5000000000000E+01   2.4000000000000E+02   1.5430000000000E+02',
        '        8        0        0   9.5000000000000E+01   5.3500000000000E+02   1.6500000000000E+02',
        '        9        0        0   1.0000000000000E+01   2.7500000000000E+02   4.4500000000000E+02',
        '       10        0        0   0.0000000000000E+00   4.6500000000000E+02   1.3000000000000E+02',
        '       11        0        0   0.0000000000000E+00   6.0000000000000E+02   2.2860000000000E+02',
        '-1',
        'CMBLOCK,UF,NODE,1',
        '(8i10)',
        '         1',
        'CMBLOCK,UR,NODE,1',
        '(8i10)',
        '         2',
        'CMBLOCK,UBJ,NODE,1',
        '(8i10)',
        '         3',
        'CMBLOCK,LF,NODE,1',
        '(8i10)',
        '         4',
        'CMBLOCK,LR,NODE,1',
        '(8i10)',
        '         5',
        'CMBLOCK,LBJ,NODE,1',
        '(8i10)',
        '         6',
        'CMBLOCK,TRI,NODE,1',
        '(8i10)',
        '         7',
        'CMBLOCK,TRO,NODE,1',
        '(8i10)',
        '         8',
        'CMBLOCK,SHK_TOP,NODE,1',
        '(8i10)',
        '         9',
        'CMBLOCK,SHK_BOT,NODE,1',
        '(8i10)',
        '        10',
        'CMBLOCK,WC,NODE,1',
        '(8i10)',
        '        11',
      ].join('\n');
    }
    const parsed = SA.parseDesignInput(content, filename, 'mm');
    $('cadGuideModal').classList.remove('open');
    openDxfMapper(parsed, filename, $('cadGuideAxis').value);
  }

  function applyParsedDesign(parsed) {
    const newType = parsed.type || state.design.type;
    const basePreset = Object.values(SA.PRESETS).find((p) => p.type === newType) || SA.PRESETS.fsae_wishbone;
    const mergedPoints = { ...SA.cloneDesign(basePreset.points), ...parsed.points };
    const mergedParams = { ...state.design.params, ...(parsed.meta || {}) };
    const name = (parsed.meta && parsed.meta.name) || 'Imported Design';
    delete mergedParams.name;
    delete mergedParams.type;

    state.design = {
      name,
      type: newType,
      params: mergedParams,
      points: mergedPoints,
    };
    syncInputsFromDesign();
    syncHardpointTable();
    runAnalysis();
    showStatus($('importStatus'), parsed.note, true);
  }

  function openDxfMapper(parsed, filename, preferredAxis) {
    // Store per-row assignments so searching/filtering or changing axis preserves user choices
    const assignments = {};
    parsed.unmapped.forEach((item, idx) => {
      assignments[idx] = item.suggested || SA.matchPointName(item.name || item.layer) || '';
    });
    state.dxfPending = { parsed, filename, assignments };
    $('mapperTitle').textContent = `${parsed.source || 'CAD / FEA'} Hardpoint Mapper (${parsed.format})`;
    $('dxfSummary').textContent = parsed.note + ' Confirm axis frame, units, and hardpoint assignments below:';
    $('mapperAxis').value = preferredAxis || parsed.defaultAxis || 'z_up';
    $('mapperUnit').value = parsed.unit || $('importUnit').value || 'mm';
    $('mapperSearch').value = '';
    renderMapperRows();
    $('dxfModal').classList.add('open');
  }

  function renderMapperRows() {
    if (!state.dxfPending) return;
    const { parsed, assignments } = state.dxfPending;
    const axisId = $('mapperAxis').value || 'z_up';
    const unit = $('mapperUnit').value || 'mm';
    const factor = SA.UNIT_TO_MM[unit] || 1;
    const q = ($('mapperSearch').value || '').trim().toLowerCase();

    const tbody = $('dxfTableBody');
    tbody.innerHTML = '';
    const allPts = ['', ...Object.keys(SA.POINT_LABELS)];
    let mappedCount = 0;
    Object.values(assignments).forEach((v) => { if (v) mappedCount++; });
    let shown = 0;

    parsed.unmapped.forEach((item, idx) => {
      const labelTxt = `${item.name || ''} ${item.layer || ''} ${item.type || ''}`;
      if (q && !labelTxt.toLowerCase().includes(q)) return;
      shown++;
      const curKey = assignments[idx] || '';
      const tp = SA.applyAxisPreset(item.p, axisId).map((v) => v * factor);
      const tr = document.createElement('tr');
      const opts = allPts
        .map((k) => `<option value="${k}" ${k === curKey ? 'selected' : ''}>${k || '(ignore)'}</option>`)
        .join('');
      tr.innerHTML = `
        <td><select data-dxf-idx="${idx}" style="background:#0f151f;color:#cfe3ff;border:1px solid #304058;border-radius:4px;padding:3px;font-family:var(--mono);font-size:11px;">${opts}</select></td>
        <td style="font-size:11px;color:#cbd5e1;"><strong>${esc(item.name || item.layer)}</strong> <span style="color:#7c8ba6">(${esc(item.layer || item.type)})</span></td>
        <td style="font-family:var(--mono);text-align:right">${tp[0].toFixed(1)}</td>
        <td style="font-family:var(--mono);text-align:right">${tp[1].toFixed(1)}</td>
        <td style="font-family:var(--mono);text-align:right">${tp[2].toFixed(1)}</td>
      `;
      tbody.appendChild(tr);
    });

    tbody.querySelectorAll('[data-dxf-idx]').forEach((sel) => {
      sel.addEventListener('change', () => {
        assignments[parseInt(sel.dataset.dxfIdx, 10)] = sel.value;
        let mc = 0;
        Object.values(assignments).forEach((v) => { if (v) mc++; });
        $('mapperCount').textContent = `Showing ${shown} / ${parsed.unmapped.length} • ${mc} mapped`;
      });
    });

    $('mapperCount').textContent = `Showing ${shown} / ${parsed.unmapped.length} • ${mappedCount} mapped`;
  }

  function applyDxfMapping() {
    if (!state.dxfPending) return;
    const { parsed, filename, assignments } = state.dxfPending;
    const axisId = $('mapperAxis').value || 'z_up';
    const unit = $('mapperUnit').value || 'mm';
    const factor = SA.UNIT_TO_MM[unit] || 1;
    const mapped = {};
    for (const [idxStr, k] of Object.entries(assignments)) {
      if (!k) continue;
      const rawP = parsed.unmapped[parseInt(idxStr, 10)].p;
      const tp = SA.applyAxisPreset(rawP, axisId);
      mapped[k] = [tp[0] * factor, tp[1] * factor, tp[2] * factor];
    }
    const keys = new Set(Object.keys(mapped));
    let detectedType = state.design.type;
    if (keys.has('BELL_PIVOT') || keys.has('PR_BOT')) detectedType = 'pushrod_wishbone';
    else if (keys.has('ST') && !keys.has('UBJ')) detectedType = 'macpherson';
    else if ((keys.has('AF') || keys.has('AR')) && !keys.has('LBJ')) detectedType = 'trailing_arm';
    else if (keys.has('UBJ') && keys.has('LBJ')) detectedType = 'double_wishbone';

    $('dxfModal').classList.remove('open');
    applyParsedDesign({
      ok: true,
      points: mapped,
      type: detectedType,
      meta: { name: filename.replace(/\.(dxf|step|stp|iges|igs|sldcrv|xyz|stl|cdb|inp|mac|dat|anf|xml)$/i, '') },
      note: `Imported ${Object.keys(mapped).length} mapped hardpoint(s) from ${parsed.source || parsed.format} (${unit}, ${axisId}).`,
    });
  }

  function loadDesign(design, statusMsg) {
    state.design = design;
    syncInputsFromDesign();
    syncHardpointTable();
    runAnalysis();
    if (statusMsg) showStatus($('importStatus'), statusMsg, true);
  }

  function syncInputsFromDesign() {
    const d = state.design;
    const prm = d.params;
    $('designName').value = d.name || '';
    $('suspType').value = d.type;
    $('pWheelRadius').value = prm.wheelRadius;
    $('pTireWidth').value = prm.tireWidth;
    $('pStaticCamber').value = prm.staticCamberDeg;
    $('pStaticToe').value = prm.staticToeDeg;
    $('pJounce').value = prm.jounceTravelMm;
    $('pRebound').value = prm.reboundTravelMm;
    $('pSpringRate').value = prm.springRateNmm;
    $('pSprungMass').value = prm.sprungMassKg;
    $('pWheelbase').value = prm.wheelbaseMm;
    $('pCGHeight').value = prm.cgHeightMm;
  }

  function syncHardpointTable() {
    const body = $('hpTableBody');
    body.innerHTML = '';
    const req = SA.getRequiredPoints(state.design.type);
    req.forEach((k) => {
      if (!state.design.points[k]) state.design.points[k] = [0, 0, 0];
      const pt = state.design.points[k];
      const tr = document.createElement('tr');
      const label = SA.POINT_LABELS[k] || k;
      tr.innerHTML = `
        <td class="hp-code" title="${esc(label)}">${k}</td>
        <td><input type="number" step="0.5" data-hp="${k}" data-axis="0" value="${pt[0]}" /></td>
        <td><input type="number" step="0.5" data-hp="${k}" data-axis="1" value="${pt[1]}" /></td>
        <td><input type="number" step="0.5" data-hp="${k}" data-axis="2" value="${pt[2]}" /></td>
      `;
      body.appendChild(tr);
    });
    body.querySelectorAll('input').forEach((inp) => {
      inp.addEventListener('input', () => {
        const val = parseFloat(inp.value);
        if (isFinite(val)) {
          state.design.points[inp.dataset.hp][parseInt(inp.dataset.axis, 10)] = val;
          runAnalysis();
        }
      });
    });
  }

  // -------- Run Solver + Diagnostics + Re-Render All Views --------
  function runAnalysis() {
    state.result = SA.solveSuspension(state.design);
    state.diag = SA.analyzeDesign(state.design, state.result);
    state.plotSpecs = SA.buildPlotSpecs(state.result, state.design);

    if (state.result.ok && state.result.steps.length) {
      const slider = $('animSlider');
      slider.max = String(state.result.steps.length - 1);
      state.animIdx = state.result.staticIdx;
      slider.value = String(state.animIdx);
    }

    renderDiagnostics();
    renderDataAndScript();
    if (state.activeTab === 'plots') renderMatlabPlots();
    if (state.activeTab === 'viewer') renderViewer();
  }

  // -------- Render Tab 1: Overview & Diagnostics --------
  function renderDiagnostics() {
    const diag = state.diag;
    const res = state.result;

    // Tab badges
    const bc = $('badgeCrit'), bw = $('badgeWarn');
    bc.style.display = diag.counts.critical ? 'inline-block' : 'none';
    bc.textContent = diag.counts.critical;
    bw.style.display = diag.counts.warning ? 'inline-block' : 'none';
    bw.textContent = diag.counts.warning;

    // Score ring
    const col = diag.score >= 82 ? '#38b263' : diag.score >= 65 ? '#eab308' : '#ef4444';
    $('scoreRing').style.background = `conic-gradient(${col} ${diag.score * 3.6}deg, #222e42 0deg)`;
    $('scoreNum').textContent = diag.score;
    $('scoreNum').style.color = col;
    $('scoreGrade').textContent = diag.grade;
    $('scoreCounts').innerHTML = `
      <span class="sev-pill critical">${diag.counts.critical} Critical</span>
      <span class="sev-pill warning">${diag.counts.warning} Warn</span>
      <span class="sev-pill pass">${diag.counts.pass} Pass</span>
    `;

    $('execSummary').textContent = diag.summaryText;

    // Subscores
    const subLabels = [
      ['geometry', 'Geometry'],
      ['camber', 'Camber'],
      ['steering', 'Steering'],
      ['rollCenter', 'Roll Ctr'],
      ['springDamper', 'Spring/MR'],
    ];
    $('subscoreGrid').innerHTML = subLabels
      .map(([k, lbl]) => {
        const v = Math.round(diag.subScores[k]);
        const c = v >= 82 ? '#38b263' : v >= 65 ? '#eab308' : '#ef4444';
        return `
          <div class="subscore">
            <div class="subscore-head"><span>${lbl}</span><strong style="color:${c}">${v}</strong></div>
            <div class="subscore-bar"><div class="subscore-fill" style="width:${v}%;background:${c}"></div></div>
          </div>
        `;
      })
      .join('');

    // KPI Grid
    const kpiGrid = $('kpiGrid');
    if (!res.ok || !res.summary) {
      kpiGrid.innerHTML = '';
    } else {
      const s = res.summary;
      const items = [
        ['Static Camber', `${fmt(s.staticCamberDeg, 2)}°`, `Gain ${fmt(s.camberGainDegPerM, 1)} °/m`],
        ['Bump Steer', isFinite(s.bumpSteerAtStaticDegPerM) ? `${fmt(s.bumpSteerAtStaticDegPerM, 2)} °/m` : 'N/A', `Span ${fmt(s.toeRangeDeg, 2)}°`],
        ['Roll Center Z', `${fmt(s.staticRcHeightMm, 1)} mm`, `Shift ${fmt(s.rcMigrationMm, 1)} mm`],
        ['FVSA Length', `${fmt(s.staticFvsaMm, 0)} mm`, 'Front-view swing arm'],
        ['Caster', isFinite(s.staticCasterDeg) ? `${fmt(s.staticCasterDeg, 2)}°` : 'N/A', `Trail ${fmt(s.staticTrailMm, 1)} mm`],
        ['KPI / SAI', isFinite(s.staticKpiDeg) ? `${fmt(s.staticKpiDeg, 2)}°` : 'N/A', `Scrub ${fmt(s.staticScrubMm, 1)} mm`],
        ['Motion Ratio', `${fmt(s.staticMotionRatio, 3)}`, `ΔMR ${fmt(s.mrProgression, 3)}`],
        ['Wheel Rate', `${fmt(s.staticWheelRateNmm, 1)} N/mm`, `Freq ${fmt(s.staticNatFreqHz, 2)} Hz`],
        ['Track Change', `${fmt(s.trackChangeTotalMm, 1)} mm`, `Track ${fmt(s.fullTrackMm, 0)} mm`],
        ['Anti-Dive/Squat', isFinite(s.staticAntiPct) ? `${fmt(s.staticAntiPct, 1)}%` : 'N/A', `SVSA ${fmt(s.staticSvsaMm, 0)} mm`],
      ];
      kpiGrid.innerHTML = items
        .map(
          ([lbl, val, sub]) => `
            <div class="kpi">
              <div class="kpi-label">${lbl}</div>
              <div class="kpi-val">${val}</div>
              <div class="kpi-sub">${sub}</div>
            </div>
          `
        )
        .join('');
    }

    // Filtered findings
    const filtered = diag.findings.filter(
      (f) => state.diagFilter === 'all' || f.severity === state.diagFilter
    );
    $('findingList').innerHTML = filtered.length
      ? filtered
          .map(
            (f) => `
              <div class="finding ${f.severity}">
                <div class="finding-head">
                  <div class="finding-title-wrap">
                    <span class="sev-pill ${f.severity}">${f.severity}</span>
                    <span class="finding-title">${esc(f.title)}</span>
                  </div>
                  <span class="finding-metric">${esc(f.metric)} <span style="color:var(--muted)">| Target: ${esc(f.target)}</span></span>
                </div>
                <div class="finding-body">
                  <div class="finding-row"><strong>Outcome:</strong> ${esc(f.explanation)}</div>
                  <div class="finding-row"><strong>Physical Cause:</strong> ${esc(f.cause)}</div>
                  ${f.severity !== 'pass' ? `<div class="finding-fix"><strong>Recommended Fix:</strong> ${esc(f.fix)}</div>` : ''}
                </div>
              </div>
            `
          )
          .join('')
      : `<div class="card" style="text-align:center;color:var(--muted)">No findings match the selected filter.</div>`;
  }

  // -------- Render Tab 2: MATLAB Subplot Grid --------
  function renderMatlabPlots() {
    const grid = $('matlabGrid');
    if (!state.result || !state.result.ok || !state.plotSpecs.length) {
      grid.innerHTML = `<div class="card" style="grid-column:1/-1;text-align:center;color:#fca5a5;">Cannot generate MATLAB graphs — fix critical geometry input errors first.</div>`;
      return;
    }

    // Rebuild cards only if count/ids changed
    const sig = state.plotSpecs.map((s) => s.id).join(',') + ':' + (state.darkPlots ? 'd' : 'l');
    if (grid.dataset.sig !== sig) {
      grid.dataset.sig = sig;
      grid.innerHTML = state.plotSpecs
        .map(
          (sp, i) => `
            <div class="fig-card ${state.darkPlots ? 'dark-fig' : ''} ${i === 6 ? 'full-span' : ''}">
              <div class="fig-chrome">
                <span>Figure ${i + 1}: ${esc(sp.title)}</span>
                <button class="btn btn-sm" data-dl-fig="${sp.id}" style="padding:1px 7px;font-size:10px;">Save PNG</button>
              </div>
              <div class="fig-canvas-wrap">
                <canvas id="plot_${sp.id}"></canvas>
              </div>
              <div class="fig-caption">${esc(sp.caption || '')}</div>
            </div>
          `
        )
        .join('');

      // Attach hover data cursor & PNG export per plot
      state.plotSpecs.forEach((sp) => {
        const cv = $('plot_' + sp.id);
        cv.addEventListener('mousemove', (e) => {
          const rect = cv.getBoundingClientRect();
          state.hoverByPlot[sp.id] = { x: e.clientX - rect.left, y: e.clientY - rect.top };
          SA.drawMatlabPlot(cv, sp, {
            dark: state.darkPlots,
            showGrid: state.showGrid,
            showMinor: state.showMinor,
            showMarkers: state.showMarkers,
            hover: state.hoverByPlot[sp.id],
          });
        });
        cv.addEventListener('mouseleave', () => {
          state.hoverByPlot[sp.id] = null;
          SA.drawMatlabPlot(cv, sp, {
            dark: state.darkPlots,
            showGrid: state.showGrid,
            showMinor: state.showMinor,
            showMarkers: state.showMarkers,
          });
        });
      });

      grid.querySelectorAll('[data-dl-fig]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const sp = state.plotSpecs.find((s) => s.id === btn.dataset.dlFig);
          if (!sp) return;
          const tmp = document.createElement('canvas');
          SA.drawMatlabPlot(tmp, sp, {
            width: 960,
            height: 600,
            dpr: 2,
            dark: state.darkPlots,
            showGrid: state.showGrid,
            showMinor: state.showMinor,
            showMarkers: state.showMarkers,
          });
          const a = document.createElement('a');
          a.download = `${safeSlug()}_${sp.id}.png`;
          a.href = tmp.toDataURL('image/png');
          a.click();
        });
      });
    }

    // Draw all canvases
    state.plotSpecs.forEach((sp) => {
      const cv = $('plot_' + sp.id);
      if (cv) {
        SA.drawMatlabPlot(cv, sp, {
          dark: state.darkPlots,
          showGrid: state.showGrid,
          showMinor: state.showMinor,
          showMarkers: state.showMarkers,
          hover: state.hoverByPlot[sp.id] || null,
        });
      }
    });
  }

  // -------- Render Tab 3: Interactive 2D/3D Viewer --------
  function renderViewer() {
    if (!state.result || !state.result.ok || !state.result.steps.length) return;
    const steps = state.result.steps;
    const idx = Math.max(0, Math.min(steps.length - 1, state.animIdx));
    const pose = steps[idx];
    $('animVal').textContent = `${pose.wheelTravel >= 0 ? '+' : ''}${pose.wheelTravel.toFixed(1)} mm`;

    SA.drawGeometryViewer($('viewerCanvas'), pose, state.design, {
      dark: state.darkPlots,
      view: state.viewerView,
      yaw: state.yaw,
      pitch: state.pitch,
      showIC: state.showIC,
      showLabels: state.showLabels,
      mirror: state.mirror,
    });

    const camSpec = state.plotSpecs.find((s) => s.id === 'camber');
    const toeSpec = state.plotSpecs.find((s) => s.id === 'bumpsteer');
    if (camSpec) {
      SA.drawMatlabPlot($('miniCamberCanvas'), { ...camSpec, title: '' }, {
        dark: state.darkPlots, showGrid: true, showMinor: false, activeX: pose.wheelTravel,
      });
    }
    if (toeSpec) {
      SA.drawMatlabPlot($('miniToeCanvas'), { ...toeSpec, title: '' }, {
        dark: state.darkPlots, showGrid: true, showMinor: false, activeX: pose.wheelTravel,
      });
    }
  }

  function startAnimation() {
    if (!state.result || !state.result.ok) return;
    state.playing = true;
    $('btnPlay').textContent = 'Pause';
    state.lastFrameTime = performance.now();
    const tick = (now) => {
      if (!state.playing) return;
      if (now - state.lastFrameTime > 38) {
        state.lastFrameTime = now;
        const max = state.result.steps.length - 1;
        state.animIdx += state.animDir;
        if (state.animIdx >= max) { state.animIdx = max; state.animDir = -1; }
        if (state.animIdx <= 0) { state.animIdx = 0; state.animDir = 1; }
        $('animSlider').value = String(state.animIdx);
        renderViewer();
      }
      state.animRaf = requestAnimationFrame(tick);
    };
    state.animRaf = requestAnimationFrame(tick);
  }

  function stopAnimation() {
    state.playing = false;
    $('btnPlay').textContent = 'Play';
    if (state.animRaf) cancelAnimationFrame(state.animRaf);
  }

  // -------- Render Tab 4: Sweep Table & MATLAB .m Script --------
  function renderDataAndScript() {
    const tbl = $('sweepTable');
    const codeBox = $('matlabCodeBox');
    if (!state.result || !state.result.ok) {
      tbl.innerHTML = '<tr><td style="text-align:center;padding:16px;color:#fca5a5;">No sweep data available.</td></tr>';
      codeBox.textContent = '% Fix geometry input errors to generate MATLAB script.';
      return;
    }
    const headers = ['Travel [mm]', 'Camber [°]', 'Toe [°]', 'RC Z [mm]', 'MR', 'Whl Rate [N/mm]', 'Caster [°]', 'KPI [°]', 'Scrub [mm]', 'ΔY Track [mm]', 'ΔX Base [mm]'];
    const rows = state.result.steps
      .map((s, i) => `
        <tr class="${i === state.result.staticIdx ? 'static-row' : ''}">
          <td>${fmt(s.wheelTravel, 2)}</td>
          <td>${fmt(s.camberDeg, 3)}</td>
          <td>${fmt(s.toeDeg, 3)}</td>
          <td>${fmt(s.rcHeight, 2)}</td>
          <td>${fmt(s.motionRatio, 3)}</td>
          <td>${fmt(s.wheelRateNmm, 2)}</td>
          <td>${fmt(s.casterDeg, 2)}</td>
          <td>${fmt(s.kpiDeg, 2)}</td>
          <td>${fmt(s.scrubMm, 2)}</td>
          <td>${fmt(s.trackChange, 2)}</td>
          <td>${fmt(s.wheelbaseChange, 2)}</td>
        </tr>
      `)
      .join('');
    tbl.innerHTML = `<thead><tr>${headers.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows}</tbody>`;
    codeBox.textContent = SA.generateMatlabScript(state.result, state.design);
  }

  function buildCSVString() {
    if (!state.result || !state.result.ok) return '';
    const hdr = 'wheelTravel_mm,camber_deg,toe_deg,rcHeight_mm,motionRatio,wheelRate_Nmm,caster_deg,kpi_deg,scrub_mm,trackChange_mm,wheelbaseChange_mm';
    const rows = state.result.steps.map((s) =>
      [s.wheelTravel, s.camberDeg, s.toeDeg, s.rcHeight, s.motionRatio, s.wheelRateNmm, s.casterDeg, s.kpiDeg, s.scrubMm, s.trackChange, s.wheelbaseChange]
        .map((v) => (isFinite(v) ? v.toFixed(4) : 'NaN'))
        .join(',')
    );
    return [hdr, ...rows].join('\n');
  }

  function exportCSVFile() {
    if (!state.result || !state.result.ok) return;
    downloadText(`${safeSlug()}_kinematics.csv`, buildCSVString(), 'text/csv');
  }

  function exportMatlabFile() {
    if (!state.result || !state.result.ok) return;
    downloadText(`${safeSlug()}_analysis.m`, SA.generateMatlabScript(state.result, state.design), 'text/plain');
  }

  window.addEventListener('DOMContentLoaded', init);
})(window);
