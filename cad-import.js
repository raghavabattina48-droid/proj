/* ============================================================================
 * SolidWorks & ANSYS CAD/FEA File Importer (cad-import.js)
 * Zero-dependency client-side ASCII parsers for:
 *   SolidWorks:
 *     - STEP (.stp, .step)        ISO 10303-21 CARTESIAN_POINT + units
 *     - IGES (.igs, .iges)        Type 116 Point & Type 110 Line + units
 *     - ASCII STL (.stl)          Vertex extraction (detects binary STL cleanly)
 *     - XYZ Curve (.sldcrv, .xyz) SolidWorks "Curve Through XYZ Points"
 *   ANSYS:
 *     - APDL Archive (.cdb)       NBLOCK nodes + CMBLOCK Named Selections
 *     - APDL Input (.inp, .mac, .dat, .anf)  N,id,x,y,z + CM,name,NODE + NBLOCK
 *     - ANSYS Mechanical XML (.xml)          Named point/parameter coordinates
 *     - ANSYS Location CSV/TXT    Detects "X Location (mm/m/in)" headers
 *   Shared:
 *     - Coordinate axis remapping (e.g. SolidWorks Y-up -> Vehicle Z-up)
 *     - Smart vertex deduplication & alias auto-mapping
 * ========================================================================== */
(function (global) {
  'use strict';

  const SA = (global.SuspAnalyzer = global.SuspAnalyzer || {});

  const AXIS_PRESETS = {
    z_up: {
      id: 'z_up',
      label: 'Z-Up (Vehicle / ANSYS Standard: X→X, Y→Y, Z→Z)',
      map: (p) => [p[0], p[1], p[2]],
    },
    sw_y_up: {
      id: 'sw_y_up',
      label: 'Y-Up (SolidWorks Default: X→X, Z→Y, Y→Z)',
      map: (p) => [p[0], p[2], p[1]],
    },
    sw_y_up_flip: {
      id: 'sw_y_up_flip',
      label: 'Y-Up Rotated 90° (Z→X, X→Y, Y→Z)',
      map: (p) => [p[2], p[0], p[1]],
    },
    x_neg: {
      id: 'x_neg',
      label: 'Z-Up Flipped X (-X→X, Y→Y, Z→Z)',
      map: (p) => [-p[0], p[1], p[2]],
    },
    y_neg: {
      id: 'y_neg',
      label: 'Z-Up Flipped Y (X→X, -Y→Y, Z→Z)',
      map: (p) => [p[0], -p[1], p[2]],
    },
  };

  function applyAxisPreset(pt, presetId) {
    const fn = (AXIS_PRESETS[presetId] || AXIS_PRESETS.z_up).map;
    return fn(pt);
  }

  function dedupeItems(items, tol = 0.05) {
    const out = [];
    for (const item of items) {
      const p = item.p;
      if (!p || p.length !== 3 || p.some((v) => !isFinite(v))) continue;
      // Keep named items even if close to unnamed ones (prefer named!)
      const existing = out.find(
        (u) => Math.hypot(u.p[0] - p[0], u.p[1] - p[1], u.p[2] - p[2]) < tol
      );
      if (!existing) {
        out.push(item);
      } else if (!existing.suggested && item.suggested) {
        existing.name = item.name;
        existing.layer = item.layer;
        existing.suggested = item.suggested;
        existing.type = item.type;
      }
    }
    return out;
  }

  function detectUnitFromHeader(text, fallback = 'mm') {
    if (/\(\s*m\s*\)|units?\s*[:=]\s*m\b|meters?\b|metres?\b/i.test(text)) {
      if (!/\(\s*mm\s*\)|millimet/i.test(text)) return 'm';
    }
    if (/\(\s*in\s*\)|units?\s*[:=]\s*in\b|inch/i.test(text)) return 'in';
    if (/\(\s*cm\s*\)|units?\s*[:=]\s*cm\b|centimet/i.test(text)) return 'cm';
    return fallback;
  }

  // -------- SolidWorks / CAD STEP (.stp / .step) ISO 10303-21 Parser --------
  function parseSTEP(text) {
    const items = [];
    let unit = 'mm';

    // Detect STEP unit declaration
    if (/SI_UNIT\s*\(\s*\.MILLI\.\s*,\s*\.METRE\.\s*\)/i.test(text)) unit = 'mm';
    else if (/SI_UNIT\s*\(\s*\.CENTI\.\s*,\s*\.METRE\.\s*\)/i.test(text)) unit = 'cm';
    else if (/CONVERSION_BASED_UNIT\s*\(\s*'INCH'/i.test(text)) unit = 'in';
    else if (/SI_UNIT\s*\(\s*\$\s*,\s*\.METRE\.\s*\)/i.test(text)) unit = 'm';

    // Map entity id -> name for VERTEX_POINT & GEOMETRIC_SET labels
    const vertexLabels = {};
    const vRe = /#(\d+)\s*=\s*VERTEX_POINT\s*\(\s*'([^']*)'\s*,\s*#(\d+)\s*\)/gi;
    let m;
    while ((m = vRe.exec(text)) !== null) {
      if (m[2] && m[2].trim()) vertexLabels[m[3]] = m[2].trim();
    }

    // Parse CARTESIAN_POINT('label', (x, y, z))
    const cpRe = /#(\d+)\s*=\s*CARTESIAN_POINT\s*\(\s*'([^']*)'\s*,\s*\(\s*([-+]?\d*\.?\d+(?:[eE][-+]?\d+)?)\s*,\s*([-+]?\d*\.?\d+(?:[eE][-+]?\d+)?)\s*,\s*([-+]?\d*\.?\d+(?:[eE][-+]?\d+)?)\s*\)\s*\)/gi;
    while ((m = cpRe.exec(text)) !== null) {
      const id = m[1];
      const rawLabel = (m[2] || '').trim() || vertexLabels[id] || '';
      const x = parseFloat(m[3]);
      const y = parseFloat(m[4]);
      const z = parseFloat(m[5]);
      // Skip pure origin helpers only if huge list later, keep for small lists
      const suggested = SA.matchPointName(rawLabel);
      items.push({
        id: '#' + id,
        name: rawLabel || `PT_${id}`,
        layer: rawLabel || `STEP #${id}`,
        type: 'CARTESIAN_POINT',
        p: [x, y, z],
        suggested: suggested || '',
      });
    }

    // Prioritize named / auto-mapped points first
    items.sort((a, b) => {
      const sa = a.suggested ? 0 : a.name && !a.name.startsWith('PT_') && a.name !== 'Origin' ? 1 : 2;
      const sb = b.suggested ? 0 : b.name && !b.name.startsWith('PT_') && b.name !== 'Origin' ? 1 : 2;
      return sa - sb;
    });

    const unique = dedupeItems(items, unit === 'm' ? 1e-4 : 0.05);
    const mapped = {};
    for (const u of unique) {
      if (u.suggested && !mapped[u.suggested]) mapped[u.suggested] = u.p;
    }

    return {
      ok: unique.length > 0,
      source: 'SolidWorks / CAD',
      format: 'STEP',
      unit,
      defaultAxis: 'sw_y_up',
      points: mapped,
      unmapped: unique.slice(0, 120),
      totalExtracted: unique.length,
      note: unique.length
        ? `STEP (${unit}): extracted ${unique.length} unique 3D point(s); auto-mapped ${Object.keys(mapped).length} named hardpoint(s).`
        : 'No CARTESIAN_POINT entities found in STEP file. Ensure it is an ASCII ISO-10303-21 (.stp/.step) export.',
    };
  }

  // -------- SolidWorks / CAD IGES (.igs / .iges) Parser --------
  function parseIGES(text) {
    const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
    let unit = 'mm';
    let globalBuf = '';
    const paramRecords = {}; // seq -> { raw }
    const dirEntities = {};  // seq -> { type, name }

    for (const line of lines) {
      if (line.length < 73) continue;
      const sec = line[72];
      const data = line.slice(0, 64);
      const seq = parseInt(line.slice(73, 80).trim(), 10);
      if (sec === 'G') {
        globalBuf += data;
      } else if (sec === 'D') {
        const lineType = parseInt(line.slice(0, 8).trim(), 10);
        // Directory entry has 2 lines; first line holds entity type
        if (!dirEntities[seq] && isFinite(lineType)) {
          const label = line.slice(56, 64).trim();
          dirEntities[seq] = { type: lineType, label };
        }
      } else if (sec === 'P') {
        const ptr = parseInt(line.slice(64, 72).trim(), 10);
        if (!isFinite(ptr)) continue;
        if (!paramRecords[ptr]) paramRecords[ptr] = '';
        paramRecords[ptr] += data.trim();
      }
    }

    // Detect IGES units from Global section (standard unit strings: 'MM', 'IN', 'M', 'CM')
    if (/'MM'|2HMM/i.test(globalBuf)) unit = 'mm';
    else if (/'IN'|2HIN/i.test(globalBuf)) unit = 'in';
    else if (/'CM'|2HCM/i.test(globalBuf)) unit = 'cm';
    else if (/'M'|1HM/i.test(globalBuf)) unit = 'm';

    const parseIgesFloat = (s) => parseFloat(String(s || '').trim().replace(/[dD]/g, 'E'));
    const items = [];

    for (const [ptrStr, raw] of Object.entries(paramRecords)) {
      const cleaned = raw.replace(/;.*$/, '');
      const parts = cleaned.split(',');
      const entType = parseInt(parts[0], 10);
      const dir = dirEntities[parseInt(ptrStr, 10)] || {};
      const label = dir.label || '';

      // Type 116: Point
      if (entType === 116 && parts.length >= 4) {
        const p = [parseIgesFloat(parts[1]), parseIgesFloat(parts[2]), parseIgesFloat(parts[3])];
        if (p.every(isFinite)) {
          items.push({
            name: label || `PT_${ptrStr}`,
            layer: label || `IGES Point ${ptrStr}`,
            type: 'POINT (116)',
            p,
            suggested: SA.matchPointName(label) || '',
          });
        }
      }
      // Type 110: Line
      if (entType === 110 && parts.length >= 7) {
        const p1 = [parseIgesFloat(parts[1]), parseIgesFloat(parts[2]), parseIgesFloat(parts[3])];
        const p2 = [parseIgesFloat(parts[4]), parseIgesFloat(parts[5]), parseIgesFloat(parts[6])];
        if (p1.every(isFinite)) {
          items.push({
            name: label ? `${label}_A` : `LN_${ptrStr}_A`,
            layer: label || `IGES Line ${ptrStr}`,
            type: 'LINE (110)',
            p: p1,
            suggested: SA.matchPointName(label) || '',
          });
        }
        if (p2.every(isFinite)) {
          items.push({
            name: label ? `${label}_B` : `LN_${ptrStr}_B`,
            layer: label || `IGES Line ${ptrStr}`,
            type: 'LINE (110)',
            p: p2,
            suggested: '',
          });
        }
      }
    }

    const unique = dedupeItems(items, unit === 'm' ? 1e-4 : 0.05);
    const mapped = {};
    for (const u of unique) {
      if (u.suggested && !mapped[u.suggested]) mapped[u.suggested] = u.p;
    }

    return {
      ok: unique.length > 0,
      source: 'SolidWorks / CAD',
      format: 'IGES',
      unit,
      defaultAxis: 'sw_y_up',
      points: mapped,
      unmapped: unique.slice(0, 120),
      totalExtracted: unique.length,
      note: unique.length
        ? `IGES (${unit}): extracted ${unique.length} unique 3D point(s); auto-mapped ${Object.keys(mapped).length} hardpoint(s).`
        : 'No Type 116 (Point) or Type 110 (Line) entities found in IGES file. Try exporting sketch points/lines or STEP format.',
    };
  }

  // -------- SolidWorks Curve Through XYZ (.sldcrv / .xyz) --------
  function parseSLDCRV(text, unitHint) {
    const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
    const items = [];
    let idx = 1;
    for (const raw of lines) {
      const line = raw.trim();
      if (!line || line.startsWith('#') || line.startsWith('//')) continue;
      // Could be "X Y Z" or "Label X Y Z"
      const parts = line.split(/[\s,;]+/).filter(Boolean);
      if (parts.length === 3) {
        const p = parts.map(Number);
        if (p.every(isFinite)) {
          items.push({ name: `CRV_${idx}`, layer: `Curve Pt ${idx}`, type: 'SLDCRV', p, suggested: '' });
          idx++;
        }
      } else if (parts.length >= 4) {
        const p = parts.slice(-3).map(Number);
        if (p.every(isFinite)) {
          const lbl = parts.slice(0, -3).join(' ');
          items.push({ name: lbl, layer: lbl, type: 'SLDCRV', p, suggested: SA.matchPointName(lbl) || '' });
          idx++;
        }
      }
    }
    const unique = dedupeItems(items, 0.01);
    const mapped = {};
    for (const u of unique) {
      if (u.suggested && !mapped[u.suggested]) mapped[u.suggested] = u.p;
    }
    return {
      ok: unique.length > 0,
      source: 'SolidWorks',
      format: 'SLDCRV',
      unit: unitHint || detectUnitFromHeader(text, 'mm'),
      defaultAxis: 'sw_y_up',
      points: mapped,
      unmapped: unique.slice(0, 120),
      totalExtracted: unique.length,
      note: unique.length
        ? `SolidWorks XYZ Curve: loaded ${unique.length} point(s); auto-mapped ${Object.keys(mapped).length}.`
        : 'No valid X Y Z rows found in SolidWorks curve file.',
    };
  }

  // -------- ASCII STL (.stl) Parser --------
  function parseSTL(text, unitHint) {
    if (!/^\s*solid\b/i.test(text) || !/facet\s+normal/i.test(text)) {
      return {
        ok: false,
        note: 'This appears to be a binary STL file (which contains only triangle meshes without hardpoint names). Please export from SolidWorks as STEP (.step), IGES (.igs), DXF, or SolidWorks XYZ Curve (.sldcrv).',
      };
    }
    const items = [];
    const vRe = /vertex\s+([-+]?\d*\.?\d+(?:[eE][-+]?\d+)?)\s+([-+]?\d*\.?\d+(?:[eE][-+]?\d+)?)\s+([-+]?\d*\.?\d+(?:[eE][-+]?\d+)?)/gi;
    let m, idx = 1;
    while ((m = vRe.exec(text)) !== null) {
      items.push({
        name: `V_${idx}`,
        layer: 'STL Vertex',
        type: 'STL',
        p: [parseFloat(m[1]), parseFloat(m[2]), parseFloat(m[3])],
        suggested: '',
      });
      idx++;
      if (idx > 5000) break;
    }
    const unique = dedupeItems(items, 0.25);
    return {
      ok: unique.length > 0,
      source: 'SolidWorks / CAD',
      format: 'STL',
      unit: unitHint || 'mm',
      defaultAxis: 'sw_y_up',
      points: {},
      unmapped: unique.slice(0, 120),
      totalExtracted: unique.length,
      note: unique.length
        ? `ASCII STL: extracted ${unique.length} unique vertices (showing first ${Math.min(120, unique.length)}). Tip: STEP/IGES/DXF preserves exact hardpoint names.`
        : 'No ASCII STL vertices found.',
    };
  }

  // -------- ANSYS APDL Archive & Input (.cdb, .inp, .mac, .dat, .anf) --------
  function parseANSYS(text, unitHint) {
    const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
    const nodes = {};         // nodeId -> [x, y, z]
    const namedNodes = {};    // componentName -> [nodeId, ...]
    let unit = unitHint || detectUnitFromHeader(text, 'mm');

    // Check ANSYS /UNITS hint if present (e.g. "/UNITS,MPA" => mm, "/UNITS,SI" => m, "/UNITS,BIN" => in)
    if (/\/UNITS\s*,\s*MPA/i.test(text) || /\/UNITS\s*,\s*NMM/i.test(text)) unit = 'mm';
    else if (/\/UNITS\s*,\s*SI\b/i.test(text) || /\/UNITS\s*,\s*MKS/i.test(text)) unit = 'm';
    else if (/\/UNITS\s*,\s*BIN/i.test(text)) unit = 'in';

    let i = 0;
    while (i < lines.length) {
      const raw = lines[i];
      const line = raw.trim();

      // 1. NBLOCK node block (ANSYS .cdb / .dat)
      if (/^NBLOCK\b/i.test(line)) {
        // Optional format line on next line e.g. "(3i9,6e20.13e3)"
        i++;
        if (i < lines.length && /^\s*\(/.test(lines[i])) i++;
        while (i < lines.length) {
          const nl = lines[i].trim();
          if (!nl || nl === '-1' || /^N\b/i.test(nl) && nl.startsWith('N,') || /^EBLOCK/i.test(nl) || /^CMBLOCK/i.test(nl) || nl.startsWith('!') && /^-1/.test(nl)) {
            if (nl === '-1' || /^EBLOCK/i.test(nl) || /^CMBLOCK/i.test(nl)) {
              if (nl === '-1') i++;
              break;
            }
          }
          // Parse flexible whitespace / scientific notation numbers
          const tokens = nl.split(/\s+/).filter(Boolean);
          if (tokens.length >= 4 && /^\d+$/.test(tokens[0])) {
            const id = parseInt(tokens[0], 10);
            // In NBLOCK, formats are either:
            //   "id  solid  line  x  y  z"  OR  "id  x  y  z"
            const nums = tokens.slice(1).map((t) => parseFloat(t.replace(/[dD]/g, 'E')));
            let x, y, z;
            if (tokens.length >= 6 && Number.isInteger(nums[0]) && Number.isInteger(nums[1]) && Math.abs(nums[0]) < 100 && Math.abs(nums[1]) < 100) {
              [x, y, z] = [nums[2], nums[3], nums[4]];
            } else if (tokens.length >= 5 && (nums[0] === 0 || nums[1] === 0) && Number.isInteger(nums[0]) && Number.isInteger(nums[1])) {
              [x, y, z] = [nums[2], nums[3], nums[4]];
            } else {
              [x, y, z] = [nums[0], nums[1], nums[2]];
            }
            if (isFinite(x) && isFinite(y) && isFinite(z)) {
              nodes[id] = [x, y, z];
            }
          }
          i++;
        }
        continue;
      }

      // 2. Classic APDL node command: N, id, x, y, z
      const nMatch = line.match(/^N\s*,\s*(\d+)\s*,\s*([^,\s!]*)\s*,\s*([^,\s!]*)\s*(?:,\s*([^,\s!]*))?/i);
      if (nMatch) {
        const id = parseInt(nMatch[1], 10);
        const x = parseFloat((nMatch[2] || '0').replace(/[dD]/g, 'E')) || 0;
        const y = parseFloat((nMatch[3] || '0').replace(/[dD]/g, 'E')) || 0;
        const z = parseFloat((nMatch[4] || '0').replace(/[dD]/g, 'E')) || 0;
        if (isFinite(id) && isFinite(x) && isFinite(y) && isFinite(z)) {
          nodes[id] = [x, y, z];
        }
      }

      // 3. CMBLOCK Named Selection (ANSYS Mechanical exports hardpoint selections this way!)
      const cmBlk = line.match(/^CMBLOCK\s*,\s*([^,\s]+)\s*,\s*NODE\s*,\s*(\d+)/i);
      if (cmBlk) {
        const compName = cmBlk[1].trim();
        const count = parseInt(cmBlk[2], 10);
        namedNodes[compName] = namedNodes[compName] || [];
        i++;
        if (i < lines.length && /^\s*\(/.test(lines[i])) i++; // skip format line
        while (i < lines.length && namedNodes[compName].length < count) {
          const toks = lines[i].trim().split(/\s+/).filter(Boolean).map(Number);
          if (!toks.length || toks.some((v) => !isFinite(v))) break;
          for (let t = 0; t < toks.length; t++) {
            const v = toks[t];
            if (v < 0 && namedNodes[compName].length > 0) {
              // ANSYS range syntax: start, -end
              const start = namedNodes[compName][namedNodes[compName].length - 1];
              for (let r = start + 1; r <= Math.abs(v); r++) namedNodes[compName].push(r);
            } else {
              namedNodes[compName].push(v);
            }
          }
          i++;
        }
        continue;
      }

      // 4. Single-line APDL named selection comment convention: ! POINT_NAME = nodeId or CM,name,NODE
      const cmtPt = line.match(/^[!#]\s*([A-Za-z_][A-Za-z0-9_]*)\s*[:=]\s*[\[\(]?\s*([-+]?\d*\.?\d+(?:[eE][-+]?\d+)?)\s*[,\s]+\s*([-+]?\d*\.?\d+(?:[eE][-+]?\d+)?)\s*[,\s]+\s*([-+]?\d*\.?\d+(?:[eE][-+]?\d+)?)\s*[\]\)]?/);
      if (cmtPt) {
        const cname = cmtPt[1];
        const fakeId = 900000 + Object.keys(nodes).length;
        nodes[fakeId] = [parseFloat(cmtPt[2]), parseFloat(cmtPt[3]), parseFloat(cmtPt[4])];
        namedNodes[cname] = [fakeId];
      }

      i++;
    }

    const items = [];
    const usedNodeIds = new Set();

    // First add Named Selections (averaged centroid if multiple nodes)
    for (const [compName, ids] of Object.entries(namedNodes)) {
      const validPts = ids.map((id) => nodes[id]).filter(Boolean);
      if (!validPts.length) continue;
      const cx = validPts.reduce((s, p) => s + p[0], 0) / validPts.length;
      const cy = validPts.reduce((s, p) => s + p[1], 0) / validPts.length;
      const cz = validPts.reduce((s, p) => s + p[2], 0) / validPts.length;
      ids.forEach((id) => usedNodeIds.add(id));
      items.push({
        name: compName,
        layer: `Named Sel (${validPts.length} node${validPts.length > 1 ? 's' : ''})`,
        type: 'CMBLOCK',
        p: [cx, cy, cz],
        suggested: SA.matchPointName(compName) || '',
      });
    }

    // Add standalone nodes (limit list if huge FEA mesh)
    const allNodeEntries = Object.entries(nodes);
    for (const [idStr, p] of allNodeEntries) {
      if (usedNodeIds.has(parseInt(idStr, 10))) continue;
      items.push({
        name: `N${idStr}`,
        layer: `Node #${idStr}`,
        type: 'NODE',
        p,
        suggested: '',
      });
      if (items.length >= 150) break;
    }

    const mapped = {};
    for (const it of items) {
      if (it.suggested && !mapped[it.suggested]) mapped[it.suggested] = it.p;
    }

    const nSel = Object.keys(namedNodes).length;
    return {
      ok: items.length > 0,
      source: 'ANSYS',
      format: 'APDL/CDB',
      unit,
      defaultAxis: 'z_up',
      points: mapped,
      unmapped: items.slice(0, 120),
      totalExtracted: allNodeEntries.length,
      note: items.length
        ? `ANSYS APDL (${unit}): read ${allNodeEntries.length} node(s) and ${nSel} Named Selection(s); auto-mapped ${Object.keys(mapped).length} hardpoint(s).`
        : 'No ANSYS NBLOCK nodes or N,id,x,y,z commands found.',
    };
  }

  // -------- ANSYS Workbench / Mechanical XML Parser --------
  function parseANSYSXML(text, unitHint) {
    const items = [];
    const unit = detectUnitFromHeader(text, unitHint || 'mm');
    try {
      const dom = new DOMParser().parseFromString(text, 'application/xml');
      const allEls = dom.querySelectorAll('*');
      allEls.forEach((el) => {
        const tag = el.tagName.toLowerCase();
        if (['point', 'node', 'hardpoint', 'vertex', 'coordinate', 'location', 'joint'].includes(tag)) {
          const name = el.getAttribute('name') || el.getAttribute('id') || el.getAttribute('label') || tag;
          const ax = el.getAttribute('x') ?? el.getAttribute('X');
          const ay = el.getAttribute('y') ?? el.getAttribute('Y');
          const az = el.getAttribute('z') ?? el.getAttribute('Z');
          if (ax !== null && ay !== null && az !== null) {
            const p = [parseFloat(ax), parseFloat(ay), parseFloat(az)];
            if (p.every(isFinite)) {
              items.push({ name, layer: `XML <${el.tagName}>`, type: 'XML', p, suggested: SA.matchPointName(name) || '' });
              return;
            }
          }
          // Check child elements <X>, <Y>, <Z>
          const cx = el.querySelector('x, X, XLocation, LocationX');
          const cy = el.querySelector('y, Y, YLocation, LocationY');
          const cz = el.querySelector('z, Z, ZLocation, LocationZ');
          if (cx && cy && cz) {
            const p = [parseFloat(cx.textContent), parseFloat(cy.textContent), parseFloat(cz.textContent)];
            if (p.every(isFinite)) {
              items.push({ name, layer: `XML <${el.tagName}>`, type: 'XML', p, suggested: SA.matchPointName(name) || '' });
            }
          }
        }
      });
    } catch (e) {
      return { ok: false, note: 'Failed to parse XML: ' + e.message };
    }

    const mapped = {};
    for (const it of items) {
      if (it.suggested && !mapped[it.suggested]) mapped[it.suggested] = it.p;
    }

    return {
      ok: items.length > 0,
      source: 'ANSYS XML',
      format: 'XML',
      unit,
      defaultAxis: 'z_up',
      points: mapped,
      unmapped: items.slice(0, 120),
      totalExtracted: items.length,
      note: items.length
        ? `ANSYS XML (${unit}): extracted ${items.length} point(s); auto-mapped ${Object.keys(mapped).length} hardpoint(s).`
        : 'No coordinate nodes (<Point>/<Node>/<Joint> with x,y,z) found in XML.',
    };
  }

  // -------- Unified CAD / FEA Dispatcher --------
  function parseCADOrFEA(text, filename, unitHint) {
    const ext = (filename || '').split('.').pop().toLowerCase();
    const trimmed = String(text || '').trim();

    if (ext === 'sldprt' || ext === 'sldasm' || ext === 'slddrw') {
      return {
        ok: false,
        note: `Native binary SolidWorks file (.${ext.toUpperCase()}) cannot be decoded directly offline. In SolidWorks, click File → Save As → choose STEP AP214 (.step), IGES (.igs), DXF (.dxf), or Curve Through XYZ (.sldcrv), then drop that file here.`,
      };
    }
    if (ext === 'wbpj' || ext === 'wbpz' || ext === 'rst' || ext === 'rth') {
      return {
        ok: false,
        note: `Native binary ANSYS archive (.${ext.toUpperCase()}) cannot be decoded directly offline. In ANSYS Mechanical, right-click Mesh/Model → Export → Nastran/ANSYS (.cdb/.inp/.dat), or export Named Selection/Probe coordinates as CSV/XML, then drop that file here.`,
      };
    }

    if (ext === 'step' || ext === 'stp' || /^ISO-10303-21/i.test(trimmed)) {
      return parseSTEP(trimmed);
    }
    if (ext === 'iges' || ext === 'igs') {
      return parseIGES(trimmed);
    }
    if (ext === 'sldcrv' || ext === 'xyz') {
      return parseSLDCRV(trimmed, unitHint);
    }
    if (ext === 'stl') {
      return parseSTL(trimmed, unitHint);
    }
    if (ext === 'cdb' || ext === 'inp' || ext === 'mac' || ext === 'anf' || /\bNBLOCK\b|\bCMBLOCK\b/i.test(trimmed)) {
      return parseANSYS(trimmed, unitHint);
    }
    if (ext === 'xml' || trimmed.startsWith('<?xml')) {
      return parseANSYSXML(trimmed, unitHint);
    }
    if (ext === 'dat' && /\bN\s*,\s*\d+\s*,|\bNBLOCK\b|\bCMBLOCK\b/i.test(trimmed)) {
      return parseANSYS(trimmed, unitHint);
    }

    return null; // Not a CAD/FEA format -> fall back to parser.js (DXF/JSON/CSV/TXT)
  }

  SA.AXIS_PRESETS = AXIS_PRESETS;
  SA.applyAxisPreset = applyAxisPreset;
  SA.parseCADOrFEA = parseCADOrFEA;
})(window);
