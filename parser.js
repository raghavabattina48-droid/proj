/* ============================================================================
 * Design File Parser, Unit Converter & Built-In Presets (parser.js)
 * Supports:
 *   - JSON (.json)
 *   - CSV / TSV (.csv, .tsv) with smart alias header/name matching
 *   - Plain text / Key-Value (.txt, .dat, .sus, .pts)
 *   - ASCII CAD DXF (.dxf) extracting POINT, LINE, CIRCLE, ARC vertices
 *   - Copy-paste from Excel / MATLAB / Lotus Shark / OptimumG
 * ========================================================================== */
(function (global) {
  'use strict';

  const SA = (global.SuspAnalyzer = global.SuspAnalyzer || {});

  const UNIT_TO_MM = {
    mm: 1,
    cm: 10,
    m: 1000,
    in: 25.4,
    inch: 25.4,
    inches: 25.4,
  };

  // Flexible name alias map so files exported from different CAD/tools auto-map
  const POINT_ALIASES = {
    UF: ['uf', 'ucaf', 'ucafront', 'upperfront', 'upperarmfront', 'upperwishbonefront', 'uaf', 'ufpivot', 'topfront', 'ufchassis'],
    UR: ['ur', 'ucar', 'ucarear', 'upperrear', 'upperarmrear', 'upperwishbonerear', 'uar', 'urpivot', 'toprear', 'urchassis'],
    UBJ: ['ubj', 'upperballjoint', 'upperball', 'topballjoint', 'ucabj', 'ucaball', 'uprighttop', 'kpiupper'],
    LF: ['lf', 'lcaf', 'lcafront', 'lowerfront', 'lowerarmfront', 'lowerwishbonefront', 'laf', 'lfpivot', 'botfront', 'lfchassis'],
    LR: ['lr', 'lcar', 'lcarear', 'lowerrear', 'lowerarmrear', 'lowerwishbonerear', 'lar', 'lrpivot', 'botrear', 'lrchassis'],
    LBJ: ['lbj', 'lowerballjoint', 'lowerball', 'botballjoint', 'lcabj', 'lcaball', 'uprightbot', 'kpilower'],
    TRI: ['tri', 'tierodinner', 'tierodin', 'rackend', 'steeringinner', 'trackrodinner', 'trinner', 'inboardtierod', 'rackpivot'],
    TRO: ['tro', 'tierodouter', 'tierodout', 'steeringarm', 'steeringouter', 'trackrodouter', 'trouter', 'outboardtierod', 'uprightsteer'],
    ST: ['st', 'struttop', 'strutmount', 'topmount', 'towertop', 'shocktower', 'strutupper', 'dampertopstrut'],
    SHK_TOP: ['shktop', 'shocktop', 'dampertop', 'coilovertop', 'springtop', 'shockupper', 'damperupper', 'shkchassis', 'inboardshock'],
    SHK_BOT: ['shkbot', 'shockbot', 'shockbottom', 'damperbot', 'damperbottom', 'coiloverbot', 'springbot', 'shocklower', 'damperlower', 'shklca'],
    PR_BOT: ['prbot', 'pushrodbot', 'pushrodlower', 'pullrodbot', 'pullrodlower', 'prlca', 'pushrodlca', 'pushrodmount'],
    BELL_PIVOT: ['bellpivot', 'rockerpivot', 'bellcrankpivot', 'bell', 'rocker', 'bellcrank'],
    BELL_PR: ['bellpr', 'rockerpr', 'bellpushrod', 'rockerpushrod', 'bellcrankpr'],
    BELL_SHK: ['bellshk', 'rockershk', 'bellshock', 'rockershock', 'belldamper', 'rockerdamper', 'bellcrankshk'],
    AF: ['af', 'armfront', 'arminner', 'pivotfront', 'pivotinner', 'tafront', 'trailingfront'],
    AR: ['ar', 'armrear', 'armouter', 'pivotrear', 'pivotouter', 'tarear', 'trailingrear'],
    WC: ['wc', 'wheelcenter', 'wheelcentre', 'hub', 'hubcenter', 'axlecenter', 'spindle'],
  };

  function normalizeKey(str) {
    return String(str || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  }

  function matchPointName(rawName) {
    const n = normalizeKey(rawName);
    if (!n) return null;
    for (const [canon, aliases] of Object.entries(POINT_ALIASES)) {
      if (normalizeKey(canon) === n) return canon;
      if (aliases.includes(n)) return canon;
    }
    // Partial contains fallback for verbose CAD names
    for (const [canon, aliases] of Object.entries(POINT_ALIASES)) {
      for (const a of aliases) {
        if (a.length >= 4 && n.includes(a)) return canon;
      }
    }
    return null;
  }

  function detectTypeFromPoints(points) {
    const keys = new Set(Object.keys(points));
    if (keys.has('BELL_PIVOT') || keys.has('PR_BOT') || keys.has('BELL_PR')) return 'pushrod_wishbone';
    if (keys.has('ST') && !keys.has('UBJ')) return 'macpherson';
    if ((keys.has('AF') || keys.has('AR')) && !keys.has('LBJ')) return 'trailing_arm';
    return 'double_wishbone';
  }

  function scalePoints(points, factor) {
    if (factor === 1) return points;
    const out = {};
    for (const [k, v] of Object.entries(points)) {
      if (Array.isArray(v) && v.length === 3) {
        out[k] = [v[0] * factor, v[1] * factor, v[2] * factor];
      }
    }
    return out;
  }

  // -------- ASCII DXF Parser --------
  function parseDXF(text) {
    const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
    const rawPts = [];
    const layerNames = new Set();

    let inEntities = false;
    let i = 0;
    while (i + 1 < lines.length) {
      const code = lines[i].trim();
      const val = lines[i + 1].trim();
      i += 2;
      if (code === '2' && val.toUpperCase() === 'ENTITIES') {
        inEntities = true;
        continue;
      }
      if (inEntities && code === '0' && val.toUpperCase() === 'ENDSEC') {
        break;
      }
      if (!inEntities) continue;

      if (code === '0') {
        const entType = val.toUpperCase();
        if (entType === 'POINT' || entType === 'LINE' || entType === 'CIRCLE' || entType === 'ARC') {
          let layer = '0';
          const coords = {};
          // Read entity fields until next code 0
          while (i + 1 < lines.length) {
            const c = lines[i].trim();
            const v = lines[i + 1].trim();
            if (c === '0') break;
            i += 2;
            if (c === '8') layer = v;
            else if (['10', '20', '30', '11', '21', '31'].includes(c)) {
              coords[c] = parseFloat(v);
            }
          }
          layerNames.add(layer);
          if (isFinite(coords['10']) && isFinite(coords['20'])) {
            rawPts.push({
              layer,
              type: entType,
              p: [coords['10'], coords['20'], isFinite(coords['30']) ? coords['30'] : 0],
            });
          }
          if (entType === 'LINE' && isFinite(coords['11']) && isFinite(coords['21'])) {
            rawPts.push({
              layer,
              type: entType,
              p: [coords['11'], coords['21'], isFinite(coords['31']) ? coords['31'] : 0],
            });
          }
        }
      }
    }

    // Deduplicate points within 0.05 mm
    const unique = [];
    for (const item of rawPts) {
      const dup = unique.find(
        (u) =>
          Math.hypot(u.p[0] - item.p[0], u.p[1] - item.p[1], u.p[2] - item.p[2]) < 0.05
      );
      if (!dup) unique.push(item);
    }

    // Auto-map any layers whose names match hardpoint aliases
    const mapped = {};
    for (const u of unique) {
      const m = matchPointName(u.layer);
      if (m && !mapped[m]) mapped[m] = u.p;
    }

    return {
      ok: unique.length > 0,
      format: 'DXF',
      points: mapped,
      unmapped: unique,
      layers: Array.from(layerNames),
      note:
        unique.length === 0
          ? 'No POINT/LINE/CIRCLE/ARC entities found in DXF ENTITIES section.'
          : `Extracted ${unique.length} unique 3D vertex/point(s) across ${layerNames.size} layer(s); auto-mapped ${Object.keys(mapped).length} hardpoint(s).`,
    };
  }

  // -------- Smart Text / CSV / Key-Value Parser --------
  function parseTextOrCSV(text, unitHint) {
    const lines = text
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '\n')
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#') && !l.startsWith('//') && !l.startsWith('%'));

    const mapped = {};
    const unmatchedRows = [];
    let detectedUnit = unitHint || 'mm';
    const meta = {};

    for (const line of lines) {
      // Detect unit declaration e.g. "unit = in" or "# units: m"
      const unitMatch = line.match(/^units?\s*[:=]\s*([a-z]+)/i);
      if (unitMatch && UNIT_TO_MM[unitMatch[1].toLowerCase()]) {
        detectedUnit = unitMatch[1].toLowerCase();
        continue;
      }
      // Detect design name / type metadata
      const nameMatch = line.match(/^(name|title|design)\s*[:=]\s*(.+)/i);
      if (nameMatch) {
        meta.name = nameMatch[2].trim();
        continue;
      }
      const typeMatch = line.match(/^type\s*[:=]\s*(.+)/i);
      if (typeMatch) {
        const tv = normalizeKey(typeMatch[1]);
        if (tv.includes('push') || tv.includes('pull')) meta.type = 'pushrod_wishbone';
        else if (tv.includes('mac') || tv.includes('strut')) meta.type = 'macpherson';
        else if (tv.includes('trail')) meta.type = 'trailing_arm';
        else if (tv.includes('wishbone') || tv.includes('sla') || tv.includes('double')) meta.type = 'double_wishbone';
        continue;
      }

      // Detect ANSYS-style column headers with embedded units e.g. "Name, X Location (mm), Y Location (mm), Z Location (mm)"
      if (/(point|name|hardpoint|joint|label|node|selection)[,\t;\s]+.*x.*(loc|coord|pos|\(|,|$)/i.test(line)) {
        if (/\(\s*m\s*\)/i.test(line) && !/\(\s*mm\s*\)/i.test(line)) detectedUnit = 'm';
        else if (/\(\s*in\s*\)/i.test(line)) detectedUnit = 'in';
        else if (/\(\s*cm\s*\)/i.test(line)) detectedUnit = 'cm';
        continue;
      }

      // Key-value style: "UF = 120, 260, 420" or "UF: (120, 260, 420)"
      let rawName = '';
      let numStr = '';
      const kv = line.match(/^([A-Za-z0-9_ \-\/]+?)\s*[:=]\s*[\[\(]?([^\]\)]+)[\]\)]?$/);
      if (kv) {
        rawName = kv[1].trim();
        numStr = kv[2].trim();
      } else {
        // CSV / TSV / whitespace: "UF, 120, 260, 420" or "Upper Front  120  260  420"
        const csvParts = line.split(/[,;\t]+/).map((s) => s.trim()).filter(Boolean);
        if (csvParts.length >= 4 && isFinite(parseFloat(csvParts[1])) && isFinite(parseFloat(csvParts[2])) && isFinite(parseFloat(csvParts[3]))) {
          rawName = csvParts[0];
          numStr = csvParts.slice(1, 4).join(' ');
        } else {
          // Whitespace fallback: last 3 tokens are numbers
          const ws = line.split(/\s+/);
          if (ws.length >= 4) {
            const c = ws.slice(-3).map(Number);
            if (c.every((v) => isFinite(v))) {
              rawName = ws.slice(0, -3).join(' ');
              numStr = ws.slice(-3).join(' ');
            }
          }
        }
      }

      if (!rawName || !numStr) continue;
      const nums = numStr
        .split(/[\s,;]+/)
        .map((s) => parseFloat(s))
        .filter((v) => isFinite(v));

      // Check single-value numeric parameter (e.g. "wheelRadius = 300")
      if (nums.length === 1) {
        const nk = normalizeKey(rawName);
        if (nk === 'wheelradius' || nk === 'tireradius') meta.wheelRadius = nums[0];
        else if (nk === 'springrate' || nk === 'springratenmm') meta.springRateNmm = nums[0];
        else if (nk === 'wheelbase' || nk === 'wheelbasemm') meta.wheelbaseMm = nums[0];
        else if (nk === 'cgheight' || nk === 'cgheightmm') meta.cgHeightMm = nums[0];
        else if (nk === 'sprungmass' || nk === 'cornersprungmass' || nk === 'sprungmasskg') meta.sprungMassKg = nums[0];
        else if (nk === 'staticcamber' || nk === 'staticcamberdeg') meta.staticCamberDeg = nums[0];
        else if (nk === 'statictoe' || nk === 'statictoedeg') meta.staticToeDeg = nums[0];
        else if (nk === 'jounce' || nk === 'jouncetravelmm') meta.jounceTravelMm = nums[0];
        else if (nk === 'rebound' || nk === 'reboundtravelmm') meta.reboundTravelMm = nums[0];
        continue;
      }

      if (nums.length >= 3) {
        const canon = matchPointName(rawName);
        if (canon) {
          mapped[canon] = [nums[0], nums[1], nums[2]];
        } else {
          unmatchedRows.push({ name: rawName, p: [nums[0], nums[1], nums[2]] });
        }
      }
    }

    const factor = UNIT_TO_MM[detectedUnit] || 1;
    const scaled = scalePoints(mapped, factor);

    return {
      ok: Object.keys(scaled).length > 0,
      format: 'TEXT/CSV',
      unit: detectedUnit,
      points: scaled,
      unmapped: unmatchedRows,
      meta,
      type: meta.type || detectTypeFromPoints(scaled),
      note:
        Object.keys(scaled).length > 0
          ? `Parsed ${Object.keys(scaled).length} hardpoint(s) (units: ${detectedUnit} → mm).` +
            (unmatchedRows.length ? ` ${unmatchedRows.length} unrecognized row(s) skipped.` : '')
          : 'Could not recognize any suspension hardpoints. Use format like "UF, -120, 290, 292" or JSON.',
    };
  }

  // -------- Universal Design File Parser --------
  function parseDesignInput(text, filename, unitHint) {
    const ext = (filename || '').split('.').pop().toLowerCase();
    const trimmed = String(text || '').trim();
    if (!trimmed) {
      return { ok: false, note: 'Empty file or input.' };
    }

    // SolidWorks & ANSYS CAD/FEA formats (STEP, IGES, SLDCRV, STL, CDB, INP, MAC, XML)
    if (SA.parseCADOrFEA) {
      const cadRes = SA.parseCADOrFEA(trimmed, filename, unitHint);
      if (cadRes !== null) return cadRes;
    }

    // DXF
    if (ext === 'dxf' || (/SECTION\s*\r?\n\s*2\s*\r?\n\s*ENTITIES/i.test(trimmed))) {
      const dxf = parseDXF(trimmed);
      dxf.source = 'SolidWorks / CAD';
      dxf.defaultAxis = 'z_up';
      return dxf;
    }

    // JSON
    if (ext === 'json' || trimmed.startsWith('{')) {
      try {
        const obj = JSON.parse(trimmed);
        const unit = (obj.unit || obj.units || unitHint || 'mm').toLowerCase();
        const factor = UNIT_TO_MM[unit] || 1;
        const ptsRaw = obj.points || obj.hardpoints || obj;
        const mapped = {};
        for (const [k, v] of Object.entries(ptsRaw)) {
          if (Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number')) {
            const canon = matchPointName(k) || k.toUpperCase();
            mapped[canon] = [v[0] * factor, v[1] * factor, v[2] * factor];
          } else if (v && typeof v === 'object' && isFinite(v.x) && isFinite(v.y) && isFinite(v.z)) {
            const canon = matchPointName(k) || k.toUpperCase();
            mapped[canon] = [v.x * factor, v.y * factor, v.z * factor];
          }
        }
        if (!Object.keys(mapped).length) {
          return { ok: false, note: 'JSON parsed, but no valid 3D hardpoint arrays/objects found.' };
        }
        return {
          ok: true,
          format: 'JSON',
          unit,
          points: mapped,
          meta: {
            name: obj.name || filename || 'Imported JSON Design',
            ...(obj.params || {}),
          },
          type: obj.type || detectTypeFromPoints(mapped),
          note: `Loaded JSON design with ${Object.keys(mapped).length} hardpoint(s).`,
        };
      } catch (err) {
        return { ok: false, note: 'Invalid JSON syntax: ' + err.message };
      }
    }

    // CSV / TSV / TXT / DAT / Paste
    return parseTextOrCSV(trimmed, unitHint);
  }

  // -------- Built-In Presets --------
  const PRESETS = {
    fsae_wishbone: {
      id: 'fsae_wishbone',
      name: 'FSAE Formula — Double Wishbone (Balanced)',
      type: 'double_wishbone',
      description: 'Clean motorsport Short-Long Arm front corner with healthy negative camber gain, low bump steer, and ~30 mm roll center.',
      params: {
        wheelRadius: 228.6,
        tireWidth: 185,
        staticCamberDeg: -1.5,
        staticToeDeg: 0.0,
        jounceTravelMm: 60,
        reboundTravelMm: 60,
        wheelbaseMm: 1550,
        cgHeightMm: 275,
        sprungMassKg: 65,
        springRateNmm: 45,
        frontBrakeBiasPct: 65,
      },
      points: {
        UF: [-120, 290, 292],
        UR: [135, 290, 300],
        UBJ: [18, 530, 325],
        LF: [-155, 225, 118],
        LR: [145, 225, 122],
        LBJ: [-4, 558, 125],
        TRI: [95, 240, 154.3],
        TRO: [95, 535, 165],
        SHK_TOP: [10, 275, 445],
        SHK_BOT: [0, 465, 130],
        WC: [0, 600, 228.6],
      },
    },

    macpherson_street: {
      id: 'macpherson_street',
      name: 'Street Sports Car — MacPherson Strut',
      type: 'macpherson',
      description: 'Realistic front MacPherson strut corner with low scrub radius, positive caster, and street-tuned 1.4 Hz ride frequency.',
      params: {
        wheelRadius: 320,
        tireWidth: 225,
        staticCamberDeg: -0.8,
        staticToeDeg: 0.05,
        jounceTravelMm: 75,
        reboundTravelMm: 75,
        wheelbaseMm: 2650,
        cgHeightMm: 500,
        sprungMassKg: 320,
        springRateNmm: 36,
        frontBrakeBiasPct: 68,
      },
      points: {
        LF: [-180, 340, 195],
        LR: [160, 340, 200],
        LBJ: [-5, 705, 190],
        ST: [58, 560, 730],
        TRI: [135, 360, 215],
        TRO: [135, 675, 225],
        WC: [0, 760, 320],
      },
    },

    pushrod_track: {
      id: 'pushrod_track',
      name: 'Track Race Car — Pushrod Double Wishbone',
      type: 'pushrod_wishbone',
      description: 'Inboard coilover actuated via pushrod & bellcrank rocker (~0.95 motion ratio) for low unsprung mass and aerodynamic packaging.',
      params: {
        wheelRadius: 240,
        tireWidth: 200,
        staticCamberDeg: -2.0,
        staticToeDeg: -0.05,
        jounceTravelMm: 55,
        reboundTravelMm: 55,
        wheelbaseMm: 1600,
        cgHeightMm: 260,
        sprungMassKg: 75,
        springRateNmm: 52,
        frontBrakeBiasPct: 64,
      },
      points: {
        UF: [-125, 285, 298],
        UR: [130, 285, 306],
        UBJ: [20, 535, 332],
        LF: [-160, 220, 120],
        LR: [145, 220, 124],
        LBJ: [-5, 565, 128],
        TRI: [90, 240, 160],
        TRO: [90, 540, 170],
        PR_BOT: [0, 515, 145],
        BELL_PIVOT: [0, 300, 420],
        BELL_PR: [0, 365, 455],
        BELL_SHK: [0, 290, 495],
        SHK_TOP: [0, 75, 495],
        WC: [0, 610, 240],
      },
    },

    semi_trailing_rear: {
      id: 'semi_trailing_rear',
      name: 'Rear Axle — Semi-Trailing Arm',
      type: 'trailing_arm',
      description: 'Classic rear semi-trailing arm with 18° sweep angle providing anti-squat under acceleration and progressive negative camber in bump.',
      params: {
        wheelRadius: 315,
        tireWidth: 245,
        staticCamberDeg: -1.4,
        staticToeDeg: 0.15,
        jounceTravelMm: 75,
        reboundTravelMm: 75,
        wheelbaseMm: 2600,
        cgHeightMm: 480,
        sprungMassKg: 300,
        springRateNmm: 62,
        frontBrakeBiasPct: 65,
      },
      points: {
        AF: [-300, 320, 235],
        AR: [-420, 690, 225],
        SHK_TOP: [-95, 550, 620],
        SHK_BOT: [-120, 610, 240],
        WC: [0, 750, 315],
      },
    },

    faulty_demo: {
      id: 'faulty_demo',
      name: '⚠ Faulty Design (Demo — Multiple Errors)',
      type: 'double_wishbone',
      description: 'Intentionally flawed wishbone demonstrating positive camber gain, severe bump steer, negative caster, huge scrub radius, and low motion ratio.',
      params: {
        wheelRadius: 250,
        tireWidth: 195,
        staticCamberDeg: 0.2,
        staticToeDeg: 0.0,
        jounceTravelMm: 75,
        reboundTravelMm: 75,
        wheelbaseMm: 1600,
        cgHeightMm: 340,
        sprungMassKg: 110,
        springRateNmm: 35,
        frontBrakeBiasPct: 65,
      },
      points: {
        UF: [-110, 140, 355], // Too long & angled wrong -> positive camber gain
        UR: [110, 140, 350],
        UBJ: [-22, 515, 340], // Forward of LBJ -> NEGATIVE caster!
        LF: [-140, 310, 165], // Shorter than UCA!
        LR: [130, 310, 160],
        LBJ: [5, 480, 130], // Too far inboard -> huge scrub radius!
        TRI: [95, 210, 245], // Way too high -> SEVERE bump steer!
        TRO: [95, 505, 160],
        SHK_TOP: [0, 280, 480],
        SHK_BOT: [0, 365, 155], // Way too close to pivot -> low MR!
        WC: [0, 610, 250],
      },
    },
  };

  function cloneDesign(d) {
    return JSON.parse(JSON.stringify(d));
  }

  SA.UNIT_TO_MM = UNIT_TO_MM;
  SA.PRESETS = PRESETS;
  SA.cloneDesign = cloneDesign;
  SA.matchPointName = matchPointName;
  SA.parseDesignInput = parseDesignInput;
})(window);
