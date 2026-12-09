/* Showcase helpers shared by every page. Loads after data.js (window.ALBION) and ECharts.
 *
 * Data shape (window.ALBION), all times are UNIX seconds (UTC):
 *   guild      {id,name,founder,founded,killFame,deathFame,memberCount,overall{kills,deaths,fame,ratio},topPlayers[]}
 *   alliance   {name,tag,founder,founded,players,guilds[]}
 *   me         {id,name,kf,df,ratio}                         -> the featured player (Galvdon)
 *   members[]  {n,id,kf,df,ratio,pve{Total,Royal,Outlands,Avalon,Hellgate,CorruptedDungeon,Mists},
 *               gat{Fiber,Hide,Ore,Rock,Wood},gatRegion{Total,Royal,Outlands,Avalon},craft,fish,farm,crystal,seen}
 *   weapons    {BASE: {name,cat,catName,role,twoH,range}}    -> BASE = item id without tier/enchant
 *   events[]   guild kill feed (kills by the guild)          -> Event
 *   deaths[]   last deaths of every member                   -> Event
 *   playerKills[], playerTopKills[], guildTopKills[]          -> Event
 *   battles[]  {id,start,end,fame,kills,players,guilds[{n,a,k,d,kf}],alliances[{n,k,d,kf}],us{k,d,kf,p},ourPlayers[{n,k,d,kf}]}
 *   featured   {battleId: {id,start,end,fame,kills,players[{n,g,a,k,d,kf}],events[]}}
 * Event  {id,t,b,f(fame),np(participants),gm(group size),area,k(Player killer),v(Player victim),ps[Player],grp[names],inv(items carried),invT[types]}
 * Player {n,id,g(guild),gid,a(alliance tag),ip,w,oh,hd,ar,sh,cp,mt,fd,pt,bg (item "TYPE" or "TYPE|quality"),dmg?,heal?}
 */
(function () {
  const D = window.ALBION;
  const css = getComputedStyle(document.documentElement);
  // Chart colors. The first eight `cat` hues pass the dataviz validator against the card surface
  // (#2b2c36, dark): lightness band, chroma floor, adjacent-pair CVD separation. `info` (alliance) is
  // a light tint of ally blue on purpose: same side, other guild.
  const C = {
    ally: '#3987e5', enemy: '#e66767', third: '#7c8195', primary: '#3987e5', success: '#199e70', warning: '#c98500',
    error: '#e66767', info: '#9fc5f5', text: '#ffffff', sec: '#babcd9', muted: '#9ea3b8', grid: '#383a45', axis: '#4a4c58',
    surface: '#2b2c36', bg: '#24252e', chrome: '#1d1e26',
    cat: ['#3987e5', '#d95926', '#199e70', '#c98500', '#d55181', '#0ca30c', '#9085e9', '#e66767', '#86b6ef', '#e0a64a', '#6cc49a', '#7c8195'],
    // magnitude: one hue, dark (near the surface) to light
    seq: ['#30333f', '#1d4378', '#2563ad', '#3987e5', '#86b6ef', '#cde2fb'],
  };
  const ROLE_LABEL = { tank: 'Tank', healer: 'Healer', support: 'Support', dps: 'DPS', unknown: 'Altro' };
  const ROLE_COLOR = { tank: '#3987e5', healer: '#199e70', support: '#c98500', dps: '#d55181', unknown: '#7c8195' };
  const QUALITY = { 1: 'Normale', 2: 'Buona', 3: 'Notevole', 4: 'Eccellente', 5: 'Capolavoro' };
  const ourIds = new Set([D.guild.id, ...(D.allianceGuildIds || [])]);

  // ---------------------------------------------------------------- numbers & dates
  const nf0 = new Intl.NumberFormat('it-IT', { maximumFractionDigits: 0 });
  const k = (v) => {
    if (v === null || v === undefined || !Number.isFinite(v)) return '—';
    const a = Math.abs(v);
    const s = a >= 1e9 ? (a / 1e9).toFixed(1) + 'B' : a >= 1e6 ? (a / 1e6).toFixed(1) + 'M' : a >= 1e4 ? Math.round(a / 1e3) + 'K' : a >= 1e3 ? (a / 1e3).toFixed(1) + 'K' : String(Math.round(a));
    return (v < 0 ? '−' : '') + s.replace('.', ',');
  };
  const int = (v) => (v === null || v === undefined || !Number.isFinite(v) ? '—' : nf0.format(v));
  const dec = (v, d = 2) => (v === null || v === undefined || !Number.isFinite(v) ? '—' : v.toFixed(d).replace('.', ','));
  const pct = (v, d = 0) => (v === null || v === undefined || !Number.isFinite(v) ? '—' : v.toFixed(d).replace('.', ',') + '%');
  const signed = (v, f = k) => (v > 0 ? '+' : '') + f(v);
  const date = (t) => new Date(t * 1000).toLocaleDateString('it-IT', { day: 'numeric', month: 'short' });
  const dateTime = (t) => new Date(t * 1000).toLocaleString('it-IT', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const time = (t) => new Date(t * 1000).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
  const dayKey = (t) => { const d = new Date(t * 1000); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const hourOf = (t) => new Date(t * 1000).getHours();
  const weekdayOf = (t) => (new Date(t * 1000).getDay() + 6) % 7; // 0 = lunedì
  const WEEKDAYS = ['Lun', 'Mar', 'Mer', 'Gio', 'Ven', 'Sab', 'Dom'];
  const mmss = (s) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // ---------------------------------------------------------------- collections
  const sum = (a, f = (x) => x) => a.reduce((s, x) => s + (f(x) || 0), 0);
  const avg = (a, f = (x) => x) => (a.length ? sum(a, f) / a.length : null);
  const groupBy = (a, f) => a.reduce((m, x) => { const key = f(x); if (key === undefined || key === null) return m; (m[key] = m[key] || []).push(x); return m; }, {});
  const countBy = (a, f) => a.reduce((m, x) => { const key = f(x); if (key === undefined || key === null || key === '') return m; m[key] = (m[key] || 0) + 1; return m; }, {});
  const top = (obj, n = 10) => Object.entries(obj).sort((a, b) => b[1] - a[1]).slice(0, n);
  const median = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
  const histogram = (values, step, min) => { const out = {}; values.forEach((v) => { const b = Math.floor((v - min) / step) * step + min; out[b] = (out[b] || 0) + 1; }); return out; };

  // ---------------------------------------------------------------- items
  const splitType = (t) => { if (!t) return [null, 1]; const [type, q] = t.split('|'); return [type, Number(q || 1)]; };
  const base = (t) => { const [type] = splitType(t); return type ? type.replace(/^T\d_/, '').replace(/@\d$/, '') : null; };
  const tier = (t) => { const [type] = splitType(t); if (!type) return null; const m = type.match(/^T(\d)/); const e = type.match(/@(\d)$/); return m ? Number(m[1]) + (e ? Number(e[1]) / 10 : 0) : null; };
  const tierLabel = (t) => { const v = tier(t); if (v === null) return '—'; const tt = Math.floor(v); const e = Math.round((v - tt) * 10); return `${tt}.${e}`; };
  const quality = (t) => splitType(t)[1];
  const icon = (t, size = 64) => { const [type, q] = splitType(t); return type ? `https://render.albiononline.com/v1/item/${encodeURIComponent(type)}.png?quality=${q}&size=${size}` : ''; };
  const weapon = (t) => D.weapons[base(t)] || null;
  // ZvZ role from the curated weapon-by-weapon table (tools/roles.py). An unknown weapon stays 'unknown', never 'dps'.
  const ROLES = D.roles || (window.ALBION_FEED && window.ALBION_FEED.roles) || {};
  const FAMILY = [['HOLYSTAFF', 'healer'], ['NATURESTAFF', 'healer'], ['HAMMER', 'tank'], ['MACE', 'tank'], ['SWORD', 'dps'], ['AXE', 'dps'], ['DAGGER', 'dps'], ['SPEAR', 'dps'], ['KNUCKLES', 'dps'], ['BOW', 'dps'], ['CROSSBOW', 'dps'], ['FIRESTAFF', 'dps']];
  const roleInfo = (t) => {
    const b = base(t);
    if (!b) return { role: 'unknown', kind: '', sure: false };
    const r = ROLES[b];
    if (r) return { role: r[0], kind: r[1], sure: r[2] };
    const fam = FAMILY.find(([needle]) => b.includes(needle));
    return { role: fam ? fam[1] : 'unknown', kind: '', sure: false };
  };
  const role = (t) => roleInfo(t).role;
  // Who actually killed: the participant with the most damage. The API's Killer is only the last hit,
  // which is often a healer or a support finishing a target someone else brought down.
  // The API lists at most 4 participants, ranked by damage + healing and from BOTH sides (healers included),
  // so only damage dealers on the killer's side count; with none listed, fall back to the last hit.
  const sameSide = (p, k) => (k.a ? p.a === k.a : (k.gid ? p.gid === k.gid : p.g === k.g));
  const killer = (e) => {
    if (!e.k) return e.k;
    const top = (e.ps || []).filter((p) => p.dmg > 0 && p.dmg >= (p.heal || 0) && sameSide(p, e.k)).sort((a, b) => b.dmg - a.dmg)[0];
    return top || e.k;
  };
  const pretty = (b) => (b || '').replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
  const itemName = (t) => { const w = weapon(t); if (w) return w.name; const b = base(t); if (!b) return '—'; return pretty(b.replace(/^(MAIN|2H|OFF|HEAD|ARMOR|SHOES|CAPEITEM|CAPE|MOUNT|MEAL|POTION|BAG)_/, '')); };
  const armorClass = (t) => { const b = base(t) || ''; if (/PLATE/.test(b)) return 'Piastre'; if (/LEATHER/.test(b)) return 'Cuoio'; if (/CLOTH/.test(b)) return 'Stoffa'; return null; };
  const isOurs = (p) => !!p && (ourIds.has(p.gid) || p.a === D.alliance.tag);
  const isGuild = (p) => !!p && p.gid === D.guild.id;
  const iconImg = (t, size = 32, title) => (t ? `<img class="ic" src="${icon(t, 64)}" width="${size}" height="${size}" loading="lazy" onerror="this.onerror=null;this.removeAttribute('src');this.classList.add('ic--empty')" alt="${esc(title || itemName(t))}" title="${esc((title || itemName(t)) + ' · ' + tierLabel(t))}">` : `<span class="ic ic--empty" style="width:${size}px;height:${size}px"></span>`);
  const SLOTS = [['bg', 'Borsa'], ['hd', 'Elmo'], ['cp', 'Mantello'], ['w', 'Arma'], ['ar', 'Armatura'], ['oh', 'Secondaria'], ['pt', 'Pozione'], ['sh', 'Scarpe'], ['fd', 'Cibo'], ['mt', 'Cavalcatura']];
  const gear = (p, size = 40) => `<div class="gear">${SLOTS.map(([key, label]) => `<div class="gear__slot" title="${label}">${p && p[key] ? iconImg(p[key], size) : `<span class="ic ic--empty" style="width:${size}px;height:${size}px"></span>`}</div>`).join('')}</div>`;

  // ---------------------------------------------------------------- battles helpers
  const engages = (events, gap = 45) => {
    const out = [];
    [...events].sort((a, b) => a.t - b.t).forEach((e) => {
      const last = out[out.length - 1];
      if (last && e.t - last.end <= gap) { last.end = e.t; last.events.push(e); } else out.push({ start: e.t, end: e.t, events: [e] });
    });
    return out;
  };

  // ---------------------------------------------------------------- echarts
  const GRIDLINE = 'rgba(255,255,255,0.06)';
  const BASELINE = 'rgba(255,255,255,0.16)';
  const AXIS = { axisLine: { lineStyle: { color: BASELINE } }, axisTick: { show: false }, axisLabel: { color: C.muted, fontFamily: 'Inter', fontSize: 11 }, splitLine: { lineStyle: { color: GRIDLINE } }, nameTextStyle: { color: C.muted, fontSize: 11 } };
  const TOOLTIP = {
    backgroundColor: 'rgba(21,22,29,0.96)', borderColor: 'rgba(255,255,255,0.08)', borderWidth: 1, padding: [8, 12],
    textStyle: { color: '#e8e9f1', fontFamily: 'Inter', fontSize: 12, lineHeight: 18 },
    extraCssText: 'border-radius:10px;box-shadow:0 12px 32px rgba(0,0,0,.45)', confine: true,
  };
  const LEGEND = { textStyle: { color: C.sec, fontSize: 12, fontFamily: 'Inter' }, itemWidth: 8, itemHeight: 8, itemGap: 16, icon: 'circle' };

  // ---------------------------------------------------------------- chart theme
  // Every chart goes through `theme()`, so the pages keep their data logic and the look lives here.
  // Old palette values still written in the pages are mapped to the new ones.
  const TONE = {
    '#5865f2': '#3987e5', '#a3aaf5': '#86b6ef', '#3f4aa8': '#33507a', '#3a4a8a': '#2c4466', '#c3c8fa': '#cde2fb',
    '#00b0f4': '#9fc5f5', '#4cc6f7': '#86b6ef', '#57f287': '#199e70', '#3fae68': '#199e70', '#b8e986': '#6cc49a',
    '#fda220': '#c98500', '#ffb86b': '#e0a64a', '#ffd59a': '#ecc98a', '#eb459e': '#d55181', '#c792ea': '#9085e9',
    '#f0596c': '#e66767', '#c4475a': '#c4555a',
  };
  const TONE_RGB = [['88,101,242', '57,135,229'], ['253,162,32', '201,133,0'], ['87,242,135', '25,158,112'], ['0,176,244', '159,197,245'], ['240,89,108', '230,103,103']];
  const tone = (v) => {
    if (typeof v !== 'string' || (v[0] !== '#' && v[0] !== 'r')) return v;
    const s = v.trim().toLowerCase();
    if (TONE[s]) return TONE[s];
    if (s.startsWith('rgba(')) {
      const flat = s.replace(/\s+/g, '');
      const hit = TONE_RGB.find(([a]) => flat.startsWith(`rgba(${a},`));
      if (hit) return flat.replace(hit[0], hit[1]);
    }
    return v;
  };
  const retone = (o, depth = 0) => {
    if (depth > 14 || !o || typeof o !== 'object') return;
    for (const key of Object.keys(o)) {
      const v = o[key];
      if (typeof v === 'string') { const t = tone(v); if (t !== v) o[key] = t; } else if (v && typeof v === 'object') retone(v, depth + 1);
    }
  };
  // Same mapping for HTML the pages write with inline colors (tiles, chips, tooltips).
  const TONE_RE = new RegExp(Object.keys(TONE).join('|'), 'gi');
  const toneText = (s) => s
    .replace(TONE_RE, (m) => TONE[m.toLowerCase()])
    .replace(/rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/gi, (m, r, g, b) => { const hit = TONE_RGB.find(([a]) => a === `${r},${g},${b}`); return hit ? `rgba(${hit[1]}` : m; });
  const toneNode = (el) => {
    const s = el.getAttribute && el.getAttribute('style');
    if (s) { const t = toneText(s); if (t !== s) el.setAttribute('style', t); }
  };
  new MutationObserver((records) => {
    for (const r of records) for (const n of r.addedNodes) if (n.nodeType === 1) { toneNode(n); n.querySelectorAll('[style]').forEach(toneNode); }
  }).observe(document.documentElement, { childList: true, subtree: true });
  // Colors computed inside functions (custom series, per-item color callbacks) are mapped on the way out.
  const toned = (f) => (typeof f === 'function' ? (...a) => { const v = f(...a); if (typeof v === 'string') return tone(v); retone(v); return v; } : f);
  const arr = (v) => (v == null ? [] : Array.isArray(v) ? v : [v]);
  const rgb = (c) => {
    if (typeof c !== 'string') return null;
    let m = /^#([0-9a-f]{6})$/i.exec(c.trim());
    if (m) { const n = parseInt(m[1], 16); return [n >> 16, (n >> 8) & 255, n & 255]; }
    m = /^rgba?\((\d+),\s*(\d+),\s*(\d+)/i.exec(c.trim());
    return m ? [+m[1], +m[2], +m[3]] : null;
  };
  const alpha = (c, a) => { const x = rgb(c); return x ? `rgba(${x[0]},${x[1]},${x[2]},${a})` : c; };
  const fade = (c, top, horizontal = false) => (rgb(c)
    ? new echarts.graphic.LinearGradient(0, 0, horizontal ? 1 : 0, horizontal ? 0 : 1, [{ offset: 0, color: alpha(c, top) }, { offset: 1, color: alpha(c, 0) }])
    : null);
  const INDIGO_RAMP = ['#3a4a8a', '#2c4466', '#5865f2', '#3987e5', '#a3aaf5', '#86b6ef'];
  const NUMERIC = new Set(['value', 'log', 'time']);
  const INSIDE = /^inside/;

  /** Two value axes on one grid read as two scales: give the second measure its own panel below. */
  const splitDualAxis = (o, height) => {
    const ys = o.yAxis;
    if (!Array.isArray(ys) || ys.length !== 2 || Array.isArray(o.xAxis) || Array.isArray(o.grid) || !o.xAxis) return false;
    if (ys.some((y) => y.gridIndex || !NUMERIC.has(y.type || 'value'))) return false;
    const series = arr(o.series);
    if (!series.some((s) => s.yAxisIndex === 1) || series.some((s) => s.coordinateSystem && s.coordinateSystem !== 'cartesian2d')) return false;
    const g = o.grid || {};
    const px = (v, d) => (v == null ? d : typeof v === 'number' ? v : String(v).endsWith('%') ? (parseFloat(v) / 100) * height : parseFloat(v) || d);
    const top = Math.max(px(g.top, 36), 34); // room for the first panel's name
    const bottom = px(g.bottom, 28);
    const gap = 30;
    const room = Math.max(120, height - top - bottom - gap);
    const h0 = Math.round(room * 0.56);
    const base = { ...g }; delete base.top; delete base.bottom; delete base.height;
    o.grid = [{ ...base, top, height: h0 }, { ...base, top: top + h0 + gap, height: room - h0 }];
    const x = o.xAxis;
    o.xAxis = [{ ...x, axisLabel: { ...(x.axisLabel || {}), show: false } }, { ...x, gridIndex: 1 }];
    // Each panel is titled by its axis name, or by the series drawn on it.
    const panelName = (i) => ys[i].name || series.filter((s) => (s.yAxisIndex || 0) === i && s.name).map((s) => s.name).join(' · ');
    const named = (i) => ({ name: panelName(i), nameLocation: 'end', nameGap: 10, nameTextStyle: { color: C.sec, fontSize: 11, fontWeight: 600, align: 'left' } });
    const y1 = { ...ys[1], gridIndex: 1, position: 'left', offset: 0, splitLine: { ...(ys[0].splitLine || AXIS.splitLine), show: true }, ...named(1) };
    o.yAxis = [{ ...ys[0], position: 'left', ...named(0) }, y1];
    o.series = series.map((s) => (s.yAxisIndex === 1 ? { ...s, xAxisIndex: 1 } : s));
    o.axisPointer = { link: [{ xAxisIndex: 'all' }], ...(o.axisPointer || {}) };
    if (o.dataZoom) o.dataZoom = arr(o.dataZoom).map((z) => (z.xAxisIndex == null ? { ...z, xAxisIndex: [0, 1] } : z));
    return true;
  };

  const styleAxis = (ax, isY) => {
    if (!ax || typeof ax !== 'object') return ax;
    const numeric = NUMERIC.has(ax.type || (isY ? 'value' : 'category'));
    const line = ax.axisLine || {};
    const split = ax.splitLine || {};
    return {
      ...ax,
      axisLine: numeric ? { ...line, show: line.show === true } : { ...line, lineStyle: { ...(line.lineStyle || {}), color: BASELINE } },
      axisTick: { ...(ax.axisTick || {}), show: ax.axisTick ? ax.axisTick.show === true : false },
      axisLabel: { color: C.muted, fontFamily: 'Inter', fontSize: 11, hideOverlap: true, ...(ax.axisLabel || {}) },
      splitLine: { ...split, lineStyle: { ...(split.lineStyle || {}), color: !split.lineStyle || !split.lineStyle.color || split.lineStyle.color === C.grid ? GRIDLINE : split.lineStyle.color, type: 'solid', width: 1 } },
      splitArea: { show: false },
      nameTextStyle: { color: C.muted, fontSize: 11, ...(ax.nameTextStyle || {}) },
    };
  };

  const styleTooltip = (t) => {
    const out = { ...TOOLTIP, ...t, textStyle: { ...TOOLTIP.textStyle, ...(t.textStyle || {}) } };
    if (out.backgroundColor === C.chrome) out.backgroundColor = TOOLTIP.backgroundColor;
    const ap = out.axisPointer || (out.trigger === 'axis' ? { type: 'line' } : null);
    if (ap) {
      const type = ap.type || 'line';
      out.axisPointer = {
        ...ap,
        ...(type === 'shadow' ? { shadowStyle: { color: 'rgba(255,255,255,0.04)', ...(ap.shadowStyle || {}) } } : {}),
        ...(type === 'line' ? { lineStyle: { color: 'rgba(255,255,255,0.22)', width: 1, type: 'solid', ...(ap.lineStyle || {}) } } : {}),
        ...(type === 'cross' ? { crossStyle: { color: 'rgba(255,255,255,0.22)', ...(ap.crossStyle || {}) }, label: { backgroundColor: C.chrome, color: '#e8e9f1', ...(ap.label || {}) } } : {}),
      };
    }
    return out;
  };

  const styleLegend = (l) => {
    const keepIcon = l.icon && !['roundRect', 'rect', 'circle'].includes(l.icon);
    return { ...l, icon: keepIcon ? l.icon : 'circle', itemWidth: keepIcon ? l.itemWidth : 8, itemHeight: keepIcon ? l.itemHeight : 8, itemGap: l.itemGap ?? 16, inactiveColor: '#4a4c58', textStyle: { color: C.sec, fontSize: 12, fontFamily: 'Inter', ...(l.textStyle || {}) } };
  };

  const styleMarks = (s) => {
    if (s.markLine) {
      const ml = s.markLine;
      s.markLine = { symbol: 'none', ...ml, lineStyle: { width: 1, type: 'dashed', color: 'rgba(255,255,255,0.3)', ...(ml.lineStyle || {}) }, label: { color: C.muted, fontSize: 11, fontFamily: 'Inter', backgroundColor: C.surface, padding: [1, 4], borderRadius: 3, ...(ml.label || {}) } };
    }
    if (s.markArea) s.markArea = { ...s.markArea, label: { color: C.muted, fontSize: 11, fontFamily: 'Inter', ...(s.markArea.label || {}) } };
    if (s.markPoint && s.markPoint.label) s.markPoint = { ...s.markPoint, label: { fontSize: 11, ...s.markPoint.label } };
  };

  const outsideLabel = (label) => (label && label.show && !label.color && !INSIDE.test(label.position || '') ? { ...label, color: C.sec, fontSize: label.fontSize || 11 } : label);

  const styleSeries = (s, i, o) => {
    if (!s || typeof s !== 'object') return s;
    s = { ...s };
    if (s.renderItem) s.renderItem = toned(s.renderItem);
    for (const key of ['itemStyle', 'lineStyle', 'areaStyle']) {
      if (s[key] && typeof s[key].color === 'function') s[key] = { ...s[key], color: toned(s[key].color) };
    }
    const own = s.itemStyle && typeof s.itemStyle.color === 'string' ? s.itemStyle.color : (s.lineStyle && typeof s.lineStyle.color === 'string' ? s.lineStyle.color : (typeof s.color === 'string' ? s.color : null));
    const color = own || (o.color || C.cat)[i % (o.color || C.cat).length];
    styleMarks(s);
    if (s.type === 'bar') {
      if (s.coordinateSystem === 'polar') return s;
      const ys = arr(o.yAxis);
      const y = ys[s.yAxisIndex || 0];
      const horizontal = !!(y && y.type === 'category');
      const values = arr(s.data).map((d) => (d && typeof d === 'object' ? (Array.isArray(d) ? d[horizontal ? 0 : 1] : d.value) : d));
      const negative = values.some((v) => typeof v === 'number' && v < 0);
      const radius = s.stack ? 2 : negative ? 3 : horizontal ? [0, 4, 4, 0] : [4, 4, 0, 0];
      if (s.barWidth == null && s.barMaxWidth == null) s.barMaxWidth = 24;
      s.itemStyle = { borderRadius: radius, ...(s.stack ? { borderColor: C.surface, borderWidth: 1 } : {}), ...(s.itemStyle || {}) };
      s.label = outsideLabel(s.label);
    } else if (s.type === 'line') {
      s.lineStyle = { width: 2, cap: 'round', join: 'round', ...(s.lineStyle || {}) };
      // Straight segments: smoothing invents peaks and dips between the real points.
      if (s.smooth === true) s.smooth = false;
      const n = arr(s.data).length;
      if (s.showSymbol == null && s.symbol !== 'none') s.showSymbol = n <= 14;
      if (s.symbol == null || s.symbol === 'emptyCircle') s.symbol = 'circle';
      if (s.symbolSize == null) s.symbolSize = 7;
      s.itemStyle = { borderColor: C.surface, borderWidth: 2, ...(s.itemStyle || {}) };
      const a = s.areaStyle;
      if (a && a.opacity !== 0 && a.color !== 'transparent' && a.color !== 'none' && (!a.color || typeof a.color === 'string')) {
        const baseColor = a.color || color;
        if (s.stack) s.areaStyle = { ...a, color: alpha(baseColor, 1), opacity: Math.min(a.opacity ?? 0.3, 0.32) };
        else { const g = fade(baseColor, 0.24); if (g) s.areaStyle = { ...a, color: g, opacity: 1 }; }
      }
      s.label = outsideLabel(s.label);
      s.emphasis = { focus: 'series', ...(s.emphasis || {}) };
    } else if (s.type === 'scatter') {
      s.itemStyle = { opacity: 0.85, borderColor: C.surface, borderWidth: 1, ...(s.itemStyle || {}) };
      s.label = outsideLabel(s.label);
    } else if (s.type === 'pie') {
      if (!s.roseType && !Array.isArray(s.radius)) {
        const outer = s.radius ?? '72%';
        s.radius = [typeof outer === 'number' ? Math.round(outer * 0.62) : `${Math.round(parseFloat(outer) * 0.62)}%`, outer];
      }
      s.itemStyle = { borderColor: C.surface, borderWidth: 2, borderRadius: 4, ...(s.itemStyle || {}) };
      const lab = s.label || {};
      s.label = { fontSize: 11, fontFamily: 'Inter', ...(INSIDE.test(lab.position || '') ? {} : { color: C.sec }), ...lab };
      s.labelLine = { length: 8, length2: 10, ...(s.labelLine || {}), lineStyle: { color: 'rgba(255,255,255,0.2)', ...((s.labelLine || {}).lineStyle || {}) } };
    } else if (s.type === 'heatmap') {
      s.itemStyle = { borderColor: C.surface, borderWidth: 2, borderRadius: 3, ...(s.itemStyle || {}) };
    } else if (s.type === 'radar') {
      s.lineStyle = { width: 2, ...(s.lineStyle || {}) };
      if (s.symbolSize == null) s.symbolSize = 4;
      if (s.areaStyle) s.areaStyle = { ...s.areaStyle, opacity: Math.min(s.areaStyle.opacity ?? 0.16, 0.2) };
    } else if (s.type === 'sankey') {
      if (s.nodeWidth == null) s.nodeWidth = 10;
      s.lineStyle = { color: 'gradient', curveness: 0.5, opacity: 0.28, ...(s.lineStyle || {}) };
      s.itemStyle = { borderWidth: 0, borderRadius: 2, ...(s.itemStyle || {}) };
      s.label = { color: C.sec, fontSize: 11, fontFamily: 'Inter', ...(s.label || {}) };
    } else if (s.type === 'graph') {
      s.lineStyle = { opacity: 0.35, ...(s.lineStyle || {}) };
      s.itemStyle = { borderColor: C.surface, borderWidth: 2, ...(s.itemStyle || {}) };
      s.label = { color: C.sec, fontSize: 11, fontFamily: 'Inter', ...(s.label || {}) };
    } else if (s.type === 'boxplot') {
      const stroke = (s.itemStyle && (s.itemStyle.borderColor || s.itemStyle.color)) || color;
      s.itemStyle = { ...(s.itemStyle || {}), color: alpha(stroke, 0.18), borderColor: stroke, borderWidth: 1.5 };
      if (s.boxWidth == null) s.boxWidth = [7, 22];
    } else if (s.type === 'treemap' || s.type === 'sunburst') {
      s.itemStyle = { borderColor: C.surface, borderWidth: 2, borderRadius: 4, ...(s.type === 'treemap' ? { gapWidth: 2 } : {}), ...(s.itemStyle || {}) };
      s.label = { fontSize: 11, fontFamily: 'Inter', ...(s.label || {}) };
    }
    return s;
  };

  const theme = (option, height) => {
    const o = { ...option };
    retone(o);
    const split = splitDualAxis(o, height);
    if (o.xAxis) o.xAxis = Array.isArray(o.xAxis) ? o.xAxis.map((a) => styleAxis(a, false)) : styleAxis(o.xAxis, false);
    if (o.yAxis) o.yAxis = Array.isArray(o.yAxis) ? o.yAxis.map((a) => styleAxis(a, true)) : styleAxis(o.yAxis, true);
    if (o.tooltip) o.tooltip = Array.isArray(o.tooltip) ? o.tooltip.map(styleTooltip) : styleTooltip(o.tooltip);
    if (o.legend) o.legend = Array.isArray(o.legend) ? o.legend.map(styleLegend) : styleLegend(o.legend);
    if (o.title) o.title = arr(o.title).map((t) => ({ ...t, textStyle: { color: C.sec, fontSize: 12, fontWeight: 600, fontFamily: 'Inter', ...(t.textStyle || {}) } }));
    if (o.visualMap) {
      o.visualMap = arr(o.visualMap).map((vm) => {
        const out = { ...vm, textStyle: { color: C.muted, fontSize: 11, fontFamily: 'Inter', ...(vm.textStyle || {}) } };
        const ramp = vm.inRange && vm.inRange.color;
        if (Array.isArray(ramp) && ramp.some((c) => INDIGO_RAMP.includes(String(c).toLowerCase()))) out.inRange = { ...vm.inRange, color: C.seq };
        return out;
      });
    }
    if (o.radar) {
      o.radar = arr(o.radar).map((r) => ({
        ...r, splitArea: { show: false },
        splitLine: { lineStyle: { color: 'rgba(255,255,255,0.08)' } }, axisLine: { lineStyle: { color: 'rgba(255,255,255,0.08)' } },
        axisName: { color: C.sec, fontSize: 11, fontFamily: 'Inter', ...(r.axisName || {}) },
      }));
    }
    if (o.series) o.series = arr(o.series).map((s, i) => styleSeries(s, i, o));
    return {
      option: { backgroundColor: 'transparent', textStyle: { fontFamily: 'Inter', color: C.muted }, animationDuration: 600, animationEasing: 'cubicOut', color: C.cat, ...o },
      split,
    };
  };

  const charts = [];
  const chart = (el, option) => {
    const node = typeof el === 'string' ? document.getElementById(el) : el;
    const height = node.clientHeight || parseFloat(node.style.height) || 300;
    const themed = theme(option, height);
    if (themed.split) {
      // The second measure got its own panel: give the chart the room for it.
      const taller = Math.round(height * 1.3);
      node.style.height = `${taller}px`;
      Object.assign(themed, theme(option, taller));
    }
    const c = echarts.init(node, null, { renderer: 'canvas' });
    c.setOption(themed.option);
    charts.push(c);
    // Cards are added to the grid one at a time, so a chart is first sized while its card still
    // fills the whole row. Follow the container instead of the window to shrink it afterwards.
    let pending = 0;
    new ResizeObserver(() => {
      cancelAnimationFrame(pending);
      pending = requestAnimationFrame(() => { try { c.resize(); } catch (err) { console.warn('chart resize', err); } });
    }).observe(node);
    return c;
  };

  // ---------------------------------------------------------------- layout
  const PAGES = [
    ['index.html', 'Panoramica'], ['guild.html', 'Gilda'], ['roster.html', 'Membri'], ['player.html', 'Giocatore'], ['alliance.html', 'Alleanza'],
    ['battles.html', 'Battaglie'], ['fights.html', 'Fight'], ['mass.html', 'Mass'], ['comps.html', 'Composizioni'], ['rivals.html', 'Avversari'],
    ['intrecci.html', 'Intrecci'], ['deaths.html', 'Morti'], ['killboard.html', 'Killboard'], ['roles.html', 'Ruoli armi'],
  ];
  const page = ({ title, subtitle, active, meta = [] }) => {
    const root = document.getElementById('app');
    root.innerHTML = `
      <nav class="topnav" aria-label="Showcase">
        <span class="topnav__brand">${esc(D.guild.name)} <span class="topnav__tag">${esc(D.alliance.tag || '')}</span></span>
        ${PAGES.map(([href, label]) => `<a href="${href}" ${href === active ? 'aria-current="page"' : ''}>${label}</a>`).join('')}
      </nav>
      <main class="page" id="main">
        <header class="hero">
          <h1 class="page-title">${title}</h1>
          ${subtitle ? `<p class="subtitle">${subtitle}</p>` : ''}
          ${meta.length ? `<div class="meta">${meta.map((m) => `<span>${m}</span>`).join('')}</div>` : ''}
        </header>
      </main>
      <footer class="foot">Dati reali dall'API ufficiale Albion Online (gameinfo, server Europe) · snapshot del ${new Date(D.generatedAt * 1000).toLocaleString('it-IT')}</footer>`;
    return document.getElementById('main');
  };
  const node = (html) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; };
  const append = (parent, html) => { const n = node(html); parent.appendChild(n); return n; };
  const band = (parent, items, inset = false) => append(parent, `<div class="band ${inset ? 'band--inset' : ''}">${items.map((i) => `<div><span class="l">${i.l}</span><span class="v ${i.c || ''}">${i.v}</span><span class="h">${i.h || ''}</span></div>`).join('')}</div>`);
  const grid = (parent, cls = 'grid') => append(parent, `<div class="${cls}"></div>`);
  const heading = (parent, title, text) => append(parent, `<div class="group-head"><h2>${title}</h2>${text ? `<p>${text}</p>` : ''}</div>`);
  let uid = 0;
  /** A card with a title, an insight line and either a chart (option) or custom html. Returns {card, body, chart}. */
  const section = (parent, { title, insight, option, html, height = 300, legend, badge, wide }) => {
    const id = `c${++uid}`;
    const card = append(parent, `
      <section class="card ${wide ? 'card--wide' : ''}" aria-labelledby="${id}-t">
        <div class="card-head">
          <div><h3 class="section-title" id="${id}-t">${title}${badge ? ` <span class="badge-new">${badge}</span>` : ''}</h3>${insight ? `<p class="insight">${insight}</p>` : ''}</div>
          ${legend ? `<div class="legend">${legend.map(([color, label]) => `<span><i class="swatch" style="background:${tone(color)}"></i>${label}</span>`).join('')}</div>` : ''}
        </div>
        <div class="card-body"></div>
      </section>`);
    const body = card.querySelector('.card-body');
    let c = null;
    if (html) body.innerHTML = html;
    if (option) { const el = append(body, `<div class="chart" id="${id}" style="height:${height}px" role="img" aria-label="${esc(title)}"></div>`); c = chart(el, typeof option === 'function' ? option() : option); }
    return { card, body, chart: c };
  };
  /** columns: [{label, render(row) -> html, num?: boolean, cls?}] */
  const table = (rows, columns, { max = 50 } = {}) => `
    <div class="table-scroll"><table class="table">
      <thead><tr>${columns.map((c) => `<th scope="col" class="${c.num ? 'r' : ''}">${c.label}</th>`).join('')}</tr></thead>
      <tbody>${rows.slice(0, max).map((r, i) => `<tr>${columns.map((c) => `<td class="${c.num ? 'r num' : ''} ${c.cls || ''}">${c.render(r, i)}</td>`).join('')}</tr>`).join('')}</tbody>
    </table></div>`;
  const chip = (text, tone = 'neutral') => `<span class="chip chip--${tone}">${text}</span>`;
  const bar = (value, max, color = C.primary) => `<span class="minibar"><span style="width:${max > 0 ? Math.max(2, (value / max) * 100) : 0}%;background:${tone(color)}"></span></span>`;
  const avatar = (name, ours = true) => `<span class="avatar ${ours ? '' : 'avatar--enemy'}">${esc((name || '?').slice(0, 2).toUpperCase())}</span>`;

  window.SC = {
    D, C, ROLE_LABEL, ROLE_COLOR, QUALITY, WEEKDAYS, SLOTS,
    k, int, dec, pct, signed, date, dateTime, time, dayKey, hourOf, weekdayOf, mmss, esc,
    sum, avg, groupBy, countBy, top, median, histogram,
    splitType, base, tier, tierLabel, quality, icon, weapon, role, roleInfo, killer, itemName, armorClass, isOurs, isGuild, iconImg, gear,
    engages, AXIS, TOOLTIP, LEGEND, chart, charts, tone, alpha,
    page, node, append, band, grid, heading, section, table, chip, bar, avatar,
  };
})();
