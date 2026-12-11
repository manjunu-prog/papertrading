const $ = (id) => document.getElementById(id);
let payload = { rows: [] };
let countdown = 180;

function compact(value) {
  value = Number(value || 0);
  if (Math.abs(value) >= 1e6) return `${(value / 1e6).toFixed(2)}M`;
  if (Math.abs(value) >= 1e3) return `${(value / 1e3).toFixed(1)}K`;
  return Math.round(value).toLocaleString('en-IN');
}

function setStatus(text, good = true) {
  $('status').textContent = text;
  $('statusDot').className = `dot ${good ? 'good' : 'bad'}`;
}

function render() {
  const query = $('search').value.trim().toUpperCase();
  const rows = payload.rows.filter(row => !query || row.name.includes(query));
  $('ceTotal').textContent = compact(payload.totals?.ce_added);
  $('peTotal').textContent = compact(payload.totals?.pe_added);
  $('netTotal').textContent = compact(payload.totals?.net_added);
  $('available').textContent = `${payload.totals?.available || 0}/${payload.totals?.instruments || 0}`;
  $('updated').textContent = payload.updated_at ? `Updated ${new Date(payload.updated_at).toLocaleTimeString('en-IN')}` : '';
  $('rows').innerHTML = rows.map(row => `<tr class="${row.status !== 'OK' ? 'error-row' : ''}">
    <td class="name">${row.name}</td><td>${row.kind}</td><td class="ce">${compact(row.ce_added)}</td><td class="pe">${compact(row.pe_added)}</td>
    <td class="${row.net_added >= 0 ? 'ce' : 'pe'}">${compact(row.net_added)}</td><td>${compact(row.total_added)}</td>
    <td><span class="badge ${row.flow.toLowerCase().replace(' ', '-')}">${row.flow}</span></td><td>${compact(row.ce_volume)}</td><td>${compact(row.pe_volume)}</td>
  </tr>`).join('') || '<tr><td colspan="9" class="empty">No matching symbols.</td></tr>';
}

async function load() {
  setStatus('Loading JSON snapshot…');
  try {
    const response = await fetch(`/api/flow?strikes=${$('strikes').value}&t=${Date.now()}`);
    const next = await response.json();
    if (!response.ok || next.error) throw new Error(next.error || 'Request failed');
    payload = next; countdown = 180; render();
    const errors = (next.rows || []).filter(row => row.status !== 'OK');
    if (errors.length) {
      const detail = errors[0].error || 'Unknown FYERS error';
      setStatus(`${errors.length}/${next.rows.length} requests failed · ${detail}`, false);
    } else {
      setStatus('Live · JSON snapshot');
    }
  } catch (error) { countdown = 180; setStatus(error.message, false); $('rows').innerHTML = `<tr><td colspan="9" class="empty error-text">${error.message}</td></tr>`; }
}

$('refresh').addEventListener('click', load);
$('strikes').addEventListener('change', load);
$('search').addEventListener('input', render);
setInterval(() => { countdown -= 1; if (countdown <= 0) load(); }, 1000);
load();
