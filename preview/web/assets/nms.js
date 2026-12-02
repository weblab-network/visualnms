'use strict';

const $ = id => document.getElementById(id);
const ns = 'http://www.w3.org/2000/svg';
const svg = (tag, attrs = {}, text) => {
  const e = document.createElementNS(ns, tag);
  for (const [k,v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (text !== undefined) e.textContent = text;
  return e;
};
function element(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}
function icon(symbol, cls = 'icon') {
  const i = svg('svg', {class:cls,'aria-hidden':'true'});
  i.append(svg('use',{href:'#'+symbol}));
  return i;
}
function activate(e, callback) {
  e.addEventListener('click', callback);
  e.addEventListener('keydown', event => {
    if (event.key === ' ' || event.key === 'Enter') { event.preventDefault(); callback(); }
  });
}
const kinds = {router:'Router',switch:'Switch',device:'Device',vrf:'VRF',attachment:'Interface','classic-port':'Inferred port'};
const kind = n => Object.hasOwn(kinds,n.kind) ? n.kind : 'device';
const label = n => n.name || n.ip || n.id;
let snapshot = {phase:'waiting',nodes:[],links:[],warnings:[],interval:2};
let nodes = new Map(), links = new Map(), selectedNode = null, activeGraph = null, hoverLink = null;
const pinnedGraphs = new Map();
let nextGraphTab = 1;
let topologySignature = null, listSignature = null, connected = false, socket, retryDelay = 600, cooldown = 0;
let bounds = {x:0,y:0,w:640,h:420}, zoom = 1, pan = {x:0,y:0};
const edgeElements = new Map();
let mapNodes = new Map(), mapLinks = new Map();

const logicalFlag = $('show-logical'), classicPortsFlag = $('show-classic-ports');
function logicalObjects(showClassic) {
  const extras = new Map(), edges = new Map();
  function add(owner,type,name,description) {
    const id=JSON.stringify([type,owner.id,name]);
    extras.set(id,{id,kind:type,name,description,owner:owner.id});
    return id;
  }
  function join(a,b,classic=false) {
    const id=JSON.stringify(['membership',a,b]);
    edges.set(id,{id,a,b,logical:true,classic});
  }
  for(const n of nodes.values()) {
    const vrfs=new Map();
    for(const v of n.vrfs||[]) {
      const id=add(n,'vrf',v.name,'VRF on '+label(n)+((v.ports||[]).length?' · '+v.ports.join(', '):''));
      vrfs.set(v.name,id);join(n.id,id);
    }
    for(const iface of n.customerInterfaces||[]) {
      const id=add(n,'attachment',iface.port,'Customer-facing interface on '+label(n)+(iface.name?' · '+iface.name:''));
      if(iface.name) extras.get(id).name=iface.name;
      const parents=(iface.vrfs||[]).map(name=>vrfs.get(name)).filter(Boolean);
      for(const parent of parents.length?parents:[n.id]) join(parent,id);
    }
    if (showClassic) {
      for (const iface of n.classicInterfaces || []) {
        const name = iface.name, port = iface.port;
        const detail = 'Classic VisualNMS drew a leaf for this administratively enabled switch port. '
          + 'SNMP reports ' + port + ' on ' + label(n) + '. CDP and LLDP have identified no peer on this port.';
        const id = add(n, 'classic-port', name, detail);
        join(n.id, id, true);
      }
    }
  }
  return {extras,edges};
}
logicalFlag.onchange=()=>{
  if (!logicalFlag.checked) classicPortsFlag.checked=false;
  render();
};
classicPortsFlag.onchange=()=>{
  if (classicPortsFlag.checked) logicalFlag.checked=true;
  render();
};

function view() {
  const w = bounds.w / zoom, h = bounds.h / zoom;
  const x = bounds.x + (bounds.w-w)/2 + pan.x, y = bounds.y + (bounds.h-h)/2 + pan.y;
  $('network-map').setAttribute('viewBox',[x,y,w,h].join(' '));
  $('zoom-value').textContent = Math.round(zoom*100)+'%';
  $('zoom-in').disabled = zoom >= 4;
  $('zoom-out').disabled = zoom <= .35;
}
function zoomBy(factor) {zoom = Math.min(4,Math.max(.35,zoom*factor)); view();}
$('zoom-in').onclick = () => zoomBy(1.25);
$('zoom-out').onclick = () => zoomBy(.8);
$('fit').onclick = () => {zoom=1; pan={x:0,y:0};view();};

const surface = $('network-map');
const interfaceFlag = $('show-interfaces');
const interfaceKey = 'visualnms.map.interfaces.v1';
try {interfaceFlag.checked = localStorage.getItem(interfaceKey) === 'on';} catch {}
surface.classList.toggle('hide-interfaces', !interfaceFlag.checked);
interfaceFlag.onchange = () => {
  surface.classList.toggle('hide-interfaces', !interfaceFlag.checked);
  try {localStorage.setItem(interfaceKey, interfaceFlag.checked ? 'on' : 'off');} catch {}
};

let drag;
surface.addEventListener('pointerdown', e=>{
  if (e.target !== surface || e.button !== 0) return;
  const scale = surface.getScreenCTM()?.a;
  if (!scale) return;
  drag={x:e.clientX, y:e.clientY, pan:{...pan}, scale};
  surface.setPointerCapture(e.pointerId);
});
surface.addEventListener('pointermove',e=>{
  if (!drag) return;
  pan={x:drag.pan.x-(e.clientX-drag.x)/drag.scale,y:drag.pan.y-(e.clientY-drag.y)/drag.scale};view();
});
surface.addEventListener('lostpointercapture',()=>{drag=null;});

const optionsButton=$('map-options');
const optionsPanel=$('map-options-panel');
function fitMapControls(width) {
  const threshold=$('classic-ports-toggle').hidden ? 640 : 775;
  optionsButton.parentElement.classList.toggle('compact-options', width<=threshold);
}
function setOptions(open){optionsButton.setAttribute('aria-expanded',String(open));}
optionsButton.onclick=()=>setOptions(optionsButton.getAttribute('aria-expanded')!=='true');
document.addEventListener('pointerdown',e=>{
  if(!optionsButton.contains(e.target) && !optionsPanel.contains(e.target)) setOptions(false);
});
document.addEventListener('keydown',e=>{
  if(e.key==='Escape' && optionsButton.getAttribute('aria-expanded')==='true'){
    setOptions(false);optionsButton.focus();
  }
});
const arrangeMenu = $('arrange-menu');
const arrangeToggle = $('arrange-toggle');
const arrangeChoices = $('arrange-choices');
document.addEventListener('DOMContentLoaded', () => {
  arrangeMenu.hidden = typeof window.visualnmsArrange !== 'function';
}, {once:true});
function updateArrangeChoices() {
  const hasFloats = !!document.querySelector('.vnms-window:not([hidden]),.nms-quick[data-kept="true"]');
  arrangeChoices.querySelector('[data-nms-arrange=floating]').disabled = !hasFloats;
  arrangeChoices.querySelector('[data-nms-arrange=restore]').disabled = !document.body.dataset.arrangeMode;
}
function showArrangeChoices(open) {
  if (open) updateArrangeChoices();
  arrangeChoices.hidden = !open;
  arrangeToggle.setAttribute('aria-expanded', String(open));
}
arrangeToggle.onclick = () => showArrangeChoices(arrangeChoices.hidden);
arrangeChoices.addEventListener('click', event => {
  const button = event.target.closest('[data-nms-arrange]');
  if (!button || button.disabled) return;
  window.visualnmsArrange(button.dataset.nmsArrange);
  showArrangeChoices(false);
  arrangeToggle.focus({preventScroll:true});
});
arrangeMenu.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !arrangeChoices.hidden) {
    event.preventDefault();
    event.stopPropagation();
    showArrangeChoices(false);
    arrangeToggle.focus();
  }
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    showArrangeChoices(true);
    const buttons = [...arrangeChoices.querySelectorAll('button:enabled')];
    const index = buttons.indexOf(document.activeElement);
    const next = event.key === 'ArrowDown' ? index + 1 : index < 0 ? buttons.length - 1 : index - 1;
    buttons[(next + buttons.length) % buttons.length]?.focus();
  }
});
arrangeMenu.addEventListener('focusout', event => {
  if (!arrangeMenu.contains(event.relatedTarget)) showArrangeChoices(false);
});
document.addEventListener('pointerdown', event => {
  if (!arrangeChoices.hidden && !arrangeMenu.contains(event.target)) showArrangeChoices(false);
});
document.addEventListener('vnms-arrangement', () => {
  if (!arrangeChoices.hidden) updateArrangeChoices();
});
const layoutKey='visualnms.layout.v1';
try {if(localStorage.getItem(layoutKey)==='spring') $('map-layout').value='spring';}catch{}
$('map-layout').onchange=()=>{
  if($('map-layout').value!=='spring'){
    $('map-layout').value='layered';
    logicalFlag.checked=false;
    classicPortsFlag.checked=false;
    $('show-interfaces').checked=false;
    $('show-interfaces').dispatchEvent(new Event('change'));
  }
  try {localStorage.setItem(layoutKey,$('map-layout').value);}catch{}
  zoom=1;pan={x:0,y:0};topologySignature=null;render();
};

const themeKey='weblab.theme.v1';
function theme() {
  let pref = 'dark';
  try {pref=localStorage.getItem(themeKey) || pref;} catch {}
  const light=pref==='light' || (pref==='system' && matchMedia('(prefers-color-scheme:light)').matches);
  document.documentElement.dataset.theme=light?'light':'dark';
  $('theme').querySelector('use').setAttribute('href',light?'#night':'#day');
  $('theme').title=$('theme').ariaLabel=light?'Use dark theme':'Use light theme';
}
$('theme').onclick=()=>{
  const choice=document.documentElement.dataset.theme==='dark'?'light':'dark';
  try {localStorage.setItem(themeKey,choice);} catch {}
  theme();
};
window.addEventListener('storage',theme);
matchMedia('(prefers-color-scheme:light)').addEventListener('change',theme);
theme();

function positionNodes(){
  const portrait=$('map-wrap').clientWidth<550;
  const options={
    seedId:[...nodes.values()].find(n=>n.ip===snapshot.seed||n.id===snapshot.seed)?.id,
    label:id=>label(mapNodes.get(id)),
    nodeWidth:144,nodeHeight:55,portrait
  };
  const layout=$('map-layout').value==='spring' ? window.visualnmsSpringLayout : window.visualnmsLayeredLayout;
  const positions=layout([...mapNodes.keys()], [...mapLinks.values()].map(l=>[l.a,l.b]), options);
  if (positions.size) {
    const ps=[...positions.values()], xs=ps.map(p=>p.x), ys=ps.map(p=>p.y);
    const left=Math.min(...xs)-98, right=Math.max(...xs)+98, upper=Math.min(...ys)-52, lower=Math.max(...ys)+52;
    const w=Math.max(portrait?290:490,right-left), h=Math.max(300,lower-upper);
    bounds={x:(left+right-w)/2,y:(upper+lower-h)/2,w,h};
  }
  return positions;
}

function linkPath(a,b,offset) {
  const dx=b.x-a.x,dy=b.y-a.y,dist=Math.hypot(dx,dy)||1;
  const mid={x:(a.x+b.x)/2-dy*offset/dist,y:(a.y+b.y)/2+dx*offset/dist};
  const trim=p=>{
    const vx=mid.x-p.x,vy=mid.y-p.y;
    const scale=1/Math.max(Math.abs(vx)/70,Math.abs(vy)/25,1);
    return [p.x+vx*scale,p.y+vy*scale];
  };
  return 'M'+trim(a).join(' ')+' Q'+mid.x+' '+mid.y+' '+trim(b).join(' ');
}
function shortInterface(name) {
  return name.replace(/^(TenGigabitEthernet|GigabitEthernet|FastEthernet|Ethernet|Eth|Serial|Port-channel|Loopback)(?=\d)/i,
    prefix => ({tengigabitethernet:'Te',gigabitethernet:'Gi',fastethernet:'Fa',ethernet:'Et',
                eth:'Et',serial:'Se','port-channel':'Po',loopback:'Lo'})[prefix.toLowerCase()]);
}

function placePortLabels(ends, positions) {
  // Short links have fewer available positions. Reserve those labels first.
  const cards = [...positions.values()].map(p=>({x:p.x,y:p.y,w:144,h:55}));
  const occupied = [...cards];
  const cardDistance = (p,x,y)=>Math.hypot(Math.max(0,Math.abs(x-p.x)-70), Math.max(0,Math.abs(y-p.y)-25));
  for (const end of ends.sort((a,b)=>a.length-b.length)) {
    const width=end.text.getComputedTextLength()+5, height=15;
    const node=positions.get(end.text.dataset.node);
    const tip=end.path.getPointAtLength(end.fromStart?0:end.length);
    const d=Math.min(12,end.length*.24);
    const along=end.path.getPointAtLength(end.fromStart?d:end.length-d);
    const dx=along.x-tip.x,dy=along.y-tip.y,len=Math.hypot(dx,dy)||1;
    // Start slightly beside the wire, and search locally for a clear spot near its own card.
    const aimX=along.x+dy/len*9,aimY=along.y-dx/len*9;
    let best,bestCost=Infinity;
    for(let ox=-84;ox<=84;ox+=6) for(let oy=-66;oy<=66;oy+=6) {
      const x=aimX+ox,y=aimY+oy;
      const own=cardDistance(node,x,y);
      let cost=Math.hypot(ox,oy)+own*1.3;
      const peer=positions.get(end.peer);
      cost+=Math.max(0,own-cardDistance(peer,x,y)+1)*1000;
      for(const card of cards) cost+=Math.max(0,own-cardDistance(card,x,y)+1)*25;
      for(const box of occupied) {
        const overlapX=Math.max(0,(width+box.w)/2-Math.abs(x-box.x));
        const overlapY=Math.max(0,(height+box.h)/2-Math.abs(y-box.y));
        cost+=overlapX*overlapY*100;
      }
      if(cost<bestCost){bestCost=cost;best={x,y,w:width,h:height};}
    }
    end.text.setAttribute('x',best.x.toFixed(1));
    end.text.setAttribute('y',best.y.toFixed(1));
    occupied.push(best);
  }
}

function pairName(l) {return [l.a,l.b].map(id=>nodes.has(id)?label(nodes.get(id)):id).join(' ↔ ');}
function inspectNode(id) {
  selectedNode=id;
  updateDevices(); syncSelection();
}
function buildMap() {
  const positions=positionNodes(), groups=new Map(), edgeLayer=document.createDocumentFragment();
  const endpoints=[];
  edgeElements.clear();
  const key=l=>JSON.stringify([l.a,l.b].sort());
  for(const l of mapLinks.values()) {
    const k=key(l);
    if(!groups.has(k)) groups.set(k,[]);
    groups.get(k).push(l.id);
  }
  for(const l of mapLinks.values()) {
    const a=positions.get(l.a), b=positions.get(l.b);
    if(!a||!b||l.a===l.b) continue;
    const peers=groups.get(key(l)).sort(), offset=(peers.indexOf(l.id)-(peers.length-1)/2)*48*(l.a<l.b?1:-1);
    const d=linkPath(a,b,offset);
    if(l.logical){
      const wire=svg('path',{class:l.classic?'logical-edge classic-port':'logical-edge',d});
      wire.append(svg('title',{},l.classic?'Local switch interface · peer unknown':'Logical membership'));edgeLayer.append(wire);continue;
    }
    const name=pairName(l);
    const g=svg('g',{class:'edge',tabindex:0,role:'button','aria-label':name+' link. Pin traffic graph.'});
    g.dataset.id=l.id;
    const description=svg('desc',{},name+' · '+[l.aPort,l.bPort].filter(Boolean).join(' ↔ '));
    const path=(cls)=>svg('path',{class:cls,d,pathLength:100});
    const fwd=path('flow forward'),rev=path('flow reverse');
    const line=path('line');
    g.append(description,line,fwd,rev,path('hit'));
    for(const [nodeId,port] of [[l.a,l.aPort],[l.b,l.bPort]]) {
      if(!port) continue;
      const text=svg('text',{class:'port-label','data-node':nodeId,'aria-hidden':'true'},shortInterface(port));
      text.append(svg('desc',{},label(nodes.get(nodeId))+' · '+port));
      g.append(text);
      endpoints.push({text,path:line,fromStart:nodeId===l.a,peer:nodeId===l.a?l.b:l.a});
    }
    const preview = () => {
      if (hoverLink === l.id) return;
      hoverLink = l.id;
      if (activeGraph === null) updateChart();
    };
    g.addEventListener('pointerenter', preview);
    g.addEventListener('focus', preview);
    activate(g, () => selectPinnedGraph(l.id));
    edgeElements.set(l.id,{g,fwd,rev});
    edgeLayer.append(g);
  }
  const nodeLayer=document.createDocumentFragment();
  for(const n of mapNodes.values()) {
    const p=positions.get(n.id), name=label(n), type=kind(n);
    const classic=type==='classic-port';
    const g=svg('g',{class:'node '+type+(n.owner?' logical':''),tabindex:0,role:'button','aria-label':name+', '+kinds[type]+(classic?'. Inspect interface.':'. Inspect device.'),transform:'translate('+p.x+' '+p.y+')'});
    g.dataset.id=n.id;
    const description=svg(nodes.has(n.id)?'desc':'title',{},name+' · '+(classic?n.description:n.ip||kinds[type]));
    const tile=svg('rect',{class:'tile',x:-70,y:-25,width:140,height:50,rx:8});
    const badge=svg('rect',{class:'icon-bg',x:-60,y:-14,width:29,height:28,rx:6});
    const glyph=svg('svg',{class:'glyph',x:-58,y:-12,width:25,height:24,viewBox:'0 0 40 36'});
    glyph.append(svg('use',{href:'#'+type}));
    const mapName=classic ? name.split(':').map(shortInterface).join(':') : name;
    const short=mapName.length>12?mapName.slice(0,11)+'…':mapName;
    g.append(description,tile,badge,glyph,svg('text',{class:'node-label',x:-23,y:-1},short),svg('text',{class:'node-kind',x:-23,y:13},kinds[type]));
    activate(g,()=>inspectNode(n.id));
    nodeLayer.append(g);
  }
  $('edges').replaceChildren(edgeLayer); $('nodes').replaceChildren(nodeLayer);
  for(const end of endpoints) end.length=end.path.getTotalLength();
  placePortLabels(endpoints,positions);
  view();
}
function rate(v) {
  if (!Number.isFinite(v)||v<0) return '—';
  const units=['bit/s','kbit/s','Mbit/s','Gbit/s','Tbit/s'];let i=0;
  while(v>=1000 && i<units.length-1){v/=1000;i++;}
  return v.toLocaleString(undefined,{maximumFractionDigits:i&&v<100?1:0})+' '+units[i];
}
function newest(l) {return l.samples?.at(-1);}
function renderFlows() {
  const max=Math.max(1,...[...links.values()].flatMap(l=>(l.samples||[]).slice(-8).map(s=>Math.max(s.outBps||0,s.inBps||0))));
  for(const [id,{fwd,rev}] of edgeElements) {
    const s=newest(links.get(id));
    const pct=v=>v>0?Math.max(1.5,Math.min(50,v/max*50)):0;
    const af=pct(s?.outBps),br=pct(s?.inBps);
    fwd.style.display=af?'':'none';rev.style.display=br?'':'none';
    fwd.setAttribute('stroke-dasharray',af+' 100');
    rev.setAttribute('stroke-dasharray',br+' 100');
    rev.setAttribute('stroke-dashoffset',String(br-100));
  }
}
function chartLink() {
  return activeGraph === null ? links.get(hoverLink) || links.values().next().value : links.get(activeGraph);
}
function syncSelection(){
  for(const g of $('nodes').children) g.classList.toggle('selected',g.dataset.id===selectedNode);
  const active=chartLink()?.id;
  for(const [id,{g}] of edgeElements) {
    g.classList.toggle('active',id===active);
    g.setAttribute('aria-pressed',String(pinnedGraphs.has(id)));
  }
}
function drawChart(samples,target=$('chart')){
  const layer=document.createDocumentFragment();
  // Only the traces stretch. Axes and labels use the outer SVG's CSS pixels.
  const traces=svg('svg',{width:'100%',height:'100%',viewBox:'0 0 100 100',preserveAspectRatio:'none',overflow:'visible'});
  const interval=Math.max(1,Number(snapshot.interval)||2),span=interval*59;
  const data=(samples||[]).filter(s=>Number.isFinite(s.t));
  const end=data.at(-1)?.t??0, start=end-span;
  const recent=data.filter(s=>s.t>=start), peak=Math.max(0,...recent.map(s=>Math.max(s.outBps||0,s.inBps||0)));
  const magnitude=10**Math.floor(Math.log10(peak||1));
  const max=Math.max(1,Math.ceil(peak/magnitude)*magnitude);
  for(const [p,y] of [[1,'0%'],[.5,'50%'],[0,'100%']]){
    layer.append(svg('line',{class:'rule',x1:0,x2:'100%',y1:y,y2:y}));
    const n=rate(p*max).replace(/bit\/s/,'').trim();
    layer.append(svg('text',{x:0,y,dx:-6,dy:3,'text-anchor':'end'},n));
  }
  layer.append(traces,svg('text',{x:0,y:'100%',dy:16},'−'+span+'s'),
    svg('text',{x:'100%',y:'100%',dy:16,'text-anchor':'end'},'Latest'));
  let haveRates=false;
  for(const [key,cls] of [['outBps','chart-out'],['inBps','chart-in']]){
    let seg=[],prev=null;
    const flush=()=>{
      if(!seg.length) return;
      const path='M'+seg.map(([x,y])=>x.toFixed(2)+' '+y.toFixed(2)).join(' L');
      if(seg.length===1) layer.append(svg('circle',{cx:seg[0][0]+'%',cy:seg[0][1]+'%',r:2,fill:key==='outBps'?'var(--mint)':'var(--blue)'}));
      else {
        if(key==='outBps') traces.append(svg('path',{class:'fill-out',d:path+' V100 H'+seg[0][0]+' Z'}));
        traces.append(svg('path',{class:cls,d:path}));
      }
      seg=[];
    };
    for(const s of recent){
      if(!Number.isFinite(s[key])||s[key]<0){flush();prev=null;continue;}
      if(prev!==null && s.t-prev>interval*3) flush();
      seg.push([100*(s.t-start)/span,100*(1-s[key]/max)]);
      prev=s.t;haveRates=true;
    }
    flush();
  }
  if(!haveRates) layer.append(svg('text',{x:'50%',y:'50%',dy:4,'text-anchor':'middle'},'Waiting for counter samples'));
  target.replaceChildren(layer);
}
function createLinkTraffic() {
  const body = $('link-traffic-template').content.firstElementChild.cloneNode(true);
  const [outRate, inRate] = body.querySelectorAll('.rate-table strong');
  return {body, name: body.querySelector('.link-name'), protocol: body.querySelector('.subtle'),
          chart: body.querySelector('.traffic-chart'), outRate, inRate};
}

function renderLinkTraffic(link, parts) {
  parts.name.textContent = pairName(link);
  function endpoint(node, port, side) {
    const circuits = nodes.get(node)?.frameRelay?.pvcs || {};
    const match = Object.entries(circuits).find(([, pvc]) => pvc.interface === port);
    return side + ' ' + (port || '—') + (match ? ' (DLCI ' + match[0] + ')' : '');
  }
  parts.protocol.textContent = [(link.protocols || []).join(' + ') || link.protocol,
    endpoint(link.a, link.aPort, 'A'), endpoint(link.b, link.bPort, 'B')].filter(Boolean).join(' · ');
  const sample = newest(link);
  parts.outRate.textContent = rate(sample?.outBps);
  parts.inRate.textContent = rate(sample?.inBps);
  drawChart(link.samples, parts.chart);
}

const sidebarChart = createLinkTraffic();
const chartIds = {body:'chart-body', name:'link-name', protocol:'link-protocol', chart:'chart',
                  outRate:'rate-out', inRate:'rate-in'};
for (const [part, id] of Object.entries(chartIds)) sidebarChart[part].id = id;
sidebarChart.body.hidden = true;
$('graph-view').append(sidebarChart.body);

function showGraph(id, focusTab = false) {
  activeGraph = id;
  updateChart();
  const tab = pinnedGraphs.get(id)?.tab || $('graph-tab-live');
  if (focusTab && !$('graph-tabs').hidden) tab.focus({preventScroll: true});
  // Only scroll the tab strip. Switching a link on the map must leave the canvas in view.
  const strip = $('graph-tabs');
  const bounds = tab.getBoundingClientRect();
  const rail = strip.getBoundingClientRect();
  if (bounds.right > rail.right) strip.scrollLeft += bounds.right - rail.right;
  if (bounds.left < rail.left) strip.scrollLeft -= rail.left - bounds.left;
}

function selectPinnedGraph(id) {
  if (!pinnedGraphs.has(id)) {
    const link = links.get(id);
    if (!link) return;
    const tab = element('button');
    tab.type = 'button';
    tab.id = 'graph-tab-' + nextGraphTab++;
    tab.dataset.linkId = id;
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-controls', 'graph-view');
    tab.onclick = () => showGraph(id);
    pinnedGraphs.set(id, {tab, name:pairName(link), ports:''});
    $('graph-tabs').append(tab);
  }
  showGraph(id);
}

function unpinGraph(id, focusTab = false) {
  const entry = pinnedGraphs.get(id);
  if (!entry) return;
  const ids = [...pinnedGraphs.keys()];
  const index = ids.indexOf(id);
  entry.tab.remove();
  pinnedGraphs.delete(id);
  showGraph(ids[index + 1] ?? ids[index - 1] ?? null, focusTab);
  if (focusTab && !pinnedGraphs.size) $('pin').focus();
}

$('graph-tab-live').onclick = () => showGraph(null);
$('graph-tabs').addEventListener('keydown', event => {
  const tab = event.target.closest('[role="tab"]');
  if (!tab) return;
  const ids = [null, ...pinnedGraphs.keys()];
  const id = tab.dataset.linkId ?? null;
  const index = ids.indexOf(id);
  switch (event.key) {
    case 'ArrowRight': showGraph(ids[(index + 1) % ids.length], true); break;
    case 'ArrowLeft': showGraph(ids[(index + ids.length - 1) % ids.length], true); break;
    case 'Home': showGraph(null, true); break;
    case 'End': showGraph(ids.at(-1), true); break;
    case 'Delete': if (id !== null) unpinGraph(id, true); break;
    default: return;
  }
  event.preventDefault();
});

function updateGraphTabs() {
  const strip = $('graph-tabs'), panel = $('graph-view');
  strip.hidden = pinnedGraphs.size === 0;
  const live = $('graph-tab-live');
  live.setAttribute('aria-selected', String(activeGraph === null));
  live.tabIndex = activeGraph === null ? 0 : -1;
  if (strip.hidden) {
    panel.removeAttribute('role');
    panel.removeAttribute('aria-labelledby');
    panel.removeAttribute('tabindex');
    return;
  }
  panel.setAttribute('role', 'tabpanel');
  panel.setAttribute('aria-labelledby', pinnedGraphs.get(activeGraph)?.tab.id || live.id);
  panel.tabIndex = 0;
  const nameCounts = new Map();
  for (const [id, entry] of pinnedGraphs) {
    const link = links.get(id);
    if (link) {
      entry.name = pairName(link);
      entry.ports = [link.aPort, link.bPort].map(port => port ? shortInterface(port) : '—').join(' ↔ ');
    }
    nameCounts.set(entry.name, (nameCounts.get(entry.name) || 0) + 1);
  }
  for (const [id, {tab, name, ports}] of pinnedGraphs) {
    const title = name + ' · ' + ports;
    const text = nameCounts.get(name) > 1 ? title : name;
    if (tab.textContent !== text) tab.textContent = text;
    tab.title = title;
    tab.setAttribute('aria-selected', String(id === activeGraph));
    tab.tabIndex = id === activeGraph ? 0 : -1;
  }
}

function updateChart() {
  const link = chartLink(), entry = pinnedGraphs.get(activeGraph);
  updateGraphTabs();
  const pin = $('pin');
  pin.disabled = !entry && !link;
  const alreadyPinned = !!link && pinnedGraphs.has(link.id);
  pin.querySelector('span').textContent = entry ? 'Unpin' : alreadyPinned ? 'Show pin' : 'Pin';
  pin.title = entry ? 'Remove this graph tab' : alreadyPinned ? 'Select this pinned graph' : 'Pin this graph in a tab';
  pin.classList.toggle('is-pinned', !!entry);
  $('float-graph').disabled = !link;
  sidebarChart.body.hidden = !link;
  $('chart-empty').hidden = !!link;
  if (link) renderLinkTraffic(link, sidebarChart);
  else $('chart-empty').textContent = entry ? entry.name + ' · Waiting for link' : 'Discovered links will appear here.';
  syncSelection();
}

$('pin').onclick = () => {
  if (activeGraph !== null) unpinGraph(activeGraph);
  else if (chartLink()) selectPinnedGraph(chartLink().id);
};
$('float-graph').onclick = () => { if (chartLink()) openGraphWindow(chartLink().id); };
const accessNames = {console:'console', ssh:'SSH', telnet:'Telnet'};
const accessPreferenceKey = 'visualnms.deviceAccess.v1';
let preferredAccess;
try { preferredAccess = localStorage.getItem(accessPreferenceKey); } catch {}

function accessDefault() {
  if (snapshot.access?.mode === 'production') return 'inband';
  if (preferredAccess === 'console' || preferredAccess === 'inband') return preferredAccess;
  return snapshot.access?.default === 'inband' ? 'inband' : 'console';
}

function deviceMethods(node) {
  const protocols = ['ssh', 'telnet'].filter(p => node.accessProtocols?.includes(p));
  if (snapshot.access?.mode !== 'production' && node.consoleId) {
    if (accessDefault() === 'console') protocols.unshift('console');
    else protocols.push('console');
  }
  return protocols;
}

function openDeviceSession(node, method) {
  if (!deviceMethods(node).includes(method)) return;
  if (method === 'console') window.visualnmsOpenConsole(node.consoleId, label(node));
  else window.visualnmsOpenTerminal(node, method);
}

function deviceButton(n, method, compact = false, beforeOpen) {
  const button = element('button', compact ? 'row-console' : 'small-btn console-link');
  button.type = 'button';
  const name = accessNames[method];
  button.title = method === 'console' ? 'Open ' + label(n) + ' console' : 'Open ' + name + ' to ' + label(n);
  if (compact) {
    button.setAttribute('aria-label', button.title);
    button.append(icon('terminal'));
  } else {
    button.textContent = method === 'console' ? 'Open console' : name;
  }
  button.onclick = () => {
    const current = nodes.get(n.id);
    if (!current || !deviceMethods(current).includes(method)) return;
    beforeOpen?.();
    openDeviceSession(current, method);
  };
  return button;
}

function updateAccessControls() {
  const emulated = snapshot.type === 'snapshot' && snapshot.access?.mode !== 'production';
  $('weblab-workspace').hidden = $('classic-demo').hidden = !emulated;
  $('access-preference').hidden = !emulated || ![...nodes.values()].some(n => n.accessProtocols?.length)
    || ![...nodes.values()].some(n => n.consoleId);
  $('access-default').value = accessDefault();
}
$('access-default').onchange = event => {
  preferredAccess = event.target.value;
  try { localStorage.setItem(accessPreferenceKey, preferredAccess); } catch {}
  updateDevices();
  surface.dispatchEvent(new Event('nms-snapshot'));
};
function filterDeviceList() {
  const query = $('device-search').value.trim().toLowerCase();
  let matches = 0;
  for (const item of $('device-list').children) {
    const node = nodes.get(item.dataset.id);
    const visible = !query || [node.name, node.ip].some(value => value?.toLowerCase().includes(query));
    item.hidden = !visible;
    if (visible) matches++;
  }
  const counter = $('device-count');
  const count = query ? matches + ' / ' + nodes.size : String(nodes.size);
  if (counter.textContent !== count) counter.textContent = count;
  counter.title = query ? matches + ' of ' + nodes.size + ' devices' : nodes.size + ' devices';
  $('device-list').hidden = matches === 0;
  const empty = $('device-list-empty');
  empty.hidden = matches > 0;
  empty.textContent = nodes.size ? 'No matching devices.' : 'Waiting for the first device.';
}
const deviceSearch = $('device-search');
deviceSearch.addEventListener('input', filterDeviceList);
deviceSearch.addEventListener('keydown', event => {
  if (event.key === 'Escape' && deviceSearch.value && !event.isComposing) {
    event.preventDefault();
    event.stopPropagation();
    deviceSearch.value = '';
    filterDeviceList();
  }
});

function updateFrameRelay(details, node) {
  if (!node || !Object.hasOwn(node, 'frameRelay')) return;
  let section = details.querySelector('.wan-circuits');
  if (!section) {
    section = element('section', 'wan-circuits');
    details.append(section);
  }
  const state = node.frameRelay;
  const signature = JSON.stringify(state);
  if (section.dataset.signature === signature) return;
  section.dataset.signature = signature;
  section.replaceChildren(element('h3', '', 'Frame Relay'));
  if (!state) {
    section.append(element('p', '', 'Waiting for current LMI and PVC readings.'));
    return;
  }
  const lmi = state.lmi;
  const line = lmi.interface ? lmi.interface + ' · ' : '';
  section.append(element('p', '', line + lmi.type + ' LMI · ' + lmi.state + ' · ' +
    lmi.sent + ' enquiries sent · ' + lmi.received + ' replies'));
  const table = element('table');
  const header = table.createTHead().insertRow();
  for (const name of ['Local DLCI', 'Interface', 'State', 'Tx frames', 'Rx frames']) {
    const th = element('th', '', name);
    th.scope = 'col';
    header.append(th);
  }
  const rows = table.createTBody();
  for (const [number, pvc] of Object.entries(state.pvcs)) {
    const row = rows.insertRow();
    for (const value of [number, pvc.interface, pvc.state, pvc.tx_frames, pvc.rx_frames]) {
      row.insertCell().textContent = value;
    }
  }
  section.append(table);
}

function updateDevices() {
  const signature=JSON.stringify([...nodes.values()].map(n=>[n.id,n.name,n.ip,n.kind,n.consoleId,deviceMethods(n)]));
  if(listSignature!==signature){
    listSignature=signature;
    const list=document.createDocumentFragment();
    for(const n of [...nodes.values()].sort((a,b)=>label(a).localeCompare(label(b),undefined,{numeric:true}))){
      const row=element('button','device-row');row.dataset.id=n.id;
      const text=element('span');text.append(element('span','device-title',label(n)),element('span','device-sub',n.ip||kinds[kind(n)]));
      row.append(icon(kind(n),'mini-icon '+kind(n)),text);
      row.onclick=()=>inspectNode(n.id);
      const item=element('div','device-item');item.dataset.id=n.id;item.append(row);
      const [primary] = deviceMethods(n);
      if (primary) item.append(deviceButton(n, primary, true));
      list.append(item);
    }
    $('device-list').replaceChildren(list);
    filterDeviceList();
  }
  for(const row of $('device-list').querySelectorAll('.device-row'))row.classList.toggle('selected',row.dataset.id===selectedNode);
  const n=mapNodes.get(selectedNode),d=$('device-details');
  const detailSignature=n?JSON.stringify([n.id,label(n),n.kind,n.ip,n.description,n.consoleId,deviceMethods(n),n.vrfs,n.customerInterfaces,n.serviceSource]):'';
  if(d.dataset.signature===detailSignature){updateFrameRelay(d,n);return;}
  d.dataset.signature=detailSignature;d.hidden=!n;d.replaceChildren();
  if(!n)return;
  const heading=element('div','detail-heading');
  const close=element('button','icon-button','×');close.ariaLabel='Close device details';close.onclick=()=>inspectNode(null);
  heading.append(icon(kind(n),'mini-icon '+kind(n)),element('span','',label(n)),close);
  d.append(heading,element('div','device-sub',[kinds[kind(n)],n.ip].filter(Boolean).join(' · ')));
  if(n.description)d.append(element('p','detail-description',n.description));
  const dl=element('dl','detail-metadata');
  for(const v of n.vrfs||[]) dl.append(element('dt','','VRF'),element('dd','',[v.name,...(v.ports||[])].join(' · ')));
  for(const iface of n.customerInterfaces||[]) dl.append(element('dt','','Attachment'),element('dd','',[iface.port,iface.name].filter(Boolean).join(' · ')));
  if(dl.children.length) d.append(dl);
  if(dl.children.length && n.serviceSource) d.append(element('p','device-sub',n.serviceSource));
  updateFrameRelay(d,n);
  for (const method of deviceMethods(n)) d.append(deviceButton(n, method));
}
function status(){
  const state=connected?snapshot.phase:'offline';
  const name=connected?({monitoring:'Monitoring',discovering:'Discovering',waiting:'Waiting for SNMP'}[state]||'Connected'):(socket?.readyState===WebSocket.CONNECTING?'Connecting':'Reconnecting');
  const s=$('connection');s.dataset.state=state;s.title=name;
  if(s.lastElementChild.textContent!==name)s.lastElementChild.textContent=name;
  $('rescan').disabled=!connected||snapshot.phase==='discovering'||Date.now()<cooldown;
}
function render(){
  nodes=new Map(snapshot.nodes.map(n=>[n.id,n]));links=new Map(snapshot.links.map(l=>[l.id,l]));
  updateAccessControls();
  const hideClassic=![...nodes.values()].some(n=>n.classicInterfaces?.length);
  const toggle=$('classic-ports-toggle');
  if (toggle.hidden!==hideClassic) {
    toggle.hidden=hideClassic;
    fitMapControls($('map-wrap').clientWidth);
  }
  const showClassic=!hideClassic && classicPortsFlag.checked, show=logicalFlag.checked;
  const logical=logicalObjects(showClassic);
  logicalFlag.disabled=!logical.extras.size;
  mapNodes=new Map(nodes);mapLinks=new Map(links);
  if(show) {
    for(const [key,val] of logical.extras) mapNodes.set(key,val);
    for(const [key,val] of logical.edges) mapLinks.set(key,val);
  }
  if(!mapNodes.has(selectedNode)) selectedNode=null;
  if(!links.has(hoverLink)) hoverLink=null;
  const sig=JSON.stringify([[...mapNodes.values()].map(n=>[n.id,n.name,n.ip,n.kind]),[...mapLinks.values()].map(l=>[l.id,l.a,l.b,l.aPort,l.bPort])]);
  if(sig!==topologySignature){topologySignature=sig;buildMap();}
  renderFlows();updateDevices();updateChart();status();
  window.refreshGraphWindows?.();
  $('empty-map').hidden=nodes.size>0;
  const count=$('inventory-count');
  const physical=nodes.size+' '+(nodes.size===1?'device':'devices')+' · '+links.size+' '+(links.size===1?'link':'links');
  count.textContent=showClassic && show ? mapNodes.size+' map objects · '+mapLinks.size+' connections'
    : physical+(show&&logical.extras.size?' · '+logical.extras.size+' logical':'');
  count.title=showClassic && show ? physical+' discovered. Other map objects are interfaces and VRFs.' : '';
  $('seed').textContent=snapshot.seed?'SNMP seed '+snapshot.seed:'';
  const updated=new Date(snapshot.updatedAt);
  $('updated').textContent=Number.isFinite(updated.getTime())?'Updated '+updated.toLocaleTimeString():'';
  $('warning').hidden=!snapshot.warnings?.length;
  $('warning').textContent=(snapshot.warnings||[]).join(' · ');
  surface.dispatchEvent(new Event('nms-snapshot'));
}
function connect(){
  const url=new URL('/ws',location.href);url.protocol=location.protocol==='https:'?'wss:':'ws:';
  socket=new WebSocket(url);status();
  socket.onopen=()=>{connected=true;retryDelay=600;status();};
  socket.onmessage=event=>{
    let data;try{data=JSON.parse(event.data);}catch{return;}
    if(data.type==='snapshot' && Array.isArray(data.nodes) && Array.isArray(data.links)){snapshot=data;render();}
  };
  socket.onclose=()=>{
    connected=false;
    status();
    window.refreshGraphWindows?.();
    setTimeout(connect,retryDelay);
    retryDelay=Math.min(retryDelay*2,10000);
  };
}
$('rescan').onclick=()=>{
  if(socket?.readyState!==WebSocket.OPEN||$('rescan').disabled)return;
  socket.send(JSON.stringify({type:'rediscover'}));cooldown=Date.now()+15000;status();setTimeout(status,15100);
};
connect();

let wasNarrow=$('map-wrap').clientWidth<550;
new ResizeObserver(entries=>{
  const width=entries[0].contentRect.width;
  fitMapControls(width);
  const narrow=width<550;
  if(narrow!==wasNarrow){wasNarrow=narrow;topologySignature=null;render();}
}).observe($('map-wrap'));
