const $ = id => document.getElementById(id);
const raw = value => { const s=String(value||'').replace(/,/g,'').trim(), n=Number(s); return Number.isFinite(n)?n:0; };
const compact = value => { const n=Number(value)||0; if(Math.abs(n)>=1e7)return `${(n/1e7).toFixed(2)}Cr`; if(Math.abs(n)>=1e5)return `${(n/1e5).toFixed(2)}L`; if(Math.abs(n)>=1e3)return `${(n/1e3).toFixed(1)}K`; return Math.round(n).toLocaleString('en-IN'); };
const esc = value => String(value??'').replace(/[&<>'"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[c]));
const sheetDate = value => new Date(String(value||'').trim().replace(' ','T').replace(/T(\d):/,'T0$1:'));
function prepare(data){
  let candles=(data.nifty_chart?.candles||[]).filter(r=>r['Candle Time']&&Number.isFinite(Number(r.Open)));
  const latestDay=String(candles[candles.length-1]?.['Candle Time']||'').slice(0,10); candles=candles.filter(r=>String(r['Candle Time']).startsWith(latestDay));
  const rows=(data.nifty_chart?.fvg_rows||[]).map((r,i)=>({...r,_id:i,created:sheetDate(r['FVG Created Time']),bottom:Number(r['FVG Bottom']),top:Number(r['FVG Top']),tf:String(r.Timeframe||'').toLowerCase(),type:String(r['FVG Type']||'').toUpperCase()})).filter(r=>r.tf&&Number.isFinite(r.bottom)&&Number.isFinite(r.top));
  const bases=new Map(); rows.forEach(r=>{if(!r.type.includes('IFVG'))bases.set(`${r.tf}|${r.created.getHours()}:${String(r.created.getMinutes()).padStart(2,'0')}`,r);});
  rows.forEach(r=>{if(r.type.includes('IFVG')){const m=r.type.match(/CREATED\s*@\s*(\d{1,2}:\d{2})/);const base=m&&bases.get(`${r.tf}|${m[1]}`);if(base)base.broken=r;}});
  return {candles,fvg:[...bases.values()],latestDay};
}
function draw(data){
  const {candles,fvg,latestDay}=prepare(data); if(!candles.length){$('chart').innerHTML='<div class="empty">No candle data.</div>';return;}
  const W=1500,H=980,p={l:70,r:24,t:42,b:62},priceH=650,volH=150,iw=W-p.l-p.r;
  const prices=candles.flatMap(r=>[+r.Low,+r.High]).concat(fvg.flatMap(r=>[r.bottom,r.top]));const lo=Math.min(...prices),hi=Math.max(...prices),pad=(hi-lo)*.05,low=lo-pad,high=hi+pad;
  const x=i=>p.l+(candles.length===1?iw/2:i*iw/(candles.length-1));const y=v=>p.t+(high-v)/(high-low)*priceH;const vmax=Math.max(1,...candles.map(r=>raw(r.Volume)));const vy=v=>p.t+priceH+volH-(v/vmax)*volH;
  const indexAt=t=>{let best=0,dist=Infinity; candles.forEach((r,i)=>{const d=Math.abs(sheetDate(r['Candle Time'])-t);if(d<dist){dist=d;best=i;}});return best;};
  const grid=[0,.25,.5,.75,1].map(q=>`<line class="grid" x1="${p.l}" x2="${W-p.r}" y1="${p.t+priceH*q}" y2="${p.t+priceH*q}"/><text class="axis" x="${p.l-9}" y="${p.t+priceH*q+4}" text-anchor="end">${(high-(high-low)*q).toFixed(0)}</text>`).join('');
  const gaps=fvg.map(r=>{const start=indexAt(r.created), end=r.broken?indexAt(r.broken.created):start, width=Math.max(13,iw/Math.max(candles.length,1)*1.8), x1=Math.max(p.l,x(start)-width/2), color=r.type.includes('BULLISH')?'bull-gap':'bear-gap', label=`${r.tf} ${r.type.includes('BULLISH')?'BULL':'BEAR'} · ${String(r['FVG Created Time']).slice(11,16)}`, meta=esc(JSON.stringify(r)); const original=`<rect class="gap ${color}" data-row='${meta}' x="${x1}" y="${y(r.top)}" width="${width}" height="${Math.max(5,y(r.bottom)-y(r.top))}" rx="4"/><text class="gap-label" x="${x1+3}" y="${Math.max(15,y(r.top)-4)}">${esc(label)}</text>`; const broken=r.broken?`<rect class="gap ifvg-gap" data-row='${meta}' x="${Math.max(p.l,x(end)-width/2)}" y="${y(r.top)}" width="${width}" height="${Math.max(5,y(r.bottom)-y(r.top))}" rx="4"/>`:''; return original+broken;}).join('');
  const cs=candles.map((r,i)=>{const o=+r.Open,c=+r.Close,h=+r.High,l=+r.Low,body=Math.max(2,Math.abs(y(o)-y(c)));return`<line class="wick" x1="${x(i)}" x2="${x(i)}" y1="${y(h)}" y2="${y(l)}"/><rect class="candle" x="${x(i)-4}" y="${Math.min(y(o),y(c))}" width="8" height="${body}" rx="1"><title>${esc(r['Candle Time'])} · O ${o} H ${h} L ${l} C ${c}</title></rect>`;}).join('');
  const vs=candles.map((r,i)=>`<rect class="volume" fill="${+r.Close>=+r.Open?'#2c9f72':'#b1445b'}" x="${x(i)-4}" y="${vy(raw(r.Volume))}" width="8" height="${p.t+priceH+volH-vy(raw(r.Volume))}"/>`).join('');
  const labels=candles.map((r,i)=>i===0||i===candles.length-1||i%Math.max(1,Math.floor(candles.length/8))===0?`<text class="axis" x="${x(i)}" y="${H-20}" text-anchor="middle">${esc(String(r['Candle Time']).slice(11,16))}</text>`:'').join('');
  $('chart').innerHTML=`<svg viewBox="0 0 ${W} ${H}" aria-label="NIFTY FVG gap chart"><text class="title" x="${p.l}" y="20">NIFTY PRICE · FVG GAP TEST</text>${grid}<text class="title" x="${p.l}" y="${p.t+priceH+18}">5-MIN VOLUME</text>${gaps}${cs}${vs}${labels}</svg>`;
  document.querySelectorAll('.gap').forEach(el=>el.addEventListener('click',()=>showPopup(JSON.parse(el.dataset.row))));
  $('chartMeta').textContent=`${candles.length} candles · ${fvg.length} FVGs · session ${latestDay}`;
}
function showPopup(r){const ce=raw(r['CE Volume Added']),pe=raw(r['PE Volume Added']);$('popupBody').innerHTML=`<h2>${esc(r['FVG Type'])}</h2><div class="popup-grid"><div class="metric"><span>CE volume added</span><b class="ce">${esc(r['CE Volume Added']||'—')}</b></div><div class="metric"><span>PE volume added</span><b class="pe">${esc(r['PE Volume Added']||'—')}</b></div><div class="metric"><span>Highest CE strike</span><b class="ce">${esc(r['Highest CE Strike']||'—')} · ${esc(r['Highest CE Volume Added']||'—')}</b></div><div class="metric"><span>Highest PE strike</span><b class="pe">${esc(r['Highest PE Strike']||'—')} · ${esc(r['Highest PE Volume Added']||'—')}</b></div></div><div class="popup-foot">${esc(r.tf)} · ${esc(r['FVG Created Time'])} · Zone ${Number(r.bottom).toFixed(2)} – ${Number(r.top).toFixed(2)}<br>${esc(r['Volume Pressure']||'—')} · Difference CE–PE: <b class="${ce>=pe?'ce':'pe'}">${compact(ce-pe)}</b></div>`;$('popup').classList.remove('hidden');$('shade').classList.remove('hidden');}
function close(){ $('popup').classList.add('hidden');$('shade').classList.add('hidden'); }
$('closePopup').addEventListener('click',close);$('shade').addEventListener('click',close);document.addEventListener('keydown',e=>e.key==='Escape'&&close());
fetch(`/api/sheet?t=${Date.now()}`).then(r=>r.json()).then(draw).catch(e=>{$('chart').innerHTML=`<div class="empty">Unable to load chart: ${esc(e.message)}</div>`;});
