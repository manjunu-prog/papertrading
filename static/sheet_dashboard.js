const $ = id => document.getElementById(id);
let sheetData = null, refreshInterval = 180, countdown = refreshInterval, selectedStock = '', analysisIndex = 'NIFTY', fvgDetailsVisible = false;

function compact(v) {
  const n = Number(v || 0);
  if (!Number.isFinite(n)) return '—';
  if (Math.abs(n) >= 1e7) return `${(n / 1e7).toFixed(2)}Cr`;
  if (Math.abs(n) >= 1e5) return `${(n / 1e5).toFixed(2)}L`;
  if (Math.abs(n) >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return Math.round(n).toLocaleString('en-IN');
}
function raw(v) {
  const s = String(v || '').replace(/,/g, '').trim();
  if (!s || s === '-') return 0;
  const sign = s.startsWith('-') ? -1 : 1, t = s.replace('-', '');
  const m = t.endsWith('Cr') ? 1e7 : t.endsWith('L') ? 1e5 : t.endsWith('K') ? 1e3 : 1;
  return sign * (parseFloat(t) || 0) * m;
}
function esc(v) { return String(v ?? '').replace(/[&<>'"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[c])); }
function cls(v) { const s = String(v || '').toUpperCase(); return s.includes('BULLISH') ? 'bullish' : s.includes('BEARISH') ? 'bearish' : 'neutral'; }
function directionCls(v) { const s = String(v || '').toUpperCase(); return s.includes('UP') ? 'direction-up' : s.includes('DOWN') ? 'direction-down' : 'direction-neutral'; }
function sheetDate(value) { const text = String(value || '').trim().replace(' ', 'T'); return new Date(text.replace(/T(\d):/, 'T0$1:')); }
function strikeKey(v) { const m = String(v || '').match(/(\d+)\s*(PE|CE)/i); return m ? `${m[1]}${m[2].toUpperCase()}` : ''; }
function strikeDisplay(rows, index, field) { const value = String(rows[index]?.[field] || '—'); const current = strikeKey(value); const older = strikeKey(rows[index + 1]?.[field]); return current && older && current !== older ? `+ ${value}` : value; }
function strikeFlowHtml(row, rows, index, field) { const value = strikeDisplay(rows, index, field); if (value === '—') return value; const pe = raw(row['PE Vol']), ce = raw(row['CE Vol']); const isCall = field.includes('CE'); const up = ce !== pe && (isCall ? ce > pe : pe > ce); const down = ce !== pe && !up; const arrow = up ? '▲' : down ? '▼' : '↔'; const arrowClass = up ? 'arrow-up' : down ? 'arrow-down' : 'arrow-neutral'; return `<span class="${arrowClass}">${arrow}</span> ${esc(value)}`; }
function fvgClass(value) { const s = String(value || '').toUpperCase(); return s.includes('BULLISH') ? 'fvg bullish-fvg' : s.includes('BEARISH') || s.includes('BEAR') ? 'fvg bearish-fvg' : s.includes('IFVG') ? 'fvg neutral-fvg' : 'fvg'; }
function formatFvg(value) {
  const text = String(value || '').trim();
  if (!text || text === '-') return '—';
  const pointText = (low, high) => { const points = Math.abs(Number(high) - Number(low)); return Number.isInteger(points) ? String(points) : points.toFixed(2).replace(/0+$/, '').replace(/\.$/, ''); };
  const item = (number, time, points, type) => `<span class="fvg-item ${type}"><b>${number}</b><span>${esc(time)}</span><em>${points} pts</em></span>`;
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const series = lines.map((line, index) => ({ index, time: (line.match(/@\s*(\d{1,2}:\d{2})/) || [])[1] || '99:99' })).sort((a, b) => {
    const minutes = time => { const [hours, mins] = time.split(':').map(Number); return hours * 60 + mins; };
    return minutes(a.time) - minutes(b.time) || a.index - b.index;
  });
  return lines.map((line, index) => {
    const number = series.findIndex(entry => entry.index === index) + 1;
    const pair = line.match(/^(BULLISH FVG|BEARISH FVG|BULLFVG|BEARFVG)\s+CREATED\s*@\s*(\d{1,2}:\d{2})\s*\[\s*([\d.]+)\s*[-–]\s*([\d.]+)\s*\]\s*\|\s*BROKEN\s*@\s*(\d{1,2}:\d{2})\s*=\s*iFVG\s+INTERNAL\s*[-–]\s*(?:BULL|BEAR)(?:\s*\[\s*([\d.]+)\s*[-–]\s*([\d.]+)\s*\])?$/i);
    if (pair) {
      const baseType = pair[1].toUpperCase().startsWith('BEAR') ? 'bearish-fvg' : 'bullish-fvg';
      const points = pointText(pair[3], pair[4]);
      return `<span class="fvg-pair">${item(number, pair[2], points, baseType)}<span class="fvg-equals">=</span>${item(number, pair[5], points, 'ifvg-fvg')}</span>`;
    }
    const regular = line.match(/^(?:BULLISH|BEARISH)\s+FVG\s*@\s*(\d{1,2}:\d{2})\s*\[\s*([\d.]+)\s*[-–]\s*([\d.]+)\s*\]$/i);
    if (regular) return item(number, regular[1], pointText(regular[2], regular[3]), line.toUpperCase().startsWith('BULLISH') ? 'bullish-fvg' : 'bearish-fvg');
    const standalone = line.match(/^iFVG\s+INTERNAL\s*[-–]\s*(?:BULL|BEAR)\s*@\s*(\d{1,2}:\d{2})\s*\[\s*([\d.]+)\s*[-–]\s*([\d.]+)\s*\]$/i);
    if (standalone) return item(number, standalone[1], pointText(standalone[2], standalone[3]), 'ifvg-fvg');
    return `<span class="fvg-raw">${esc(line)}</span>`;
  }).join('');
}
function parseFvgRecords(value, timeframe) {
  const text = String(value || '').trim();
  if (!text || text === '-') return [];
  const records = [];
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  lines.forEach(line => {
    const pair = line.match(/^(BULLISH FVG|BEARISH FVG|BULLFVG|BEARFVG)\s+CREATED\s*@\s*(\d{1,2}:\d{2})\s*\[\s*([\d.]+)\s*[-–]\s*([\d.]+)\s*\]\s*\|\s*BROKEN\s*@\s*(\d{1,2}:\d{2})\s*=\s*iFVG\s+INTERNAL\s*[-–]\s*(?:BULL|BEAR)(?:\s*\[\s*([\d.]+)\s*[-–]\s*([\d.]+)\s*\])?$/i);
    if (pair) {
      const type = pair[1].toUpperCase().startsWith('BEAR') ? 'bearish-fvg' : 'bullish-fvg';
      const points = Math.abs(Number(pair[4]) - Number(pair[3]));
      records.push({ time: pair[2], points, type, timeframe, pairKey: `${pair[2]}-${pair[5]}-${pair[3]}-${pair[4]}`, broken: { time: pair[5], points, type: 'ifvg-fvg', timeframe, pairKey: `${pair[2]}-${pair[5]}-${pair[3]}-${pair[4]}` } });
      return;
    }
    const regular = line.match(/^(?:BULLISH|BEARISH)\s+FVG\s*@\s*(\d{1,2}:\d{2})\s*\[\s*([\d.]+)\s*[-–]\s*([\d.]+)\s*\]$/i);
    if (regular) { records.push({ time: regular[1], points: Math.abs(Number(regular[3]) - Number(regular[2])), type: line.toUpperCase().startsWith('BULLISH') ? 'bullish-fvg' : 'bearish-fvg', timeframe }); return; }
    const standalone = line.match(/^iFVG\s+INTERNAL\s*[-–]\s*(?:BULL|BEAR)\s*@\s*(\d{1,2}:\d{2})\s*\[\s*([\d.]+)\s*[-–]\s*([\d.]+)\s*\]$/i);
    if (standalone) records.push({ time: standalone[1], points: Math.abs(Number(standalone[3]) - Number(standalone[2])), type: 'ifvg-fvg', timeframe });
  });
  return records;
}
function fvgTimelineHtml(row, side) {
  const records = ['5m', '15m', '30m'].flatMap(tf => parseFvgRecords(row[`${side} ${tf} FVG`], tf));
  const minutes = time => { const [h, m] = time.split(':').map(Number); return h * 60 + m; };
  records.sort((a, b) => minutes(a.time) - minutes(b.time));
  const numberMap = new Map(); let next = 1;
  records.forEach(record => { if (record.pairKey && numberMap.has(record.pairKey)) record.number = numberMap.get(record.pairKey); else { record.number = next++; if (record.pairKey) numberMap.set(record.pairKey, record.number); } });
  const dot = record => `<span class="timeline-event"><b class="timeline-dot timeframe-${record.timeframe} ${record.type}" title="${esc(`${record.timeframe} · ${record.time} · ${record.points.toFixed(2).replace(/0+$/, '').replace(/\.$/, '')} pts`)}" aria-label="${esc(`${record.timeframe} ${record.time} ${record.points.toFixed(2)} points`)}">${record.number}</b><span class="timeline-detail">${esc(record.time)} · ${record.points.toFixed(2).replace(/0+$/, '').replace(/\.$/, '')} pts</span></span>`;
  return records.map(record => `${dot(record)}${record.broken ? `<span class="timeline-equals">=</span>${dot({ ...record.broken, number: record.number })}` : ''}`).join('') || '<span class="timeline-empty">No FVG</span>';
}
function fvgTimeMapHtml(row, side) {
  const timeframes = ['5m', '15m', '30m'];
  const recordsByTf = Object.fromEntries(timeframes.map(tf => [tf, parseFvgRecords(row[`${side} ${tf} FVG`], tf)]));
  const records = timeframes.flatMap(tf => recordsByTf[tf]);
  const toMinutes = time => { const [h, m] = time.split(':').map(Number); return h * 60 + m; };
  const times = records.flatMap(r => [r.time, r.broken?.time].filter(Boolean)).map(toMinutes);
  const start = Math.min(9 * 60 + 15, ...(times.length ? times : [9 * 60 + 15]));
  const end = Math.max(15 * 60 + 30, ...(times.length ? times : [15 * 60 + 30]));
  const pct = value => Math.max(0, Math.min(100, (value - start) / Math.max(1, end - start) * 100));
  const formatTime = mins => `${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`;
  const labels = Array.from({ length: Math.floor((end - start) / 30) + 1 }, (_, i) => start + i * 30).map(mins => `<span style="left:${pct(mins)}%">${formatTime(mins)}</span>`).join('');
  const lane = tf => recordsByTf[tf].map(record => {
    const left = pct(toMinutes(record.time));
    const broken = record.broken ? pct(toMinutes(record.broken.time)) : null;
    const point = record.points.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
    const data = `data-side="${side}" data-timeframe="${tf}" data-created="${esc(record.time)}" data-points="${point}" data-broken="${esc(record.broken?.time || '')}"`;
    const block = `<span class="fvg-block ${record.type}" style="left:${left}%" ${data} title="${esc(`${tf} ${record.time} · ${point} pts`)}"><b>${esc(record.time)}</b></span>`;
    const activity = record.broken ? `<span class="fvg-activity" style="left:${broken}%" ${data} title="Broken at ${esc(record.broken.time)}">✦</span>` : '';
    return `${block}${activity}`;
  }).join('') || '<span class="lane-empty">No FVG</span>';
  return `<div class="time-map"><div class="time-axis"><span class="axis-spacer"></span><div class="axis-line">${labels}</div></div>${timeframes.map(tf => `<div class="time-lane"><b>${tf}</b><div class="lane-line">${lane(tf)}</div></div>`).join('')}</div>`;
}
function status(t, good = true) { $('status').textContent = t; $('dot').className = `dot ${good ? 'good' : 'bad'}`; }

function card(r, max) {
  const ce = raw(r['CE Vol']), pe = raw(r['PE Vol']);
  return `<button type="button" class="stock-card stock-trigger ${cls(r.SENTIMENT)}" data-stock="${esc(r.Stock)}" aria-label="Open 5 minute history for ${esc(r.Stock)}"><div class="stock-head"><b>${esc(r.Stock)}</b><span>${esc(r['Spot LTP'] || '')}</span></div><div class="stock-sentiment">${esc(r.SENTIMENT || 'NEUTRAL')}</div><div class="volume-track"><span class="bar-ce" style="width:${Math.min(100, ce / max * 100)}%"></span><span class="bar-pe" style="width:${Math.min(100, pe / max * 100)}%"></span></div><div class="stock-foot"><span class="ce-text">CE ${esc(r['CE Vol'] || '—')}</span><span class="pe-text">PE ${esc(r['PE Vol'] || '—')}</span></div></button>`;
}
function bindStockCards() { document.querySelectorAll('.stock-trigger').forEach(b => b.addEventListener('click', () => openStockHistory(b.dataset.stock))); }

function renderFlow(d) {
  const latest = d.latest || {}, stocks = d.stock_rows || [];
  const bull = stocks.filter(r => cls(r.SENTIMENT) === 'bullish'), bear = stocks.filter(r => cls(r.SENTIMENT) === 'bearish'), neu = stocks.filter(r => cls(r.SENTIMENT) === 'neutral');
  const max = Math.max(1, ...stocks.map(r => Math.max(raw(r['CE Vol']), raw(r['PE Vol']))));
  $('bullishCards').innerHTML = bull.slice().sort((a, b) => raw(b['CE Vol']) - raw(a['CE Vol'])).map(r => card(r, max)).join('') || '<div class="empty">No bullish rows</div>';
  $('bearishCards').innerHTML = bear.slice().sort((a, b) => raw(b['PE Vol']) - raw(a['PE Vol'])).map(r => card(r, max)).join('') || '<div class="empty">No bearish rows</div>';
  $('neutralCards').innerHTML = neu.map(r => `<button type="button" class="neutral-chip stock-trigger" data-stock="${esc(r.Stock)}">${esc(r.Stock)}</button>`).join('') || '<span class="neutral-chip">None</span>';
  bindStockCards();
  $('bullishMeta').textContent = `${bull.length} stocks · top volume leaders`; $('bearishMeta').textContent = `${bear.length} stocks · downside pressure`; $('laneSummary').textContent = `${bull.length} bullish · ${bear.length} bearish`; $('stockCount').textContent = stocks.length;
  $('sentiment').textContent = latest.SENTIMENT || '—'; $('indexTime').textContent = latest.Time || 'Latest index snapshot'; $('ceVol').textContent = latest['CE Vol'] || '—'; $('peVol').textContent = latest['PE Vol'] || '—'; $('ceDelta').textContent = `Δ ${latest['CE Vol Δ'] || '—'}`; $('peDelta').textContent = `Δ ${latest['PE Vol Δ'] || '—'}`;
  const ce = raw(latest['CE Vol']), pe = raw(latest['PE Vol']), total = Math.max(ce + pe, 1);
  $('coreNet').textContent = compact(ce - pe); $('coreCe').textContent = latest['CE Vol'] || '—'; $('corePe').textContent = latest['PE Vol'] || '—'; $('coreCeBar').style.width = `${ce / total * 100}%`; $('corePeBar').style.width = `${pe / total * 100}%`;
}
function renderTables(d) {
  const q = ($('stockSearch').value || '').trim().toUpperCase(), stocks = (d.stock_rows || []).filter(r => !q || String(r.Stock || '').toUpperCase().includes(q));
  $('stockRows').innerHTML = stocks.map(r => `<tr><td>${esc(r.Time)}</td><td class="name">${esc(r.Stock)}</td><td>${esc(r['Spot LTP'])}</td><td class="pe">${esc(r['PE Vol'])}</td><td class="pe">${esc(r['PE Vol Δ'])}</td><td class="ce">${esc(r['CE Vol'])}</td><td class="ce">${esc(r['CE Vol Δ'])}</td><td class="sentiment ${cls(r.SENTIMENT)}">${esc(r.SENTIMENT)}</td><td>${esc(r['PE OI Chg %'])}</td><td>${esc(r['CE OI Chg %'])}</td></tr>`).join('') || '<tr><td colspan="10" class="empty">No matching stocks.</td></tr>';
  const aggregateRows = (d.aggregate_rows || []).slice().reverse();
  $('rows').innerHTML = aggregateRows.map((r, i) => `<tr><td>${esc(r.Time)}</td><td class="pe">${esc(r['PE Vol'])}</td><td class="pe">${esc(r['PE Vol Δ'])}</td><td class="ce">${esc(r['CE Vol'])}</td><td class="ce">${esc(r['CE Vol Δ'])}</td><td class="bullish-count">${esc(r['Bullish Stocks'])}</td><td class="bearish-count">${esc(r['Bearish Stocks'])}</td><td class="strike-pe">${strikeFlowHtml(r, aggregateRows, i, 'Top PE Strike (5m)')}</td><td class="strike-ce">${strikeFlowHtml(r, aggregateRows, i, 'Top CE Strike (5m)')}</td><td class="${directionCls(r['VOLUME DIRECTION'])}">${esc(r['VOLUME DIRECTION'] || '—')}</td><td class="${directionCls(r['OI DIRECTION'])}">${esc(r['OI DIRECTION'] || '—')}</td><td class="sentiment ${cls(r.SENTIMENT)}">${esc(r.SENTIMENT)}</td><td>${esc(r['PE OI Chg %'])}</td><td>${esc(r['CE OI Chg %'])}</td></tr>`).join('') || '<tr><td colspan="14" class="empty">No index history.</td></tr>';
}
let selectedAnalysisStrike = '';
function renderAnalysis(d) {
  const selected = analysisIndex;
  const rows = (d.option_analysis_rows || []).filter(r => selected === 'ALL' || String(r.Index || '').toUpperCase() === selected);
  const contexts = [...new Set(rows.map(r => `${r.Index || '—'} · Underlying ${r.Underlying || '—'}`))];
  $('analysisSummary').textContent = contexts.join('   •   ') || 'No analysis available';
  const metrics = rows.map(r => ({ r, ce: raw(r['CE Vol Added']), pe: raw(r['PE Vol Added']), ceRecords: ['5m','15m','30m'].flatMap(tf => parseFvgRecords(r[`CE ${tf} FVG`], tf)), peRecords: ['5m','15m','30m'].flatMap(tf => parseFvgRecords(r[`PE ${tf} FVG`], tf)) }));
  if (metrics.length) {
    $('analysisSelected').classList.remove('hidden');
    $('analysisSelected').innerHTML = `<div class="all-strikes-label">ALL STRIKES · CLICK ANY FVG BLOCK FOR ITS TIME LOG</div>${metrics.map(m => `<article class="strike-timeline-card"><div class="selected-strike-line"><b>${esc(m.r.Strike)}</b><span>CE ${esc(m.r['CE VWAP'] || '—')} · ${esc(m.r['CE OI Chg %'] || '—')}</span><span>PE ${esc(m.r['PE VWAP'] || '—')} · ${esc(m.r['PE OI Chg %'] || '—')}</span></div><div class="timeline-pair"><div class="timeline-panel"><div class="timeline-title">CE · FVG TIMELINE</div>${fvgTimeMapHtml(m.r, 'CE')}</div><div class="timeline-panel"><div class="timeline-title">PE · FVG TIMELINE</div>${fvgTimeMapHtml(m.r, 'PE')}</div></div><div class="fvg-event-log">Select a colored FVG block to see creation and break details.</div></article>`).join('')}`;
    document.querySelectorAll('.fvg-block,.fvg-activity').forEach(block => block.addEventListener('click', event => { event.stopPropagation(); const card = block.closest('.strike-timeline-card'); const broken = block.dataset.broken; const type = block.classList.contains('fvg-activity') ? 'Broken FVG → IFVG' : block.classList.contains('bullish-fvg') ? 'Bullish FVG' : block.classList.contains('bearish-fvg') ? 'Bearish FVG' : 'IFVG'; card.querySelector('.fvg-event-log').innerHTML = `<b>${type}</b> · ${block.dataset.side} ${block.dataset.timeframe} · created ${block.dataset.created} · ${block.dataset.points} pts${broken ? ` · broken ${broken}` : ' · still active'}`; card.querySelector('.fvg-event-log').classList.add('visible'); }));
  } else $('analysisSelected').classList.add('hidden');
}

function niftyChartRows(d) {
  const candles = (d.nifty_chart?.candles || []).filter(r => r['Candle Time'] && Number.isFinite(Number(r.Open)) && Number.isFinite(Number(r.High)) && Number.isFinite(Number(r.Low)) && Number.isFinite(Number(r.Close)));
  const fvg = (d.nifty_chart?.fvg_rows || []).map((r, i) => ({ ...r, _id: i, bottom: Number(r['FVG Bottom']), top: Number(r['FVG Top']), created: sheetDate(r['FVG Created Time']), type: String(r['FVG Type'] || '').toUpperCase(), tf: String(r.Timeframe || '').toLowerCase() })).filter(r => Number.isFinite(r.bottom) && Number.isFinite(r.top) && !Number.isNaN(r.created.getTime()));
  const byKey = new Map();
  fvg.forEach(r => { if (!r.type.includes('IFVG')) byKey.set(`${r.tf}|${r.created.getHours()}:${String(r.created.getMinutes()).padStart(2, '0')}`, r); });
  fvg.forEach(r => { if (r.type.includes('IFVG')) { const match = r.type.match(/CREATED\s*@\s*(\d{1,2}:\d{2})/i); const base = match && byKey.get(`${r.tf}|${match[1]}`); if (base) { base.broken = r; base.brokenAt = r.created; } } });
  return { candles, fvg: [...byKey.values()].filter(r => r.created >= (candles[0] ? new Date(String(candles[0]['Candle Time']).replace(' ', 'T')) : 0)) };
}
function renderNiftyStructure(d) {
  const { candles, fvg } = niftyChartRows(d);
  if (!candles.length) { $('niftyStructureChart').innerHTML = '<div class="empty">No NIFTY candle data available.</div>'; return; }
  const width = 1240, height = 620, pad = { l: 66, r: 22, t: 34, b: 54 }, priceH = 390, volumeH = 110, innerW = width - pad.l - pad.r;
  const prices = candles.flatMap(r => [Number(r.Low), Number(r.High)]).concat(fvg.flatMap(r => [r.bottom, r.top])).filter(Number.isFinite);
  const min = Math.min(...prices), max = Math.max(...prices), range = Math.max(1, max - min), low = min - range * .04, high = max + range * .04;
  const x = i => pad.l + (candles.length === 1 ? innerW / 2 : i * innerW / (candles.length - 1));
  const y = v => pad.t + (high - v) / Math.max(1, high - low) * priceH;
  const volMax = Math.max(1, ...candles.map(r => raw(r.Volume))), vy = v => pad.t + priceH + volumeH - (v / volMax) * volumeH;
  const candleIndex = time => { const target = time.getTime(); let best = 0, distance = Infinity; candles.forEach((r, i) => { const d = Math.abs(sheetDate(r['Candle Time']).getTime() - target); if (d < distance) { distance = d; best = i; } }); return best; };
  const fvgBand = (r, idx) => { const start = candleIndex(r.created), end = r.brokenAt ? candleIndex(r.brokenAt) : candles.length - 1; const x1 = Math.max(pad.l, x(start) - 7), x2 = Math.max(x1 + 10, x(end) + 7); const color = r.type.includes('BULLISH') ? '#2ce18a' : '#ff5570'; const broken = r.broken ? `<rect class="fvg-zone ifvg-zone" data-fvg-id="${r._id}" x="${x(end)}" y="${y(r.top)}" width="${Math.max(8, width - pad.r - x(end))}" height="${Math.max(4, y(r.bottom) - y(r.top))}" rx="4"/>` : ''; return `<rect class="fvg-zone ${r.type.includes('BULLISH') ? 'bullish-zone' : 'bearish-zone'}" data-fvg-id="${r._id}" x="${x1}" y="${y(r.top)}" width="${x2 - x1}" height="${Math.max(4, y(r.bottom) - y(r.top))}" rx="4"/><line class="fvg-edge" x1="${x1}" x2="${x2}" y1="${y(r.top)}" y2="${y(r.top)}" stroke="${color}"/><text class="fvg-label" x="${x1 + 5}" y="${Math.max(14, y(r.top) - 4)}">${esc(r.tf)} ${r.type.includes('BULLISH') ? 'BULL' : 'BEAR'} · ${esc(String(r['FVG Created Time']).slice(11, 16))}</text>${broken}`; };
  const grid = [0, .25, .5, .75, 1].map(p => `<line class="grid-line" x1="${pad.l}" x2="${width - pad.r}" y1="${pad.t + priceH * p}" y2="${pad.t + priceH * p}"/><text class="axis-label" x="${pad.l - 8}" y="${pad.t + priceH * p + 4}" text-anchor="end">${(high - (high - low) * p).toFixed(0)}</text>`).join('');
  const candlesSvg = candles.map((r, i) => { const o=Number(r.Open), h=Number(r.High), l=Number(r.Low), c=Number(r.Close), up=c>=o, color=up?'#2ce18a':'#ff5570', body=Math.max(2,Math.abs(y(o)-y(c))); return `<line x1="${x(i)}" x2="${x(i)}" y1="${y(h)}" y2="${y(l)}" stroke="${color}" stroke-width="1.4"/><rect x="${x(i)-4}" y="${Math.min(y(o),y(c))}" width="8" height="${body}" fill="${color}" rx="1"><title>${esc(r['Candle Time'])} · O ${o} H ${h} L ${l} C ${c}</title></rect>`; }).join('');
  const volumes = candles.map((r,i) => { const v=raw(r.Volume), color=Number(r.Close)>=Number(r.Open)?'#2ce18a':'#ff5570'; return `<rect x="${x(i)-4}" y="${vy(v)}" width="8" height="${pad.t+priceH+volumeH-vy(v)}" fill="${color}" opacity=".65"><title>${esc(r['Candle Time'])} · Volume ${compact(v)}</title></rect>`; }).join('');
  const labels = candles.map((r,i) => i===0 || i===candles.length-1 || i%Math.max(1,Math.floor(candles.length/8))===0 ? `<text class="axis-label" x="${x(i)}" y="${height-18}" text-anchor="middle">${esc(String(r['Candle Time']).slice(11,16))}</text>` : '').join('');
  const svg = `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="NIFTY price and FVG chart">${grid}<text class="chart-section-label" x="${pad.l}" y="18">NIFTY PRICE · FVG ZONES</text><text class="chart-section-label" x="${pad.l}" y="${pad.t+priceH+16}">5-MIN VOLUME</text>${fvg.map(fvgBand).join('')}${candlesSvg}${volumes}${labels}</svg>`;
  $('niftyStructureChart').innerHTML = svg + '<div class="chart-legend"><span class="ce-text">● Bullish FVG</span><span class="pe-text">● Bearish FVG</span><span class="ifvg-text">● IFVG after break</span><span class="chart-note">Click any zone for CE/PE details</span></div>';
  const detail = $('niftyFvgDetail');
  document.querySelectorAll('.fvg-zone').forEach(zone => zone.addEventListener('click', () => { const r=fvg.find(item=>String(item._id)===zone.dataset.fvgId); if (!r) return; const ce=raw(r['CE Volume Added']), pe=raw(r['PE Volume Added']), diff=ce-pe; detail.innerHTML=`<div><b>${esc(r['FVG Type'])}</b><span>${esc(r.tf)} · created ${esc(String(r['FVG Created Time']).slice(0,16))}${r.broken ? ` · broken ${esc(String(r.broken['FVG Created Time']).slice(11,16))}` : ' · active'}</span></div><div><span class="ce-text">CE ${esc(r['CE Volume Added'] || '—')}</span><span class="pe-text">PE ${esc(r['PE Volume Added'] || '—')}</span><strong class="${diff >= 0 ? 'ce-text' : 'pe-text'}">Difference ${compact(diff)}</strong></div><div><span>Zone ${r.bottom.toFixed(2)} – ${r.top.toFixed(2)}</span><span>${esc(r['Volume Pressure'] || '—')}</span><span>Strongest: ${esc(r['Strongest Side'] || '—')} ${esc(r['Strongest Strike'] || '')}</span></div>`; }));
  $('niftyChartMeta').textContent = `${candles.length} candles · ${fvg.length} FVG zones · latest ${String(candles[candles.length-1]['Candle Time']).slice(0,16)}`;
}

function chartSvg(rows, title) {
  const usable = (rows || []).filter(r => r && (r.Time || r.timestamp)).slice(-48);
  if (!usable.length) return '<div class="empty">No history available.</div>';
  const width = 980, height = 310, pad = { l: 58, r: 22, t: 28, b: 42 }, innerW = width - pad.l - pad.r, innerH = height - pad.t - pad.b;
  const ce = usable.map(r => raw(r['CE Vol'])), pe = usable.map(r => raw(r['PE Vol'])), max = Math.max(1, ...ce, ...pe);
  const x = i => pad.l + (usable.length === 1 ? innerW / 2 : i * innerW / (usable.length - 1)), y = v => pad.t + innerH - (v / max) * innerH;
  const points = values => values.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const labels = usable.map((r, i) => i === 0 || i === usable.length - 1 || i % Math.max(1, Math.floor(usable.length / 5)) === 0 ? `<text x="${x(i)}" y="${height - 14}" class="axis-label" text-anchor="middle">${esc(String(r.Time || '').slice(-5))}</text>` : '').join('');
  const grid = [0, .25, .5, .75, 1].map(p => `<line x1="${pad.l}" x2="${width - pad.r}" y1="${y(max * p)}" y2="${y(max * p)}" class="grid-line"/><text x="${pad.l - 10}" y="${y(max * p) + 4}" class="axis-label" text-anchor="end">${compact(max * p)}</text>`).join('');
  const dots = (values, color) => values.map((v, i) => `<circle cx="${x(i)}" cy="${y(v)}" r="3" fill="${color}" class="chart-dot"><title>${esc(String(usable[i].Time || ''))} · ${compact(v)}</title></circle>`).join('');
  return `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(title)}"><text x="${pad.l}" y="18" class="chart-title">${esc(title)}</text>${grid}<polyline points="${points(ce)}" class="line-ce"/><polyline points="${points(pe)}" class="line-pe"/>${dots(ce, '#2ce18a')}${dots(pe, '#ff5570')}${labels}</svg><div class="chart-legend"><span class="ce-text">● CE volume</span><span class="pe-text">● PE volume</span><span class="chart-note">Showing latest ${usable.length} snapshots</span></div>`;
}
function openStockHistory(stock) {
  if (!sheetData) return;
  selectedStock = stock;
  const rows = (sheetData.stock_history_rows || []).filter(r => String(r.Stock || '') === String(stock) && String(r.Status || '').toUpperCase() !== 'ERROR').sort((a, b) => String(a.Time || '').localeCompare(String(b.Time || '')));
  $('historyTitle').textContent = `${stock} · 5-minute volume history`; $('historyChart').innerHTML = chartSvg(rows, `${stock} CE / PE session volume`); $('historyPanel').classList.remove('hidden'); $('historyPanel').scrollIntoView({ behavior: 'smooth', block: 'start' });
}
function showView(view, shouldScroll = true) {
  const map = view === 'map', nifty = view === 'nifty', analysis = view === 'analysis', chart = view === 'chart';
  $('mapPanel').classList.toggle('hidden', !map); $('niftyPanel').classList.toggle('hidden', !nifty); $('analysisPanel').classList.toggle('hidden', !analysis); $('niftyChartPanel').classList.toggle('hidden', !chart); $('stocksDetails').classList.toggle('hidden', !map);
  $('mapView').classList.toggle('active', map); $('niftyView').classList.toggle('active', nifty); $('topStocks').classList.toggle('active', map); $('topNifty').classList.toggle('active', nifty); $('topChart').classList.toggle('active', chart); $('topAnalysis').classList.toggle('active', analysis);
  if (nifty && sheetData) { const rows = sheetData.aggregate_rows || []; $('niftyChart').innerHTML = chartSvg(rows, 'NIFTY 50 aggregate CE / PE volume'); $('niftyHistoryMeta').textContent = `${rows.length} five-minute snapshots · latest ${sheetData.latest?.Time || '—'}`; }
  if (analysis && sheetData) renderAnalysis(sheetData);
  if (chart && sheetData) renderNiftyStructure(sheetData);
  if (shouldScroll) document.getElementById(map ? 'mapPanel' : nifty ? 'niftyPanel' : analysis ? 'analysisPanel' : 'niftyChartPanel').scrollIntoView({ behavior: 'smooth', block: 'start' });
}
function render(d) { const current = !$('analysisPanel').classList.contains('hidden') ? 'analysis' : !$('niftyChartPanel').classList.contains('hidden') ? 'chart' : !$('niftyPanel').classList.contains('hidden') ? 'nifty' : 'map'; sheetData = d; renderFlow(d); renderTables(d); renderAnalysis(d); $('fetched').textContent = `Fetched ${new Date(d.fetched_at).toLocaleTimeString('en-IN')}`; showView(current, false); if (selectedStock) openStockHistory(selectedStock); }
async function load() { try { const r = await fetch(`/api/sheet?t=${Date.now()}`), d = await r.json(); if (!r.ok || d.error) throw Error(d.error || 'Unable to read Google Sheets'); render(d); countdown = refreshInterval; status('Live · Google Sheets read-only'); } catch (e) { countdown = refreshInterval; status(e.message, false); } }

  $('stockSearch').addEventListener('input', () => sheetData && renderTables(sheetData)); $('refresh').addEventListener('click', load); $('mapView').addEventListener('click', () => showView('map')); $('niftyView').addEventListener('click', () => showView('nifty')); $('topStocks').addEventListener('click', () => showView('map')); $('topNifty').addEventListener('click', () => showView('nifty')); $('topChart').addEventListener('click', () => showView('chart')); $('topAnalysis').addEventListener('click', () => showView('analysis')); document.querySelectorAll('.analysis-index-btn').forEach(button => button.addEventListener('click', () => { analysisIndex = button.dataset.index; document.querySelectorAll('.analysis-index-btn').forEach(b => b.classList.toggle('active', b === button)); if (sheetData) renderAnalysis(sheetData); })); $('toggleFvgDetails').addEventListener('click', () => { fvgDetailsVisible = !fvgDetailsVisible; $('analysisPanel').classList.toggle('show-fvg-details', fvgDetailsVisible); $('toggleFvgDetails').textContent = fvgDetailsVisible ? 'Hide FVG details' : 'Show FVG details'; }); $('niftyCore').addEventListener('click', () => showView('nifty')); $('closeHistory').addEventListener('click', () => $('historyPanel').classList.add('hidden')); $('refreshInterval').addEventListener('change', event => { refreshInterval = Number(event.target.value); countdown = refreshInterval; status(`Live · refresh every ${refreshInterval / 60} min`); }); setInterval(() => { if (--countdown <= 0) load(); }, 1000); load();
