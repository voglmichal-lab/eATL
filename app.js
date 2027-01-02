
(async function(){
'use strict';

/* ---------- constants ---------- */
const ROLE={admin:'Správce',crew:'Posádka',mech:'Mechanik',camo:'CAMO',cabin:'Palubní průvodčí',safety:'Safety manažer',ops:'OPS'};
const CFG_DEFAULT={opName:'',aoc:'',bases:['LKPR'],ftlBy:'fl3xx',ftlRules:'EASA',omRef:'',reportMin:60,reportMinAway:null,postMin:30,splitDuty:false,pageFmt:'seq',crsQuick:['Daily check','Weekly check','50 FH','100 FH','Phase inspection','Výměna kola','Výměna brzd'],
  ofpRules:[{k:'to_flaps',type:'',def:'15',max:''},{k:'vfto',type:'',def:'160',max:''},{k:'vfs',type:'',def:'160',max:''}]};
// OFP fields the operator can pre-fill or limit
const OFP_FIELDS=[['to_w','TO weight',1],['to_dist','TO dist',1],['to_pwr','Power',0],['to_flaps','Flaps (vzlet)',0],['v1','V1',1],['vr','VR',1],['v2','V2',1],['vfto','VFTO',1],['emr_vref','EMR VREF',1],['emr_vapp','EMR VAPP',1],['ld_w','LD weight',1],['ld_dist','LD dist',1],['vref','VREF',1],['vapp','VAPP',1],['vfs','VFS',1],['magrad','MA grad',0],['ld167','LD × 1,67',1]];
const OFP_FL=Object.fromEntries(OFP_FIELDS.map(f=>[f[0],f]));
const PAGE_FMT={seq:'Jako na papíře – předčíslí letadla + pořadové číslo (např. 400216)',date:'Registrace + datum (např. WND-261106, druhá stránka dne WND-261106-2)'};
const FTL_BY={internal:'eATL – výpočet z letů v ATL',fl3xx:'eATL z letů v ATL + export časů pro Fl3xx (napojení se připravuje)',none:'Nepočítat'};
const FTL_RULES={EASA:'EASA ORO.FTL / CS FTL.1',SUBQ:'EU-OPS Subpart Q (air taxi, národní pravidla)',FAA135:'FAA Part 135 Subpart F',FAA117:'FAA Part 117',CUSTOM:'Vlastní – dle provozní příručky'};
const KIND={CAT:'Obchodní (CAT)',FERRY:'Přelet',TRN:'Výcvik',TECH:'Technický let',NCO:'Neobchodní'};
const MELDAYS={A:null,B:3,C:10,D:120};
const DAILY={PRE:'Předletová prohlídka',DAILY:'Denní prohlídka',POST:'Poletová prohlídka'};
// ground inspection by maintenance before / after a flight (same record type, own kind – it is not the crew's pre-flight inspection)
const SVC_KIND={SVC_PRE:'Prohlídka před letem',SVC_POST:'Prohlídka po letu'};
const DLAB=k=>DAILY[k]||SVC_KIND[k]||k;
const PER_PAGE=5;
// named taxi routes offered by the taxi keypad (Můj účet / Správa → Taxi trasy). One list for the whole company:
// a route belongs to one airport (TAXI DEP by the departure, TAXI ARR by the landing airport) or to every airport ('').
// Blue and orange line are there from the start; they can be taken off like any other.
const RT_DEF=[['BLUE','L'],['ORANGE','L']];
const rtDefaults=()=>Object.fromEntries(RT_DEF.map(([n,f])=>['*|'+n,{id:'*|'+n,apt:'',name:n,form:f,on:true,who:null,def:true}]));
const rtNm=x=>String(x||'').toUpperCase().replace(/[^A-Z0-9]/g,'').slice(0,16);
const rtApt=x=>{const a=String(x||'').trim().toUpperCase();return /^[A-Z]{4}$/.test(a)?a:''};
const rtTok=r=>r.form==='L'?r.name+' LINE':'ROUTE '+r.name;

/* ---------- one window per device ---------- */
// Two windows of the app on one device would each keep their own list of unsent records and overwrite each other's.
// The first window holds a lock; a second one says so instead of starting (a reload may need a moment to free it).
if(navigator.locks&&navigator.locks.request){
  const tryLock=()=>new Promise(res=>{try{navigator.locks.request('etl-app',{ifAvailable:true},lock=>{res(!!lock);return lock?new Promise(()=>{}):undefined}).catch(()=>res(true))}catch(e){res(true)}});
  let got=await tryLock();for(let i=0;i<12&&!got;i++){await new Promise(r=>setTimeout(r,150));got=await tryLock()}
  if(!got){document.getElementById('app').innerHTML='<div class="wrap"><div class="center"><div class="empty"><h2>eTechLog je už otevřený v jiném okně</h2><p>Na jednom zařízení může běžet jen jednou, jinak by se mohly ztratit neodeslané záznamy. Zavřete druhé okno nebo záložku.</p><button class="btn primary" id="relock">Zkusit znovu</button></div></div></div>';
    document.getElementById('relock').addEventListener('click',()=>location.reload());return}
}

/* ---------- storage (per device) ---------- */
/* local store: IndexedDB (survives far better than localStorage on iPad), held in memory for synchronous reads */
// A write that fails (storage full, private mode) must be seen: the pill and a warning line say so (storeFail).
const idbOpen=(name,make)=>new Promise((res,rej)=>{const r=indexedDB.open(name,1);r.onupgradeneeded=()=>make(r.result);r.onsuccess=()=>res(r.result);r.onerror=()=>rej(r.error);r.onblocked=()=>rej(new Error('blocked'))});
function storeFail(e){const m=String(e&&(e.name||e.message)||e||'chyba úložiště');if(KV.fail)return;KV.fail=m;setTimeout(()=>{try{softRender()}catch(x){}},0)}
const KV={data:{},db:null,fail:null,
  async init(){
    try{
      this.db=await new Promise((res,rej)=>{const r=indexedDB.open('etechlog',1);r.onupgradeneeded=()=>r.result.createObjectStore('kv');r.onsuccess=()=>res(r.result);r.onerror=()=>rej(r.error)});
      this.data=await new Promise((res,rej)=>{const out={};const c=this.db.transaction('kv').objectStore('kv').openCursor();c.onsuccess=()=>{const cur=c.result;if(cur){out[cur.key]=cur.value;cur.continue()}else res(out)};c.onerror=()=>rej(c.error)});
    }catch(e){this.db=null;try{for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k.startsWith('etl.'))this.data[k]=JSON.parse(localStorage.getItem(k))}}catch(x){}}
    try{if(navigator.storage&&navigator.storage.persist)navigator.storage.persist()}catch(e){}
  },
  put(k,v){this.data[k]=v;
    if(this.db){try{const t=this.db.transaction('kv','readwrite');t.objectStore('kv').put(v,k);t.onabort=()=>storeFail(t.error);return}catch(e){storeFail(e)}}
    try{localStorage.setItem(k,JSON.stringify(v))}catch(e){storeFail(e)}}
};
// Events live one per row in their own database: a new record costs one small write, however long the log is.
// (Until 0.6 the whole log was one value, rewritten on every change – slower with every flight.)
const EVS={db:null,
  async init(){try{this.db=await idbOpen('etechlog-ev',d=>d.createObjectStore('ev',{keyPath:'id'}))}catch(e){this.db=null}},
  tx(){try{return this.db.transaction('ev','readwrite',{durability:'strict'})}catch(e){return this.db.transaction('ev','readwrite')}},
  all(){return new Promise((res,rej)=>{const r=this.db.transaction('ev').objectStore('ev').getAll();r.onsuccess=()=>{const o={};for(const e of r.result)o[e.id]=e;res(o)};r.onerror=()=>rej(r.error)})},
  put(list){if(!list.length)return Promise.resolve();return new Promise(res=>{try{const t=this.tx(),st=t.objectStore('ev');for(const e of list)st.put(e);t.oncomplete=()=>res(true);t.onabort=()=>{storeFail(t.error);res(false)}}catch(e){storeFail(e);res(false)}})},
  clear(){return new Promise(res=>{try{const t=this.tx();t.objectStore('ev').clear();t.oncomplete=()=>res();t.onabort=()=>res()}catch(e){res()}})}
};
await KV.init();await EVS.init();
const store={get(k,d){return k in KV.data?KV.data[k]:d},set(k,v){KV.put(k,v)}};

/* ---------- helpers ---------- */
const $=s=>document.querySelector(s);
const esc=s=>String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const pad=n=>String(n).padStart(2,'0');
const v=id=>{const el=document.getElementById(id);return el?String(el.value||'').trim():''};
const chk=id=>{const el=document.getElementById(id);return !!(el&&el.checked)};
function rid(p){let r='';try{r=crypto.randomUUID().replace(/-/g,'')}catch(e){r=Math.random().toString(36).slice(2)+Math.random().toString(36).slice(2)} return p+'-'+Date.now().toString(36)+'-'+r.slice(0,8)}
function hm(min){if(min==null||isNaN(min))return '–';const neg=min<0;min=Math.abs(Math.round(min));const h=Math.floor(min/60);return (neg?'-':'')+h.toLocaleString('cs-CZ').replace(/\s/g,' ')+':'+pad(min%60)}
function parseHM(s){const m=String(s||'').trim().match(/^(\d{1,2})[:.,h ]?(\d{2})$/);if(!m)return null;const h=+m[1],mi=+m[2];if(h>23||mi>59)return null;return h*60+mi}
function normHM(s){const t=parseHM(s);return t==null?s:pad(Math.floor(t/60))+':'+pad(t%60)}
function parseDur(s){const m=String(s||'').replace(/[\s ]/g,'').match(/^(\d+):(\d{2})$/);if(!m||+m[2]>59)return null;return (+m[1])*60+(+m[2])}
function dur(a,b){const x=parseHM(a),y=parseHM(b);if(x==null||y==null)return null;return (y-x+1440)%1440}
function todayISO(){return new Date().toISOString().slice(0,10)}
function fmtDate(iso){if(!iso)return '–';const [y,m,d]=iso.split('-');return d+'/'+m+'/'+y}
function parseDate(s){const m=String(s||'').trim().match(/^(\d{1,2})[\/.](\d{1,2})[\/.](\d{4})$/);if(!m)return null;const d=+m[1],mo=+m[2],y=+m[3];const dt=new Date(Date.UTC(y,mo-1,d));if(dt.getUTCMonth()!==mo-1||dt.getUTCDate()!==d)return null;return y+'-'+pad(mo)+'-'+pad(d)}
function addDays(iso,n){const d=new Date(iso+'T00:00:00Z');d.setUTCDate(d.getUTCDate()+n);return d.toISOString().slice(0,10)}
function daysBetween(a,b){return Math.round((new Date(b+'T00:00:00Z')-new Date(a+'T00:00:00Z'))/864e5)}
function fmtTs(iso){if(!iso)return '–';const d=new Date(iso);return pad(d.getUTCDate())+'/'+pad(d.getUTCMonth()+1)+'/'+d.getUTCFullYear()+' '+pad(d.getUTCHours())+':'+pad(d.getUTCMinutes())+'Z'}
function fmtClock(ms){const d=new Date(ms);return pad(d.getHours())+':'+pad(d.getMinutes())}
async function sha(s){if(crypto&&crypto.subtle){const b=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s));return [...new Uint8Array(b)].map(x=>x.toString(16).padStart(2,'0')).join('')} let h=2166136261;for(const c of s){h^=c.charCodeAt(0);h=Math.imul(h,16777619)}return 'fnv'+(h>>>0).toString(16)}
function legBy(l){return l.signed||l.opened||{}}
function legAt(l){return legBy(l).at||''}
const dash=x=>x?esc(x):'–';
function legDepIso(l){return l.date+'T'+(parseHM(l.out)!=null?normHM(l.out):'00:00')+':00.000Z'}
function legArrIso(l){const o=parseHM(l.out),i=parseHM(l.in);const d=(o!=null&&i!=null&&i<o)?addDays(l.date,1):l.date;return d+'T'+(i!=null?normHM(l.in):'23:59')+':00.000Z'}
function nowHM(){const d=new Date();return pad(d.getUTCHours())+':'+pad(d.getUTCMinutes())}
const DAYS=['Neděle','Pondělí','Úterý','Středa','Čtvrtek','Pátek','Sobota'];
function has(u,r){return !!(u&&Array.isArray(u.roles)&&u.roles.includes(r))}
function withTimeout(p,ms){return Promise.race([p,new Promise((_,rej)=>setTimeout(()=>rej({code:'timeout'}),ms))])}

/* ---------- state ---------- */
let EV={};                              // all known events (local replica)
let OUT=store.get('etl.out',[]);        // event ids waiting to be sent
// 'etl.ev' in the small store now holds only the unsent events (and whatever 0.6 or a test helper put there): it is
// merged into the event store at start. Going back to 0.6 therefore loses nothing that was sent – 0.6 finds no cursor
// and downloads the log again; the unsent events are in 'etl.ev' where it expects them.
const CURK=EVS.db?'etl.cur2':'etl.cursor';
if(EVS.db){
  try{EV=await EVS.all()}catch(e){storeFail(e)}
  const old=store.get('etl.ev',null),add=[];
  if(old&&typeof old==='object')for(const id in old){const e=old[id];if(e&&e.id&&e.type&&!EV[e.id]){EV[e.id]=e;add.push(e)}}
  let moved=true;if(add.length)moved=await EVS.put(add);
  if(moved){const c1=store.get('etl.cursor',null),c2=store.get('etl.cur2',null);
    if(c1){store.set('etl.cur2',!c2||c1>c2?c1:c2);store.set('etl.cursor',null)}
    if(old&&Object.keys(old).some(id=>!OUT.includes(id)))store.set('etl.ev',Object.fromEntries(OUT.filter(id=>EV[id]).map(id=>[id,EV[id]])))}
}else EV=store.get('etl.ev',{});
let NEWEV=[],ORD=null,outSig=OUT.join();   // events not yet written; all events in order (kept while new ones only append)
const evCmp=(a,b)=>a.at<b.at?-1:a.at>b.at?1:(a.dev&&a.dev===b.dev?(a.seq||0)-(b.seq||0):0)||((a.n||0)-(b.n||0))||(a.id<b.id?-1:a.id>b.id?1:0);
function addEv(ev){EV[ev.id]=ev;NEWEV.push(ev);if(ORD){if(!ORD.length||evCmp(ORD[ORD.length-1],ev)<0)ORD.push(ev);else ORD=null}}
let DEV=store.get('etl.dev',null); if(!DEV){DEV='dev-'+rid('x').slice(-8);store.set('etl.dev',DEV)}
let SEQ=store.get('etl.seq',0);
let SESSION=store.get('etl.session',null);
let SIMOFF=store.get('etl.simoff',false);
const UI={acId:store.get('etl.ac',null),tab:'log',page:null,defFilter:'active',loginUser:null,auditAll:false};
const OFFREQ=['./','index.html','app.css','fonts.css','app.js','ftl.js','atis.js','config.js','version.js','manifest.webmanifest','vendor/supabase.js','vendor/591.supabase.js','vendor/pdf.min.js','vendor/pdf.worker.min.js','vendor/qrcode.min.js','vendor/jsqr.min.js','vendor/pdf-lib.min.js','vendor/fontkit.min.js','fonts/pdf/barlow-400.ttf','fonts/pdf/barlow-600.ttf','fonts/pdf/plexmono-400.ttf','fonts/pdf/plexmono-600.ttf'];
const off={ready:null,missing:[],checking:false};
const net={state:'connecting',err:null,last:store.get('etl.last',null),flushing:false,slow:false,loaded:!!store.get(CURK,null),email:null};
let db=null,S=null,sheetSubmit=null,sheetLive=null,sbChan=null;

const REJ=new Set();   // records the server refused in this run
let BIND=store.get('etl.bind',null);   // this device is the iPad of this aircraft
let CREW=store.get('etl.crew',null);   // who is logged in on this iPad (one person); crew of a flight is chosen per flight
UI.office=store.get('etl.office',false);UI.crewView='today';UI.startPic=null;UI.startSic=null;
UI.draft=(()=>{const d=store.get('etl.draft',null);return d&&d.ac===BIND&&d.d?d.d:{}})();

function persist(){
  if(EVS.db){if(NEWEV.length)EVS.put(NEWEV);const sig=OUT.join();if(sig!==outSig){outSig=sig;store.set('etl.ev',Object.fromEntries(OUT.filter(id=>EV[id]).map(id=>[id,EV[id]])));store.set('etl.out',OUT)}}
  else{store.set('etl.ev',EV);store.set('etl.out',OUT)}
  NEWEV=[];if(store.get('etl.seq',0)!==SEQ)store.set('etl.seq',SEQ)}
// what is waiting to be sent changed, the records did not: no need to replay the log
function refreshOut(){if(!S)return;S.out=new Set(OUT);for(const ac of Object.values(S.ac))for(const pg of ac.pages||[])pg.pending=pg.legs.some(l=>S.out.has(l.ev))}
function mode(){return UI.office?'office':'crew'}
// Shared account (all iPads) → crew picks themselves and signs with PIN.
// Personal account (web) → its e-mail matches a person in the log, who is signed in directly.
function acctEmail(){return String(net.email||store.get('etl.acct','')||'').toLowerCase()}
function personal(){const e=acctEmail();if(!e||!S)return null;return Object.values(S.users).find(x=>x.active!==false&&x.email&&x.email===e)||null}
function setOffice(on){UI.office=on;store.set('etl.office',on)}
function isBase(icao){return !!icao&&(S.cfg.bases||[]).includes(String(icao).toUpperCase())}
function crewUser(){return CREW?(CREW.user||CREW.pic):null}
function crewValid(){const id=crewUser();return !!(S&&CREW&&Date.now()-CREW.at<18*3600e3&&S.users[id]&&S.users[id].active!==false)}
function me(){if(!S)return null;if(mode()==='crew')return crewValid()?S.users[crewUser()]:null;return SESSION&&S.users[SESSION.userId]||null}
function saveDraft(){store.set('etl.draft',{ac:BIND,d:UI.draft})}

/* ---------- event log ---------- */
function emit(items,asId){
  const at=new Date().toISOString();const u=(asId&&S.users[asId])||me();
  items.forEach(([type,p],i)=>{SEQ++;const ev={id:rid('ev'),type,p:JSON.parse(JSON.stringify(p)),at,n:i,by:u?u.id:'system',bn:u?u.name:'Systém',dev:DEV,seq:SEQ};addEv(ev);OUT.push(ev.id)});
  persist();rebuild();render();flush();
}

// the flight an oil top-up belongs to: the first flight of the aircraft whose off-block is at or after the oil time
const legStartISO=l=>{const t=normHM(l.out||l.off||'');return l.date&&parseHM(t)!=null?l.date+'T'+t:null};
function oilTargetIn(st,acId,date,time){if(!date||parseHM(normHM(time||''))==null)return null;const t=date+'T'+normHM(time);
  let best=null,bt=null;for(const l of Object.values(st.legs)){if(l.acId!==acId||l.void)continue;const lt=legStartISO(l);if(!lt||lt<t)continue;if(!best||lt<bt){best=l;bt=lt}}return best}
function rebuild(){
  // time, then for one device its own sequence (two records can share a millisecond), then the order inside one signature
  const all=ORD||(ORD=Object.values(EV).sort(evCmp));const pendFill={};
  // test mode: deleted records and everything before a reset are left out (the signatures stay in the log, so every device agrees)
  // a deletion covers only what existed before it: the same OFP uploaded again afterwards is a new record
  let cutAll=-1,cutOps=-1;const dead=new Map();
  all.forEach((e,i)=>{if(e.type==='rec.reset'){if(e.p&&e.p.scope==='all')cutAll=i;else cutOps=i}});
  all.forEach((e,i)=>{if(e.type==='rec.del'&&i>cutAll)((e.p&&e.p.keys)||[]).forEach(k=>dead.set(k,i))});
  const list=all.filter((e,i)=>!(i<cutAll||(i<cutOps&&!REC_CFG.has(e.type))||(dead.size&&evKeys(e).some(k=>dead.has(k)&&i<dead.get(k)))));
  const s={ac:{},users:{},legs:{},defects:{},crs:[],preps:{},daily:{},svc:{},svcRes:{},logins:{},loginEv:[],oilAdds:{},grounds:[],secs:[],ofps:{},cfg:Object.assign({},CFG_DEFAULT),taxiRt:rtDefaults(),list,all,out:new Set(OUT)};
  for(const e of list){
    const p=e.p||{};const who={id:e.by,name:e.bn,at:e.at,ev:e.id,dev:e.dev};
    switch(e.type){
      case 'ac.upsert':{const prev=s.ac[p.acId]||{};s.ac[p.acId]=Object.assign({},prev,p);if(p.live&&!prev.live)s.ac[p.acId].liveWho=who;break}
      case 'user.upsert':s.users[p.userId]=Object.assign({},s.users[p.userId]||{},p,{id:p.userId});break;
      // a device with a slow clock can put the opening after the signature: a signed flight is never opened again
      case 'leg.open':{const ex=s.legs[p.legId];if(ex&&ex.state==='closed'){ex.opened=who;ex.openEv=e.id;break}s.legs[p.legId]=Object.assign({},p,{state:'open',opened:who,signed:null,history:[],ev:e.id,openEv:e.id});break}
      case 'leg.sign':{const ex=s.legs[p.legId];s.legs[p.legId]=Object.assign({},ex||{},p,{state:'closed',signed:who,history:ex?ex.history:[],ev:e.id,openEv:ex?ex.openEv:null,opened:ex?ex.opened:null});break}
      case 'leg.amend':{const l=s.legs[p.legId];if(!l)break;const prev={};for(const k in p.changes)prev[k]=l[k];Object.assign(l,p.changes);l.history.push(Object.assign({},who,{reason:p.reason,changes:p.changes,prev}));break}
      case 'leg.void':{const l=s.legs[p.legId];if(l)l.void=Object.assign({},who,{reason:p.reason});break}
      case 'leg.split':{const l=s.legs[p.legId];if(!l)break;const nm=x=>x?(x.acc==='basic'?'ano – jiné ubytování':'ano'):'ne';l.history.push(Object.assign({},who,{reason:'Split duty'+(p.reason?' – '+p.reason:''),changes:{split:nm(p.split)},prev:{split:nm(l.split)}}));l.split=p.split||null;break}
      case 'oil.add':{s.oilAdds[p.svcId]=Object.assign({},p,{who,at:e.at});
        // written afterwards for a flight that is already signed (oil time before its off-block): it belongs to that flight
        const tg=oilTargetIn(s,p.acId,p.date,p.time);
        if(tg&&tg.state==='closed'&&!(tg.oilSvc||[]).includes(p.svcId)){const o0=parseOil(tg.oil)||{l:0,r:0};const nl=Math.round((o0.l+(+p.l||0))*10)/10,nr=Math.round((o0.r+(+p.r||0))*10)/10;const prev=tg.oil||'';
          tg.oil=`${nl} / ${nr}`;tg.oilSvc=(tg.oilSvc||[]).concat(p.svcId);tg.history=tg.history||[];tg.history.push(Object.assign({},who,{reason:'Olej doplněn na zemi před letem – zapsáno dodatečně'+(p.note?' – '+p.note:''),changes:{oil:tg.oil},prev:{oil:prev}}))}
        break}
      case 'daily.sign':{const k=p.acId+'|'+p.date;const r=Object.assign({},p,who);(s.daily[k]=s.daily[k]||[]).push(r);if(p.insId)s.svc[p.insId]=r;break}
      case 'svc.resolve':s.svcRes[p.insId+'|'+p.key]=Object.assign({note:p.note||''},who);break;
      case 'defect.report':s.defects[p.defId]=Object.assign({},p,{status:'open',reported:who,trail:[Object.assign({t:p.src==='paper'?'Převzato z papírového deníku'+(p.paperPage?', str. '+p.paperPage:''):'Zapsáno'},who)]});break;
      case 'defect.defer':{const d=s.defects[p.defId];if(!d)break;d.status='deferred';d.deferral=Object.assign({},p,who);d.trail.push(Object.assign({t:'Odloženo dle MEL '+(p.melItem||'')+' kat. '+p.cat},who));break}
      case 'defect.rectify':{if(p.prepId&&s.preps[p.prepId])s.preps[p.prepId].used=who;const d=s.defects[p.defId];if(!d)break;d.status='closed';d.rect=Object.assign({},p,who);d.trail.push(Object.assign({t:'Odstraněno, CRS vydáno'},who));break}
      case 'crs.issue':s.crs.push(Object.assign({},p,who));if(p.prepId&&s.preps[p.prepId])s.preps[p.prepId].used=who;break;
      case 'crs.prep':s.preps[p.prepId]=Object.assign({},p,{who,at:e.at,used:null,dropped:null});break;
      case 'crs.prep.drop':{const x=s.preps[p.prepId];if(x)x.dropped=Object.assign({},who,{reason:p.reason});break}
      case 'ac.ground':s.grounds.push(Object.assign({},p,who));break;
      case 'sec.sign':s.secs.push(Object.assign({},p,who));break;
      case 'cfg.set':Object.assign(s.cfg,p);s.cfgSet=who;break;
      // anyone signed in adds a route; taking one off (or hiding a name used in OFPs) only CAMO / admin or whoever added it
      case 'taxi.route':{const nm=rtNm(p.name),apt=rtApt(p.apt);if(!nm)break;const id=(apt||'*')+'|'+nm,x=s.taxiRt[id],by=s.users[e.by];
        if(p.on===false&&!(by&&(has(by,'camo')||has(by,'admin')))&&!(x&&x.on&&x.who&&x.who.id===e.by))break;
        s.taxiRt[id]={id,apt,name:nm,form:p.form==='L'||p.form==='R'?p.form:x?x.form:'R',on:p.on!==false,who};break}
      case 'user.prefs':{const x=s.users[p.userId],by=s.users[e.by];if(x&&p.prefs&&(e.by===p.userId||(by&&(by.roles||[]).includes('admin'))))x.prefs=Object.assign({},x.prefs||{},p.prefs);break}
      case 'crew.login':{const k=p.acId+'|'+p.date;const a=s.logins[k]||(s.logins[k]=[]);if(e.by&&!a.includes(e.by))a.push(e.by);s.loginEv.push(Object.assign({acId:p.acId,date:p.date},who));break}
      case 'ofp.import':if(!s.ofps[p.ofpId]){const o=s.ofps[p.ofpId]=Object.assign({},p.data,{ofpId:p.ofpId,acId:p.acId,file:p.file,imported:who,fill:{},defs:p.defs||null,signed:null,void:null});
        for(const d of pendFill[p.ofpId]||[])Object.assign(o.fill,d);delete pendFill[p.ofpId]}break;
      // values typed on another device whose clock is behind the upload are kept for the OFP, not dropped
      case 'ofp.fill':{const o=s.ofps[p.ofpId];if(o)Object.assign(o.fill,p.data);else(pendFill[p.ofpId]=pendFill[p.ofpId]||[]).push(p.data);break}
      case 'ofp.sign':{const o=s.ofps[p.ofpId];if(o&&!o.signed)o.signed=who;break}
      case 'ofp.void':{const o=s.ofps[p.ofpId];if(o)o.void=Object.assign({},who,{reason:p.reason});break}
      case 'ofp.close':{const o=s.ofps[p.ofpId];if(o){o.closed=who;o.missing=p.missing||[];if(p.defs&&!o.defs)o.defs=p.defs}break}
      case 'ofp.reopen':{const o=s.ofps[p.ofpId];if(o){o.closed=null;(o.reopened=o.reopened||[]).push(Object.assign({},who,{reason:p.reason}))}break}
    }
  }
  s.acList=Object.values(s.ac).filter(a=>!a.archived).sort((a,b)=>String(a.reg).localeCompare(String(b.reg)));
  for(const ac of Object.values(s.ac))deriveAc(s,ac);
  // an aircraft is open to crews only after CAMO/admin confirmed its starting state from the paper log
  for(const ac of Object.values(s.ac))ac.isLive=!!ac.live||ac.legs.length>0;
  s.liveList=s.acList.filter(a=>a.isLive);
  S=s;
  if(!UI.acId||!s.ac[UI.acId])UI.acId=s.acList[0]?s.acList[0].acId:null;
  // a record that was just deleted must not stay open on screen
  if(UI.ofpId&&!s.ofps[UI.ofpId])UI.ofpId=null;
  if(UI.closeLeg&&!s.legs[UI.closeLeg])UI.closeLeg=null;
  if(cutAll>=0&&BIND&&!s.ac[BIND]){BIND=null;store.set('etl.bind',null)}
}
const REC_CFG=new Set(['ac.upsert','user.upsert','cfg.set','taxi.route','rec.del','rec.reset']);
// which record an event belongs to: deleting the record drops all its events
function evKeys(e){const p=e.p||{},t=e.type||'',k=['ev:'+e.id];
  if(t.startsWith('leg.'))k.push('leg:'+p.legId);else if(t.startsWith('defect.'))k.push('def:'+p.defId);else if(t==='crs.issue')k.push('crs:'+p.crsId);else if(t.startsWith('crs.prep'))k.push('prep:'+p.prepId);
  else if(t.startsWith('ofp.'))k.push('ofp:'+p.ofpId);else if(t==='oil.add')k.push('oil:'+p.svcId);return k}

function deriveAc(s,ac){
  const sk=l=>{const t=[l.out,l.std,l.sec&&l.sec.time].map(parseHM).find(x=>x!=null);return t==null?0:t};
  const legs=Object.values(s.legs).filter(l=>l.acId===ac.acId).sort((a,b)=>a.date<b.date?-1:a.date>b.date?1:(sk(a)-sk(b))||(legAt(a)<legAt(b)?-1:1));
  let air=ac.openAir||0,cyc=ac.openCyc||0,num=parseInt(ac.startPage,10)||1,prev=null,cur=null;const pages=[];const seen={};
  const byDate=s.cfg.pageFmt==='date',dayCnt={},rcode=String(ac.reg||'').split('-').pop();
  const nextNo=d=>{if(!byDate)return num++;dayCnt[d]=(dayCnt[d]||0)+1;return rcode+'-'+d.slice(2).replace(/-/g,'')+(dayCnt[d]>1?'-'+dayCnt[d]:'')};
  for(const l of legs){
    l.air=dur(l.off,l.on)||0;l.block=dur(l.out,l.in)||0;l.gap=null;l.dup=false;
    if(l.state==='open'){l.air=0;l.block=0}
    // a flight transcribed from paper stays on its paper page number and does not use up the electronic numbering
    const pp=l.paper&&l.paper.page?String(l.paper.page).trim():'';
    if(pp?(!cur||cur.paperNo!==pp):(!cur||cur.paperNo||cur.date!==l.date||cur.legs.length>=PER_PAGE)){cur={no:pp||nextNo(l.date),paperNo:pp||null,date:l.date,legs:[],bfAir:air,bfCyc:cyc,acId:ac.acId};pages.push(cur)}
    l.page=cur.no;l.idx=cur.legs.length+1;cur.legs.push(l);
    if(!l.void){
      if(prev&&prev.to&&l.from&&prev.to!==l.from)l.gap=prev.to;
      if(l.state!=='open'){
        const k=l.date+'|'+l.from+'|'+l.out; if(seen[k]){l.dup=true;seen[k].dup=true} else seen[k]=l;
        air+=l.air;cyc+=(+l.ldg||0);prev=l;
      }
    }
    l.ttaf=air;l.tcyc=cyc;cur.cfAir=air;cur.cfCyc=cyc;
  }
  for(const p of pages){p.pending=p.legs.some(l=>s.out.has(l.ev));const act=p.legs.filter(l=>!l.void);p.air=p.cfAir-p.bfAir;p.block=act.reduce((a,l)=>a+l.block,0);p.ldg=p.cfCyc-p.bfCyc;p.key=ac.acId+'|'+(p.paperNo?'P':'')+p.no}
  const defs=Object.values(s.defects).filter(d=>d.acId===ac.acId).sort((a,b)=>a.reported.at<b.reported.at?-1:1);
  const code=String(ac.reg||'').split('-').pop();
  defs.forEach((d,i)=>{d.no=code+'-'+String(i+1).padStart(3,'0');const l=d.legId&&s.legs[d.legId];const g=!l&&d.atLeg&&s.legs[d.atLeg];
    // found in flight → its flight; found on the ground → the page it was written on (after a chosen flight)
    d.pageLeg=l?l.legId:g?g.legId:null;d.ground=!l;d.pageRef=l?l.page+'/'+l.idx:g?g.page+'/'+g.idx:null;
    const rl=d.rect&&d.rect.atLeg&&s.legs[d.rect.atLeg];d.rectRef=rl?rl.page+'/'+rl.idx:null});
  const today=todayISO();
  const open=defs.filter(d=>d.status==='open'),deferred=defs.filter(d=>d.status==='deferred');
  const overdue=deferred.filter(d=>d.deferral&&d.deferral.due&&d.deferral.due<today);
  const lastG=[...s.grounds].reverse().find(g=>g.acId===ac.acId);
  const lastC=[...s.crs].reverse().find(c=>c.acId===ac.acId);
  const grounded=lastG&&(!lastC||lastC.at<lastG.at)?lastG:null;
  ac.ofps=Object.values(s.ofps).filter(o=>o.acId===ac.acId).sort((a,b)=>(a.date+a.std)<(b.date+b.std)?-1:1);
  {const legOf={};for(const l of legs)if(l.ofpId&&!l.void&&!legOf[l.ofpId])legOf[l.ofpId]=l;for(const o of ac.ofps)o.leg=legOf[o.ofpId]||null}
  const openLegs=legs.filter(l=>l.state==='open'&&!l.void);
  const openLeg=openLegs[openLegs.length-1]||null;
  ac.openLegs=openLegs;
  // security searches belong to the next departure: signed after the previous on-block, before this off-block (+5 min)
  const secs=s.secs.filter(x=>x.acId===ac.acId).sort((a,b)=>a.at<b.at?-1:1);
  const flown=legs.filter(l=>l.state!=='open'&&!l.void).sort((a,b)=>legDepIso(a)<legDepIso(b)?-1:1);
  let prevArr='';
  for(const l of flown){
    const dep=new Date(new Date(legDepIso(l)).getTime()+5*60e3).toISOString();
    if(!l.sec){let lo=0,hi=secs.length;while(lo<hi){const m=(lo+hi)>>1;if(secs[m].at<=dep)lo=m+1;else hi=m}const x=lo>0&&secs[lo-1].at>prevArr?secs[lo-1]:null;if(x)l.sec={time:x.time,place:x.from,result:x.result,notes:x.notes,byName:x.name,ev:x.ev}}
    prevArr=legArrIso(l);
  }
  const ps=[...secs].reverse().find(x=>x.at>prevArr);
  ac.secs=secs;ac.pendingSec=ps&&Date.now()-new Date(ps.at).getTime()<18*3600e3?ps:null;
  Object.assign(ac,{legs,pages,air,cyc,lastLeg:prev,openLeg,defects:defs,open,deferred,overdue,grounded,lastCrs:lastC,nextPage:num});
  ac.status=(grounded||open.length||overdue.length)?'warn':deferred.length?'caution':'ok';
}
const STATUS_LABEL={ok:'Provozuschopné',caution:'Provoz s odklady',warn:'Neprovozuschopné'};

/* ---------- sync ---------- */
/* ---------- sync with Supabase: append-only event log ---------- */
const CONF=window.ETL_CONFIG||{};
const PAGE=1000;
function toRow(ev){return {id:ev.id,type:ev.type,p:ev.p,at:ev.at,n:ev.n||0,by:ev.by,bn:ev.bn,dev:ev.dev,seq:ev.seq||0}}
function fromRow(r){return {id:r.id,type:r.type,p:r.p||{},at:r.at,n:r.n||0,by:r.by,bn:r.bn,dev:r.dev,seq:r.seq||0}}
function sbErr(e){const m=String(e&&(e.message||e.msg)||e||'');if(/JWT|auth|401|not authenticated/i.test(m))return 'Přihlášení zařízení vypršelo – přihlaste se znovu.';if(/permission|42501|row-level/i.test(m))return 'Server odmítl zápis – účet nemá oprávnění.';if(/fetch|network|Failed/i.test(m))return 'Server není dostupný.';return m.slice(0,160)}
async function initDb(){
  if(!window.supabase||!CONF.supabaseUrl||!CONF.supabaseKey){net.state='local';net.err=CONF.supabaseUrl?'Knihovna Supabase se nenačetla.':'Chybí nastavení serveru (config.js).';softRender();return}
  db=window.supabase.createClient(CONF.supabaseUrl,CONF.supabaseKey,{auth:{persistSession:true,autoRefreshToken:true,storageKey:'etl.sb.auth'}});
  db.auth.onAuthStateChange((ev,session)=>{
    net.email=session&&session.user?session.user.email:null;if(net.email)store.set('etl.acct',net.email);
    if(ev==='SIGNED_OUT'){net.state='auth';stopSync();softRender()}
  });
  await ensureSession();
}
// offline-first: a missing network never locks the crew out. Only a device that was never signed in
// (or whose sign-in the server rejected) needs to sign in, and even then local work goes on.
function hadSession(){try{return !!localStorage.getItem('etl.sb.auth')}catch(e){return false}}
async function ensureSession(){
  if(!db||net.checking)return;net.checking=true;
  try{
    const {data,error}=await withTimeout(db.auth.getSession(),15000);
    if(data&&data.session){net.email=data.session.user.email;if(!sbChan)startSync();else{pull();flush()}return}
    const retry=error&&(error.name==='AuthRetryableFetchError'||error.status===0||/fetch|network/i.test(String(error.message)));
    if(hadSession()&&(retry||navigator.onLine===false)){net.state='nosignal';net.err=null}
    else{net.state='auth';stopSync()}
  }catch(e){net.state=hadSession()?'nosignal':'auth'}
  finally{net.checking=false;softRender()}
}
// offline start needs: home-screen app (iOS keeps a separate store for it), an active service worker
// and every required file of this version in its cache
const isIOS=/iPad|iPhone|iPod/.test(navigator.userAgent)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
const standalone=()=>navigator.standalone===true||(window.matchMedia&&matchMedia('(display-mode: standalone)').matches);
async function checkOffline(){
  if(off.checking)return;off.checking=true;const was=off.ready;
  try{
    if(!('serviceWorker' in navigator)||!window.caches){off.ready=false;off.missing=['prohlížeč nepodporuje offline režim']}
    else{
      const reg=await navigator.serviceWorker.getRegistration();
      const c=await caches.open('etl-'+(window.ETL_VERSION||'dev'));
      const miss=[];for(const f of OFFREQ){if(!(await c.match(new URL(f,location.href).href,{ignoreSearch:true})))miss.push(f)}
      off.missing=miss;off.ready=!!(reg&&reg.active)&&!miss.length;
      if(!(reg&&reg.active))off.missing=['offline režim se instaluje'].concat(miss);
    }
  }catch(e){off.ready=false;off.missing=[String(e&&e.message||e)]}
  finally{off.checking=false;if(was!==off.ready)softRender();else renderPill()}
}
function cssMismatch(){try{const v2=getComputedStyle(document.documentElement).getPropertyValue('--etl-build').replace(/["'\s]/g,'');return v2!==String(window.ETL_VERSION||'')?(v2||'neznámá'):null}catch(e){return null}}
function offlineNote(){
  if(KV.fail)return `<div class="warnline warn wrap"><b>Zařízení neukládá záznamy</b> (${esc(KV.fail)}). Nezavírejte aplikaci, připojte se k síti a počkejte na „Synchronizováno“ – záznamy se tím uloží na server. Pak uvolněte místo v zařízení a aplikaci otevřete znovu.</div>`;
  if(net.skew)return `<div class="warnline warn wrap"><b>Hodiny tohoto zařízení jdou o ${Math.abs(net.skew)} min ${net.skew>0?'napřed':'pozadu'}.</b> Časy podpisů a pořadí záznamů by byly chybně. Zapněte v nastavení zařízení automatické nastavení data a času.</div>`;
  if(!self.ETL_ATIS)return `<div class="warnline warn wrap"><b>Neúplná aktualizace.</b> Chybí soubor atis.js (zápis ATIS a clearance). Nahrajte na server všechny soubory z posledního zipu.</div>`;
  if(!self.ETL_I18N||!self.ETL_EN)return `<div class="warnline warn wrap"><b>Neúplná aktualizace.</b> Chybí soubor i18n.js nebo lang-en.js (angličtina). Nahrajte na server všechny soubory z posledního zipu.</div>`;
  if(!self.ETL_PHOTO)return `<div class="warnline warn wrap"><b>Neúplná aktualizace.</b> Chybí soubor photo.js (foto CRS). Nahrajte na server všechny soubory z posledního zipu.</div>`;
  if(!self.ETL_FTL)return `<div class="warnline warn wrap"><b>Neúplná aktualizace.</b> Chybí soubor ftl.js (výpočet doby služby). Nahrajte na server všechny soubory z posledního zipu.</div>`;
  const cm=cssMismatch();if(cm)return `<div class="warnline warn wrap"><b>Neúplná aktualizace.</b> Vzhled (app.css) je z verze ${esc(cm)}, aplikace z verze ${esc(window.ETL_VERSION||'')}. Nahrajte na server všechny soubory z posledního zipu.</div>`;
  if(isIOS&&!standalone())return `<div class="warnline warn wrap"><b>Otevřeno v Safari.</b> Bez signálu se spustí jen aplikace z ikony na ploše: Sdílet → Přidat na plochu a dál otevírejte jen ikonu.</div>`;
  if(off.ready===false)return `<div class="warnline caution wrap"><b>Offline režim ještě není připravený.</b> Nechte aplikaci chvíli otevřenou se signálem${off.missing.length?` <span class="muted">(${esc(off.missing.slice(0,3).join(', '))}${off.missing.length>3?'…':''})</span>`:''}.</div>`;
  return '';
}
function stopSync(){try{if(sbChan)db.removeChannel(sbChan)}catch(e){}sbChan=null}
function startSync(){
  net.state='connecting';softRender();
  stopSync();
  sbChan=db.channel('etl-events').on('postgres_changes',{event:'INSERT',schema:'public',table:'events'},pl=>{if(!SIMOFF&&pl&&pl.new)merge([pl.new])})
    .subscribe(st=>{if(st==='SUBSCRIBED'){pull()}else if(st==='CHANNEL_ERROR'||st==='TIMED_OUT'){if(net.state==='live')net.state='stale';renderPill()}});
  pull().then(flush);
}
function merge(rows){
  let sent=false,cur=store.get(CURK,null);const cur0=cur,fresh=[];let inOrder=!!ORD;
  for(const r of rows){
    if(!r||!r.id||!r.type)continue;
    if(!EV[r.id]){const ev=fromRow(r);addEv(ev);fresh.push(ev);if(!ORD)inOrder=false}
    if(OUT.includes(r.id)){OUT=OUT.filter(x=>x!==r.id);sent=true}
    if(r.created_at&&(!cur||r.created_at>cur))cur=r.created_at;
  }
  if(cur&&cur!==cur0)store.set(CURK,cur);
  if(fresh.length){persist();
    // values typed into an OFP on another device, newer than everything here: applied directly
    if(inOrder&&S&&fresh.every(e=>e.type==='ofp.fill')){for(const e of fresh){const o=S.ofps[e.p.ofpId];if(o)Object.assign(o.fill,e.p.data);S.list.push(e)}refreshOut()}
    else rebuild();softRender()}
  else if(sent){persist();refreshOut();softRender()}else renderPill();
}
async function pull(){
  if(!db||SIMOFF||net.pulling)return;net.pulling=true;
  try{
    // overlap 2 min behind the cursor so rows committed out of order are not missed; duplicates are ignored by id
    const cur=store.get(CURK,null);const since=cur?new Date(new Date(cur).getTime()-120e3).toISOString():null;
    for(let from=0;;from+=PAGE){
      let q=db.from('events').select('*').order('created_at',{ascending:true}).order('id',{ascending:true}).range(from,from+PAGE-1);
      if(since)q=q.gte('created_at',since);
      const {data,error}=await withTimeout(q,30000);if(error)throw error;   // a request that never answers must not block the next ones
      merge(data||[]);if(!data||data.length<PAGE)break;
    }
    net.loaded=true;net.state='live';net.err=null;net.last=Date.now();store.set('etl.last',net.last);
    if(PH()){PH().retry();PH().upload();PH().prefetch(recentPhotos())}
  }catch(e){net.err=e&&e.code==='timeout'?'Server není dostupný.':sbErr(e);net.state=/vypršelo/.test(net.err)?'auth':navigator.onLine===false||/není dostupný/.test(net.err)?'nosignal':'error'}
  finally{net.pulling=false;softRender()}
}
async function flush(){
  if(net.flushing||!db||net.state==='auth'||SIMOFF||!OUT.length||navigator.onLine===false)return;
  if(OUT.some(id=>!EV[id])){OUT=OUT.filter(id=>EV[id]);persist();if(!OUT.length){refreshOut();renderPill();return}}   // ids without a record would wait for ever
  net.flushing=true;renderPill();
  try{
    const send=ids=>withTimeout(db.from('events').upsert(ids.map(id=>toRow(EV[id])),{onConflict:'id',ignoreDuplicates:true}),20000);
    const done=ids=>{const st=new Set(ids);OUT=OUT.filter(x=>!st.has(x));net.last=Date.now();store.set('etl.last',net.last);persist()};
    net.err=null;
    for(;;){
      const ids=OUT.filter(id=>!REJ.has(id)).slice(0,200);if(!ids.length)break;
      const {error}=await send(ids);
      if(!error){done(ids);continue}
      // the server refused the batch: one record it will never take must not hold back all the others –
      // send them one by one, set the refused ones aside (they stay in the device and are tried again after a restart)
      if(!/^(22|23|42|PGRST1|PGRST2)/.test(String(error.code||''))||/42501/.test(String(error.code||'')))throw error;
      for(const id of ids){const r=await send([id]);if(!r.error)done([id]);else{REJ.add(id);net.rej=sbErr(r.error)}}
    }
    if(REJ.size)net.err=`Server odmítl ${REJ.size} záznam${REJ.size>1?'ů':''}: ${net.rej||''}`;
  }catch(e){net.err=e&&e.code==='timeout'?'Server neodpověděl včas.':sbErr(e);if(/vypršelo/.test(net.err))net.state='auth'}
  finally{net.flushing=false;refreshOut();softRender();if(PH())PH().upload()}
}
// the order of records and the times of signatures come from the clock of the device: compare it with the server
// (Date header of a small request) at start and then hourly, and say so when it is more than two minutes off
async function checkClock(){
  if(!db||navigator.onLine===false||SIMOFF)return;
  try{const t0=Date.now();const r=await withTimeout(fetch('version.js?clock='+t0,{method:'HEAD',cache:'no-store'}),8000);const d=r&&r.headers&&r.headers.get('date');if(!d)return;
    const srv=new Date(d).getTime();if(isNaN(srv))return;const t1=Date.now();if(t1-t0>5000)return;
    const skew=Math.round(((t0+t1)/2-srv)/60000);const was=net.skew||0;net.skew=Math.abs(skew)>=2?skew:0;if(was!==net.skew)softRender()}catch(e){}
}
setTimeout(checkClock,5000);setInterval(checkClock,3600e3);
// photos of releases from the last 45 days, newest first – fetched ahead so they open without signal
function recentPhotos(){if(!S)return [];const cut=new Date(Date.now()-45*864e5).toISOString();const out=[];
  for(const c of S.crs)if(c.at>=cut&&c.photos)out.push(...c.photos.map(p=>({id:p.id,sha:p.sha,at:c.at})));
  for(const d of Object.values(S.defects))if(d.rect&&d.rect.at>=cut&&d.rect.photos)out.push(...d.rect.photos.map(p=>({id:p.id,sha:p.sha,at:d.rect.at})));
  for(const x of Object.values(S.preps))if(!x.used&&!x.dropped&&x.photos)out.push(...x.photos.map(p=>({id:p.id,sha:p.sha,at:x.at})));
  return out.sort((a,b)=>a.at<b.at?1:-1)}
function resume(){if(!db)return;if(net.state==='nosignal'||!sbChan)ensureSession();else if(net.state!=='auth'){pull();flush()}}
window.addEventListener('online',()=>{renderPill();resume()});
window.addEventListener('offline',renderPill);
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')resume()});
setInterval(()=>{if(db&&net.state!=='auth'&&navigator.onLine!==false)resume()},60000);

function renderDeviceLogin(){
  return `<div class="wrap"><div class="center">
    <div><p class="label">Přihlášení</p><h1>Připojit k serveru</h1><p class="muted" style="margin-top:6px"><b>iPad v letadle:</b> společný účet iPadů – jednou, pak se posádka jen vybírá a podepisuje PINem.<br><b>Web:</b> váš osobní e-mail. Zápisy uložené v zařízení zůstávají a odešlou se po přihlášení.</p></div>
    <form id="dev-login" class="panel" data-keep novalidate>
      <div class="fgrid wide"><label class="fld"><span>E-mail</span><input type="text" id="dl-email" autocomplete="username" inputmode="email" autocapitalize="off" value="${esc(store.get('etl.lastEmail','')||'')}"></label>
      <label class="fld"><span>Heslo</span><input type="password" id="dl-pass" autocomplete="current-password"></label></div>
      <p class="form-err" id="dl-err" hidden></p>
      <div><button class="btn primary" type="submit">Přihlásit zařízení</button></div>
    </form>
    ${OUT.length?`<div class="warnline caution">${OUT.length} záznamů v tomto zařízení čeká na odeslání – odešlou se po přihlášení.</div>`:''}
  </div></div>`;
}
function syncInfo(){
  const n=OUT.length;const q=n?` · ${n} čeká`:'';
  if(KV.fail)return {cls:'warn',t:'Zařízení neukládá'+q};
  if(REJ.size&&navigator.onLine!==false&&net.state==='live')return {cls:'warn',t:`Chyba synchronizace · server odmítl ${REJ.size}`};
  if(SIMOFF)return {cls:'caution',t:'Offline (simulace)'+q};
  if(navigator.onLine===false)return {cls:'caution',t:'Offline'+q};
  if(net.state==='auth')return {cls:'warn',t:'Zařízení není přihlášené'+q};
  if(net.state==='nosignal')return {cls:'caution',t:'Čeká na signál'+q};
  if(net.state==='local')return {cls:'caution',t:'Jen v tomto zařízení'+q};
  if(net.state==='error')return {cls:'warn',t:'Chyba synchronizace'+q};
  if(net.flushing)return {cls:'busy',t:'Odesílám '+n+'…'};
  if(net.state==='connecting')return {cls:'busy',t:'Připojuji…'};
  if(net.state==='stale')return {cls:'caution',t:'Server neodpovídá'+q};
  if(n)return {cls:'caution',t:n+' čeká na odeslání'};
  const ps=PH()&&PH().status();if(ps&&ps.pend)return ps.err&&!ps.sending?{cls:'warn',t:`Fotky neodeslány · ${ps.pend}`}:{cls:'busy',t:`Odesílám fotky · ${ps.pend}`};
  return {cls:'ok',t:'Synchronizováno'+(net.last?' '+fmtClock(net.last):'')};
}
function renderPill(){const el=document.getElementById('syncpill');if(!el)return;const s=syncInfo();const h=`<span class="dot ${s.cls}"></span><span>${esc(s.t)}</span>`;if(el.innerHTML!==h){el.innerHTML=h;el.title=s.t}}

/* ---------- permissions ---------- */
const can={
  leg:u=>has(u,'crew')||has(u,'camo'),
  defer:u=>has(u,'crew')||has(u,'mech')||has(u,'camo'),
  rectify:u=>has(u,'mech'),
  // CRS only by certifying staff (set per user); any mechanic can prepare one for them
  crs:u=>has(u,'mech')&&!!u.crsAuth,
  prepCrs:u=>has(u,'mech'),
  ground:u=>has(u,'mech')||has(u,'camo'),
  daily:u=>has(u,'crew')||has(u,'mech'),
  svc:u=>has(u,'mech'),
  svcResolve:u=>has(u,'camo')||has(u,'admin'),
  // CAME: corrections only by the PIC of that flight or by CAMO
  amend:(u,l)=>!!u&&(has(u,'camo')||(!!l&&l.pic===u.id)),
  admin:u=>has(u,'camo')||has(u,'admin'),
  // duty time: everybody's for admin, CAMO, safety and OPS; a pilot sees his own
  ftlAll:u=>has(u,'admin')||has(u,'camo')||has(u,'safety')||has(u,'ops'),
  splitEdit:(u,l)=>!!u&&(has(u,'camo')||has(u,'ops')||has(u,'safety')||has(u,'admin')||(!!l&&l.pic===u.id)),
  settings:u=>has(u,'admin')||(!Object.values(S.users).some(x=>x.active!==false&&has(x,'admin'))&&has(u,'camo'))
};

/* ---------- render ---------- */
const ICON={
  camera:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg>',
  doc:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/><path d="M12 17v-6"/><path d="m9 14 3-3 3 3"/></svg>',
  cal:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="5" width="17" height="15.5" rx="2"/><path d="M3.5 10h17M8 3v4M16 3v4"/></svg>',
  sun:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4"/></svg>',
  moon:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/></svg>',
  auto:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><circle cx="12" cy="12" r="8.5"/><path d="M12 3.5v17a8.5 8.5 0 0 0 0-17z" fill="currentColor"/></svg>',
  plus:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
  plane:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M21 15.5v-2l-8-5V3.5a1.5 1.5 0 0 0-3 0V8.5l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-6z" transform="translate(.5 0)"/></svg>',
  wrench:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14.7 6.3a4 4 0 0 0 5 5L22 13.6 13.6 22l-2.3-2.3a4 4 0 0 0-5-5L2 10.4 10.4 2z" transform="scale(.9) translate(1.3 1.3)"/></svg>',
  check:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12.5l5 5L20 6.5"/></svg>',
  alert:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 2 20h20L12 3zM12 10v4M12 17h.01"/></svg>',
  stop:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><circle cx="12" cy="12" r="9"/><path d="M5.6 5.6l12.8 12.8"/></svg>',
  page:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/><path d="M9 13h6M9 17h6"/></svg>',
  clip:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4V3h6v1M9 10h6M9 14h6M9 18h4"/></svg>'
};

/* appearance: per device – follow the iPad setting, or always light / dark (bright cockpit vs. night) */
const THEME_LABEL={auto:'Podle zařízení',light:'Světlý',dark:'Tmavý'};
function themeGet(){try{const t=localStorage.getItem('etl.theme');return t==='light'||t==='dark'?t:'auto'}catch(e){return 'auto'}}
function themeApply(t){const r=document.documentElement;if(t==='light'||t==='dark')r.setAttribute('data-theme',t);else r.removeAttribute('data-theme');
  const dark=t==='dark'||(t==='auto'&&window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)').matches);
  const m=document.querySelector('meta[name="theme-color"]');if(m)m.setAttribute('content',dark?'#0a0f14':'#13202c')}
function themeNext(){const order=['auto','light','dark'];const t=order[(order.indexOf(themeGet())+1)%3];try{if(t==='auto')localStorage.removeItem('etl.theme');else localStorage.setItem('etl.theme',t)}catch(e){}
  themeApply(t);render();toast('Vzhled: '+THEME_LABEL[t].toLowerCase())}
function themeBtn(){const t=themeGet();return `<button type="button" class="btn sm theme-btn" data-act="theme" title="Vzhled: ${THEME_LABEL[t]} – klepnutím přepnete" aria-label="Vzhled: ${THEME_LABEL[t]}. Přepnout.">${ICON[t==='auto'?'auto':t==='light'?'sun':'moon']}<span>${t==='auto'?'Auto':THEME_LABEL[t]}</span></button>`}
function header(){
  const u=me();const crew=mode()==='crew';const bac=BIND&&S.ac[BIND];
  let right='';
  // on a phone the row of buttons gives way to one button with the name; it opens the same choices (whoMenu)
  const wm=u?`<button class="btn sm who-m" data-act="who-menu" aria-haspopup="dialog"><span>${esc(u.name)}</span><span aria-hidden="true">▾</span></button>`:'';
  if(crew){if(crewValid()){right=`<div class="who"><span><b>${esc(u.name)}</b></span><button class="btn sm" data-act="acct">Můj účet</button><button class="btn sm" data-act="crew-end">Konec dne</button><button class="btn sm" data-act="crew-logout">Odhlásit</button>${wm}</div>`}}
  else if(u&&personal())right=`<div class="who"><span><b>${esc(u.name)}</b> · ${u.roles.map(r=>ROLE[r]).join(', ')}</span><button class="btn sm" data-act="acct">Můj účet</button><button class="btn sm" data-act="dev-logout">Odhlásit</button>${wm}</div>`;
  else if(u)right=`<div class="who"><span><b>${esc(u.name)}</b> · ${u.roles.map(r=>ROLE[r]).join(', ')}</span><button class="btn sm" data-act="acct">Můj účet</button><button class="btn sm" data-act="office-off">Režim posádky</button><button class="btn sm" data-act="logout">Odhlásit</button>${wm}</div>`;
  return `<header class="top"><div class="top-in wrap">
    <div class="brand"><span class="brand-mark">ATL</span><div><b>${S.cfg.opName?esc(S.cfg.opName)+' ':''}eTechLog</b><small>${crew&&bac?'iPad · '+esc(bac.reg):S.cfg.aoc?esc(S.cfg.aoc):'nenastaveno'} · testovací verze</small></div></div>
    <button class="pill" id="syncpill" data-act="sync-panel" aria-label="Stav synchronizace"></button>
    ${themeBtn()}${right}
  </div></header>${testOn()?`<div class="testband">TESTOVACÍ REŽIM – záznamy jde mazat (Kancelář → Správa). Před ostrým provozem vypnout.</div>`:''}`;
}

function openWhoMenu(){
  const u=me();if(!u)return;const crew=mode()==='crew';
  const b=(act,label,cls)=>`<button type="button" class="btn big ${cls||''}" data-act="${act}">${label}</button>`;
  const items=crew?[b('acct','Můj účet'),b('crew-end','Konec dne'),b('crew-logout','Odhlásit','danger')]
    :personal()?[b('acct','Můj účet'),b('dev-logout','Odhlásit','danger')]
    :[b('acct','Můj účet'),b('office-off','Režim posádky'),b('logout','Odhlásit','danger')];
  openSheet(u.name,`<div class="who-menu"><p class="muted">${crew?'Posádka':u.roles.map(r=>ROLE[r]).join(', ')}${crew&&BIND&&S.ac[BIND]?' · '+esc(S.ac[BIND].reg):''}</p>${items.join('')}</div>`,{focus:false});
}

let renderPending=false;
// a re-render from the background (sync every minute, offline check) replaces the page only when it really changed:
// swapping the whole page with its sticky header made the iPad jump a little once a minute
let LAST_HTML='';
function softRender(){
  const a=document.activeElement;
  if(a&&a.closest&&a.closest('#app [data-keep]')&&a.matches&&a.matches('input,textarea,select')){renderPending=true;renderPill();return}
  render(true);
}
// language: the signed-in user's choice (Můj účet); before anyone signs in, the language last used on this device
function devLang(){try{return localStorage.getItem('etl.lang')==='en'?'en':'cs'}catch(e){return 'cs'}}
function devLangSet(l){try{localStorage.setItem('etl.lang',l)}catch(e){}}
// a signed-in user without a choice gets Czech, never the language a previous user left on the iPad
function applyLang(){if(!self.ETL_I18N)return;const u=me();const pl=u&&u.prefs&&u.prefs.lang;const want=u?(pl==='en'?'en':'cs'):devLang();
  if(u&&want!==devLang())devLangSet(want);if(ETL_I18N.setLang(want))LAST_HTML=''}
const TX=s=>self.ETL_I18N?ETL_I18N.tr(s):s;
function langLink(){return self.ETL_I18N?`<button type="button" class="linkbtn" data-act="lang-dev" data-notr>${devLang()==='en'?'Čeština':'English'}</button>`:''}
function render(soft){
  const app=$('#app');
  if(!S)return;
  applyLang();
  renderPending=false;
  let body='';
  const users=Object.values(S.users).filter(x=>x.active!==false&&x.pinHash);
  const pu=personal();
  if(pu){if(!UI.office)setOffice(true);if(!SESSION||SESSION.userId!==pu.userId){SESSION={userId:pu.userId,at:Date.now()};store.set('etl.session',SESSION)}}
  // after an explicit sign-out the login screen shows at once (no waiting for the server to confirm)
  if(db&&((net.state==='auth'&&!Object.keys(S.users).length)||(store.get('etl.needLogin',false)&&!net.email))){
    body=renderDeviceLogin();
  }else if(!Object.keys(S.users).length){
    body=db&&!net.loaded?(net.state==='error'||net.state==='nosignal'||navigator.onLine===false?`<div class="wrap"><div class="center"><div class="empty"><h2>První spuštění potřebuje internet</h2><p>Zařízení si musí jednou stáhnout data ze serveru. Připojte se k síti.</p>${net.err?`<p class="muted">${esc(net.err)}</p>`:''}<button class="btn" data-act="sync-now">Zkusit znovu</button></div></div></div>`:`<div class="loading">Načítám data ze serveru…</div>`):renderSetup();
  }else if(!pu&&acctEmail()&&Object.values(S.users).some(x=>x.email===acctEmail()&&x.active===false)){
    body=`<div class="wrap"><div class="center"><div class="empty"><h2>Účet je deaktivovaný</h2><p>Přístup pro ${esc(acctEmail())} správce vypnul.</p><button class="btn" data-act="dev-logout">Odhlásit</button></div></div></div>`;
  }else if(mode()==='crew'){
    body=renderCrew();
  }else if(!me()||me().active===false){
    if(SESSION){SESSION=null;store.set('etl.session',null)}
    body=renderLogin(users.filter(x=>x.roles.some(r=>r!=='crew'&&r!=='cabin')));
  }else body=renderApp();
  // a sync can re-render while someone is half-way through a form: keep what they typed
  const kept={};app.querySelectorAll('[data-keep] input[id],[data-keep] textarea[id]').forEach(el=>{if(el.type!=='checkbox'&&el.type!=='radio'&&el.type!=='file'&&el.value)kept[el.id]=el.value});
  const html=header()+(Object.keys(S.users).length?offlineNote():'')+body+`<p class="footnote wrap">Testovací verze. Neslouží jako úřední záznam – papírový technický deník platí dál. Zařízení <span class="mono">${esc(DEV)}</span> · časy v UTC.</p>`;
  if(soft===true&&html===LAST_HTML&&app.firstChild){renderPill();return}
  LAST_HTML=html;app.innerHTML=html;
  for(const k in kept){const el=document.getElementById(k);if(el&&!el.value&&el.closest('[data-keep]'))el.value=kept[k]}
  renderPill();
  if(self.ETL_ATIS)ETL_ATIS.after();
  if(mode()==='crew')crewLive();
  // sticky OFP phase tabs sit right under the sticky header, not behind it
  // the phase tabs stick right under the header: its height is followed also when it changes later (sync status, wrapping)
  // the side rail of the flight phase sticks under both (--tabs-h)
  {const t=app.querySelector('.top'),pt=app.querySelector('.phase-tabs'),de=document.documentElement,h=e=>e&&e.isConnected?e.getBoundingClientRect().height:0,set=()=>{de.style.setProperty('--top-h',h(t)+'px');de.style.setProperty('--tabs-h',h(pt)+'px')};set();
   if(self.ResizeObserver){if(render.ro)render.ro.disconnect();if(t||pt){render.ro=new ResizeObserver(set);if(t)render.ro.observe(t);if(pt)render.ro.observe(pt)}}}
  railSync();
}
// after switching the OFP phase, bring the start of the new phase up under the tabs
function ofpScrollToPhase(ph){
  const sec=document.querySelector(`.ofp .ophase[data-ph="${ph}"]`);if(!sec)return;
  const hdr=document.querySelector('.top'),tabs=document.querySelector('.phase-tabs');
  const off=(hdr?hdr.getBoundingClientRect().height:0)+(tabs?tabs.getBoundingClientRect().height:0)+8;
  const top=sec.getBoundingClientRect().top;if(top>=off-2&&top<=window.innerHeight*0.5)return;
  const smooth=!(window.matchMedia&&window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  window.scrollTo({top:Math.max(0,top+window.scrollY-off),behavior:smooth?'smooth':'auto'});
}

function renderSetup(){
  return `<div class="wrap"><div class="center">
    <div><p class="label">První spuštění</p><h1>Založte účet správce</h1><p class="muted" style="margin-top:6px">Databáze je prázdná. Správce pak v úvodním nastavení zadá provozovatele, letadla s počátečním stavem z papírového deníku a uživatele. Posádky začnou zapisovat, až správce letadlo uvede do elektronického deníku.</p></div>
    <form id="setup-form" class="panel" data-keep novalidate>
      <div class="fgrid wide">
        <label class="fld"><span>Jméno</span><input type="text" id="su-name" autocomplete="off"></label>
        <label class="fld"><span>PIN (4–6 číslic)</span><input type="password" id="su-pin" inputmode="numeric" autocomplete="off"></label>
      </div>
      <p class="form-err" id="su-err" hidden></p>
      <div><button class="btn primary" type="submit">Založit účet</button></div>
    </form></div></div>`;
}

function renderLogin(users){
  const sel=UI.loginUser&&S.users[UI.loginUser];
  return `<div class="wrap"><div class="center">
    <div class="chips"><button class="btn" data-act="office-off">‹ Zpět</button></div>
    <div><p class="label">Kancelář</p><h1>Přihlášení uživatele</h1></div>
    <div class="user-grid">${users.sort((a,b)=>a.name.localeCompare(b.name)).map(x=>`<button class="user-btn ${UI.loginUser===x.userId?'sel':''}" data-act="pick-user" data-id="${esc(x.userId)}"><b>${esc(x.name)}</b><span>${x.roles.map(r=>ROLE[r]).join(' · ')}${x.licence?' · '+esc(x.licence):''}</span></button>`).join('')}</div>
    ${sel?`<form id="login-form" class="panel" data-keep novalidate>
      <label class="fld"><span>PIN – ${esc(sel.name)}</span><input type="password" id="lg-pin" inputmode="numeric" autocomplete="off" autofocus></label>
      <p class="form-err" id="lg-err" hidden></p>
      <div><button class="btn primary" type="submit">Přihlásit</button></div></form>`:''}
    ${testPins()}
    <div class="links">${langLink()}</div>
  </div></div>`;
}
const TEST_PINS={};
function testPins(){const r=Object.keys(TEST_PINS).filter(id=>S.users[id]&&S.users[id].active!==false);if(!r.length)return '';
  return `<div class="panel" style="gap:8px"><p class="label">Testovací PINy</p><div class="pick">${r.map(id=>`<div class="user-btn" style="cursor:default"><b>${esc(S.users[id].name)}</b><span>PIN <b class="mono" style="font-size:1.05rem;color:var(--ink)">${TEST_PINS[id]}</b></span></div>`).join('')}</div></div>`}
function bindControl(){return `<div class="inline"><select id="bind-sel" aria-label="Letadlo">${S.liveList.map(a=>`<option value="${esc(a.acId)}" ${a.acId===UI.acId?'selected':''}>${esc(a.reg)}</option>`).join('')}</select><button class="btn" data-act="bind">Režim posádky</button></div>`}

function renderApp(){
  const u=me();const ac=S.ac[UI.acId];
  {const ins=inspDraft(u);if(ins&&!ins.away&&S.ac[ins.acId]){UI.acId=ins.acId;return `<div class="wrap view">${viewInsp(ins,S.ac[ins.acId],u)}</div>`}}
  if(!ac){
    if(can.admin(u))return `<div class="wrap view">${UI.tab==='admin'?`<div class="chips"><button class="btn" data-act="tab" data-id="setup">‹ Úvodní nastavení</button></div>${viewAdmin(u)}`:viewSetup(u)}</div>`;
    return `<div class="wrap view"><div class="empty"><h2>Zatím žádné letadlo</h2><p>Deník se teprve nastavuje. Požádejte správce nebo CAMO o dokončení úvodního nastavení.</p></div></div>`;
  }
  const fleet=`<div class="wrap"><div class="fleet">${S.acList.map(a=>`
    <button class="ac-card ${a.acId===UI.acId?'sel':''}" data-act="pick-ac" data-id="${esc(a.acId)}" aria-pressed="${a.acId===UI.acId}">
      <div class="row"><span class="ac-reg">${esc(a.reg)}</span><span class="ann ${a.status}">${STATUS_LABEL[a.status]}</span></div>
      <div class="ac-meta"><span>${esc(a.type||'–')}</span><span>TTAF <b>${hm(a.air)}</b></span><span>Cykly <b>${a.cyc}</b></span></div>
      <div class="ac-meta"><span>Poslední přistání <b>${a.lastLeg?esc(a.lastLeg.to):'–'}</b></span>${a.deferred.length?`<span>Odklady <b>${a.deferred.length}</b></span>`:''}</div>
      ${a.pendingSec?`<div class="ac-meta"><span class="ann info">Security ${esc(a.pendingSec.from)} ${esc(a.pendingSec.time)}Z</span><span>${esc(a.pendingSec.name)}</span><span style="color:${S.out.has(a.pendingSec.ev)?'var(--caution)':'var(--ok)'}">${S.out.has(a.pendingSec.ev)?'čeká na síť':a.pendingSec.result==='FOUND'?'NÁLEZ':'připraveno k odletu'}</span></div>`:''}
      ${a.openLeg?`<div class="ac-meta"><span class="ann info">Let zahájen</span><span><b>${esc(a.openLeg.from)}→${esc(a.openLeg.to)}</b></span>${a.openLeg.sec?`<span>SEC <b>${esc(a.openLeg.sec.time)}Z</b></span>`:''}<span style="color:${S.out.has(a.openLeg.ev)?'var(--caution)':'var(--ok)'}">${S.out.has(a.openLeg.ev)?'čeká na síť':'odesláno'}</span></div>`:''}
    </button>`).join('')}</div>${statusNote(ac)}</div>`;

  const acts=[];
  if(!ac.isLive){acts.push(can.admin(u)?`<button class="btn primary" data-act="tab" data-id="setup">Dokončit úvodní nastavení ${esc(ac.reg)}</button>`:`<span class="muted">${esc(ac.reg)} zatím není uvedeno do elektronického deníku.</span>`)}
  else{
  if(can.leg(u)){
    if(ac.openLeg)acts.push(`<button class="btn primary" data-act="close-flight">${ICON.check}Uzavřít let ${esc(ac.openLeg.from)} → ${esc(ac.openLeg.to)}</button>`);
    else{acts.push(`<button class="btn primary" data-act="start-flight">${ICON.plus}Začít let</button>`);if(has(u,'camo'))acts.push(`<button class="btn" data-act="leg-form">Zapsat let ručně (z papíru)</button>`)}
  }
  // an unfinished inspection has its own line with Pokračovat / Zahodit (inspAwayNote) – not a second button here
  if(can.svc(u)){if(!inspAwayNote(u))acts.push(`<button class="btn ${can.leg(u)?'':'primary'}" data-act="insp-start">${ICON.clip}${inspDraft(u)?'Pokračovat v prohlídce':'Provést prohlídku'}</button>`)}
  else if(can.daily(u)&&has(u,'mech'))acts.push(`<button class="btn" data-act="daily-form">${ICON.clip}Prohlídka</button>`);
  acts.push(`<button class="btn" data-act="defect-form">${ICON.alert}Zapsat závadu</button>`);
  if(can.crs(u))acts.push(`<button class="btn" data-act="crs-form">${ICON.check}Uvolnit do provozu (CRS)</button>`);else if(can.prepCrs(u))acts.push(`<button class="btn" data-act="crs-form">${ICON.check}Připravit uvolnění (CRS)</button>`);
  if(has(u,'mech')||has(u,'camo')||has(u,'crew'))acts.push(`<button class="btn" data-act="oil-form">Doplnění oleje</button>`);
  if(can.ground(u)&&!ac.grounded)acts.push(`<button class="btn danger" data-act="ground-form">${ICON.stop}Uzemnit</button>`);
  }

  const nOpen=ac.open.length,nDef=ac.deferred.length;
  const tabs=[['log','Technický deník'],['ofp','OFP'],['defects','Závady',nOpen+nDef,nOpen?'warn':nDef?'caution':''],['crs','Uvolnění'],['reports','Výkazy'],['search','Hledat'],['audit','Audit']];
  // inspections before / after flight: their own overview (not under releases) – for CAMO, maintenance and the office
  if(u&&u.roles&&u.roles.some(r=>r!=='crew'&&r!=='cabin'))tabs.splice(tabs.findIndex(t=>t[0]==='reports'),0,['insp','Prohlídky']);
  // a mechanic (no other role) has nothing to do with the OFP
  if(u&&u.roles&&!u.roles.some(r=>r!=='mech'))tabs.splice(tabs.findIndex(t=>t[0]==='ofp'),1);
  if(can.admin(u)){if(!setupState().done)tabs.unshift(['setup','Úvodní nastavení']);tabs.push(['admin','Správa'])}
  if(S.cfg.ftlBy!=='none'&&(can.ftlAll(u)||has(u,'crew')))tabs.splice(tabs.findIndex(t=>t[0]==='reports')+1,0,['ftl',can.ftlAll(u)?'Doba služby':'Moje služba']);
  if(canDel(u))tabs.push(['testdel','Mazání (test)','!','warn']);
  if(!ac.isLive&&['log','ofp','crs'].includes(UI.tab))UI.tab=can.admin(u)?'setup':'defects';
  if(!tabs.some(t=>t[0]===UI.tab))UI.tab='log';
  const tabHtml=`<div class="wrap"><div class="actions">${acts.join('')}</div>${inspAwayNote(u)}${oilPendingNote(ac.acId)}${prepNote(ac.acId)}${svcFlagsNote(ac.acId,u)}<nav class="tabs" role="tablist">${tabs.map(t=>`<button class="tab ${UI.tab===t[0]?'on':''}" role="tab" aria-selected="${UI.tab===t[0]}" data-act="tab" data-id="${t[0]}">${t[1]}${t[2]?`<span class="cnt ${t[3]||''}">${t[2]}</span>`:''}</button>`).join('')}</nav></div>`;
  let view='';
  switch(UI.tab){
    case 'log':view=viewLog(ac,u);break;
    case 'defects':view=viewDefects(ac,u);break;
    case 'crs':view=viewCrs(ac,u);break;
    case 'reports':view=viewReports(ac);break;
    case 'insp':view=viewInspections(ac);break;
    case 'search':view=viewSearch(ac);break;
    case 'ofp':{const o=UI.ofpId&&ofpOf(UI.ofpId);view=o&&o.acId===ac.acId?`<div class="chips"><button class="btn" data-act="ofp-back">‹ Seznam OFP</button></div>${viewOfp(o,u)}`:viewOfpList(ac);break}
    case 'audit':view=viewAudit(ac);break;
    case 'admin':view=viewAdmin(u);break;
    case 'testdel':view=viewTestDel(ac,u);break;
    case 'ftl':view=viewFtl(u);break;
    case 'setup':view=viewSetup(u);break;
  }
  return fleet+tabHtml+`<div class="wrap view">${view}</div>`;
}

function statusNote(ac){
  if(ac.status==='ok')return '';
  const r=[];
  if(ac.grounded)r.push(`Uzemněno ${fmtTs(ac.grounded.at)} – ${esc(ac.grounded.name)}: ${esc(ac.grounded.reason)}`);
  ac.open.forEach(d=>r.push(`Otevřená závada ${esc(d.no)}: ${esc(d.text)}`));
  ac.overdue.forEach(d=>r.push(`Prošlý odklad ${esc(d.no)} (MEL ${esc(d.deferral.melItem)}, do ${fmtDate(d.deferral.due)})`));
  if(ac.status==='caution')ac.deferred.forEach(d=>r.push(`Odklad ${esc(d.no)} – MEL ${esc(d.deferral.melItem)} kat. ${d.deferral.cat}, platí do ${fmtDate(d.deferral.due)}`));
  return `<div class="status-note ${ac.status}"><b>${esc(ac.reg)}: ${STATUS_LABEL[ac.status]}</b><ul>${r.map(x=>`<li>${x}</li>`).join('')}</ul></div>`;
}

/* --- log view --- */
/* --- ATL pages: current page and the calendar to pick one --- */
const DOW={cs:['ne','po','út','st','čt','pá','so'],en:['Sun','Mon','Tue','Wed','Thu','Fri','Sat']};
const curLang=()=>self.ETL_I18N&&ETL_I18N.lang==='en'?'en':'cs';
const isoDow=iso=>new Date(iso+'T12:00:00Z').getUTCDay();
// weekday in the reader's language, written directly (a two-letter word like "ne" must not go through the translator)
function pgDay(iso){return `<span data-notr>${DOW[curLang()][isoDow(iso)]}</span> ${fmtDate(iso)}`}
function legsN(n){return n+' '+(n===1?'let':n<5?'lety':'letů')}
function monthName(ym){const [y,m]=ym.split('-').map(Number);try{const t=new Date(Date.UTC(y,m-1,15)).toLocaleDateString(curLang()==='en'?'en-GB':'cs-CZ',{month:'long',year:'numeric',timeZone:'UTC'});return t.charAt(0).toUpperCase()+t.slice(1)}catch(e){return m+'/'+y}}
const ymAdd=(ym,d)=>{let [y,m]=ym.split('-').map(Number);m+=d;while(m<1){m+=12;y--}while(m>12){m-=12;y++}return y+'-'+String(m).padStart(2,'0')};
function pgRoute(p){const ls=p.legs.filter(l=>!l.void&&l.from);if(!ls.length)return '';const r=[ls[0].from];for(const l of ls){if(r[r.length-1]!==l.from)r.push(l.from);if(l.to)r.push(l.to)}return r.join(' – ')}
function openPageCal(acId,ym){
  const ac=S.ac[acId];if(!ac||!ac.pages.length)return;
  const cur=ac.pages.find(p=>p.key===UI.page)||ac.pages[ac.pages.length-1];
  const byDay={};for(const p of ac.pages)(byDay[p.date]=byDay[p.date]||[]).push(p);
  const months=[...new Set(ac.pages.map(p=>p.date.slice(0,7)))].sort();
  const first=months[0],last=months[months.length-1];
  ym=ym||cur.date.slice(0,7);if(ym<first)ym=first;if(ym>last)ym=last;
  const [y,m]=ym.split('-').map(Number);const days=new Date(Date.UTC(y,m,0)).getUTCDate();
  const lead=(isoDow(ym+'-01')+6)%7;   // Monday first
  const today=todayISO();const L=curLang();
  const head=[1,2,3,4,5,6,0].map(d=>`<span class="pcal-dow" data-notr>${DOW[L][d]}</span>`).join('');
  let cells='';for(let k=0;k<lead;k++)cells+='<span class="pcal-pad"></span>';
  for(let d=1;d<=days;d++){const iso=ym+'-'+String(d).padStart(2,'0');const ps=byDay[iso];
    const cls=['pcal-d',iso===today?'today':'',ps&&ps.includes(cur)?'sel':''].filter(Boolean).join(' ');
    if(!ps){cells+=`<span class="${cls} none">${d}</span>`;continue}
    const n=ps.reduce((a,p)=>a+p.legs.length,0);
    cells+=`<button type="button" class="${cls} has" data-act="pcal-day" data-id="${esc(acId)}|${iso}" aria-label="${fmtDate(iso)} – ${legsN(n)}"><b>${d}</b><small>${n}×</small></button>`}
  const list=ac.pages.filter(p=>p.date.slice(0,7)===ym).slice().reverse().map(p=>`<button type="button" class="pcal-row${p===cur?' sel':''}" data-act="pcal-go" data-id="${esc(p.key)}"><b class="mono">${esc(p.no)}${p.paperNo?' <small>(papír)</small>':''}</b><span>${pgDay(p.date)}</span><span>${legsN(p.legs.length)}</span><span class="mono muted pcal-rt">${esc(pgRoute(p))}</span>${p.pending?'<span class="ann caution">neodesláno</span>':''}</button>`).join('');
  const msel=months.slice().reverse().map(x=>{const c=ac.pages.filter(p=>p.date.slice(0,7)===x).length;return `<option value="${x}" ${x===ym?'selected':''}>${esc(monthName(x))} · ${c} ${L==="en"?(c===1?"page":"pages"):"str."}</option>`}).join('');
  const lastPg=ac.pages[ac.pages.length-1];
  openSheet(`Stránky ATL – ${ac.reg}`,`<div class="pcal-nav"><button type="button" class="btn sm" data-act="pcal-m" data-id="${esc(acId)}|${ymAdd(ym,-1)}" ${ym<=first?'disabled':''} aria-label="Předchozí měsíc">‹</button>
      <select id="pcal-msel" data-id="${esc(acId)}" aria-label="Měsíc" data-notr>${msel}</select>
      <button type="button" class="btn sm" data-act="pcal-m" data-id="${esc(acId)}|${ymAdd(ym,1)}" ${ym>=last?'disabled':''} aria-label="Další měsíc">›</button></div>
    <div class="pcal">${head}${cells}</div>
    <p class="muted pcal-hint">Zvýrazněné dny mají lety (číslo = počet letů). Klepněte na den nebo na stránku v seznamu.</p>
    <div class="pcal-list">${list}</div>
    ${lastPg!==cur?`<p><button type="button" class="btn sm" data-act="pcal-go" data-id="${esc(lastPg.key)}">Nejnovější stránka ${esc(lastPg.no)}</button></p>`:''}`,{focus:false});
}
function pageGo(key){UI.page=key;closeSheet();render();window.scrollTo(0,0)}
function viewLog(ac,u){
  if(!ac.pages.length)return `<div class="empty"><h2>Deník je prázdný</h2><p>První stránka dostane číslo <span class="mono">${S.cfg.pageFmt==='date'?esc(String(ac.reg).split('-').pop())+'-'+todayISO().slice(2).replace(/-/g,''):esc(ac.startPage)}</span>. Počáteční stav: TTAF ${hm(ac.openAir)}, ${ac.openCyc} cyklů.</p>${can.leg(u)?`<button class="btn primary" data-act="start-flight">${ICON.plus}Začít let</button>`:''}</div>`;
  let pg=ac.pages.find(p=>p.key===UI.page);if(!pg)pg=ac.pages[ac.pages.length-1];
  const i=ac.pages.indexOf(pg);
  const pager=`<div class="pager"><button class="btn sm pg-step" data-act="page" data-id="${i>0?esc(ac.pages[i-1].key):''}" ${i>0?'':'disabled'} aria-label="Předchozí stránka">‹<span class="pg-word"> Předchozí</span></button>
    <button type="button" class="pg-cur" data-act="page-cal" data-id="${esc(ac.acId)}" aria-label="Vybrat stránku v kalendáři"><span class="pg-ic">${ICON.cal}</span><span class="pg-txt"><b class="mono">${esc(pg.no)}${pg.paperNo?' <small>(papír)</small>':''}</b><span>${pgDay(pg.date)} · ${legsN(pg.legs.length)}${pg.pending?' · <span class="ann caution">neodesláno</span>':''}</span></span><span class="pg-pos muted">${i+1} / ${ac.pages.length}</span></button>
    <button class="btn sm pg-step" data-act="page" data-id="${i<ac.pages.length-1?esc(ac.pages[i+1].key):''}" ${i<ac.pages.length-1?'':'disabled'} aria-label="Další stránka"><span class="pg-word">Další </span>›</button></div>`;
  const rows=pg.legs.map(l=>{
    const flags=[];
    if(S.out.has(l.ev))flags.push('<span class="ann caution">neodesláno</span>');
    else if(l.state==='open')flags.push('<span class="ann ok">na serveru</span>');
    if(l.history.length)flags.push(`<span class="ann info">opraveno ×${l.history.length}</span>`);
    if(l.paper)flags.push('<span class="ann mute">z papíru '+esc(l.paper.page||'')+'</span>');
    if(l.dup&&!l.void)flags.push('<span class="ann warn">možná duplicita</span>');
    if(l.void)flags.push('<span class="ann mute">zneplatněno</span>');
    if(l.plannedTo)flags.push(`<span class="ann warn">DIVERT · plán ${esc(l.plannedTo)}</span>`);
    if(l.split)flags.push(`<span class="ann info">SPLIT DUTY ›</span>`);
    // defects on this flight: open / deferred by their number; a rectified one by its work order / release number (WO)
    for(const d of ac.defects.filter(x=>x.pageLeg===l.legId))flags.push(d.status==='closed'?`<span class="ann ok" title="${esc(d.no)}">CRS ${d.rect&&d.rect.wo?esc(/^WO/i.test(d.rect.wo)?d.rect.wo:'WO '+d.rect.wo):'✓'}</span>`:`<span class="ann ${d.status==='open'?'warn':'caution'}">${esc(d.no)} ${d.status==='open'?'otevřená':'odložená'}</span>`);
    const pic=S.users[l.pic],sic=S.users[l.sic];
    const gap=l.gap?`<tr class="gaprow"><td colspan="17">Přerušený řetězec: předchozí let přistál v <b class="mono">${esc(l.gap)}</b>, tento odlétá z <b class="mono">${esc(l.from)}</b>. Chybí zápis, nebo jde o přelet mimo deník?</td></tr>`:'';
    const op=l.state==='open'&&!l.void;
    return gap+`<tr class="${l.void?'void':''} ${S.out.has(l.ev)?'pending':''} ${op?'openrow':''}">
      <td class="mono c-idx">${l.idx}</td><td class="c-fno">${l.fno?`<b class="mono">${esc(l.fno)}</b>`:''}<span class="fno-kind">${l.fno?' · ':''}${esc(KIND[l.kind]||l.kind||'')}</span></td><td class="mono c-from">${esc(l.from)}</td><td class="mono c-to">${esc(l.to)}</td>
      <td class="mono c-t" data-l="Off-blk">${dash(l.out)}</td><td class="mono c-t" data-l="Vzlet">${dash(l.off)}</td><td class="mono c-t" data-l="Přist.">${dash(l.on)}</td><td class="mono c-t" data-l="On-blk">${dash(l.in)}</td>
      <td class="mono c-t" data-l="Let">${l.state==='open'?'–':hm(l.air)}</td><td class="mono c-t" data-l="Blok">${l.state==='open'?'–':hm(l.block)}</td><td class="mono c-t" data-l="Ldg">${l.state==='open'?'–':esc(l.ldg)}</td><td class="mono c-t" data-l="APP" style="white-space:nowrap">${l.state==='open'?'–':dash(l.app)}</td><td class="mono c-w" data-l="Palivo" style="font-size:.84rem;white-space:nowrap">${l.fuelBlk!=null&&l.fuelBlk!==''?`+${fmtN(l.fuelUp)} L<br>odl. ${fmtN(l.fuelBlk)}${l.fuelMin?` <span class="muted">(min ${fmtN(l.fuelMin)})</span>`:''}${l.fuelRem!=null&&l.fuelRem!==''?`<br>přist. ${fmtN(l.fuelRem)} · sp. ${fmtN(l.fuelBurn)}`:''}${parseOil(l.oil)?`<br>olej ${esc(l.oil)} l`:''}`:'–'}</td>
      <td class="c-w c-kind" data-l="Druh">${esc(KIND[l.kind]||l.kind||'')}</td>
      <td class="sig c-w" data-l="PIC / SIC">${esc(pic?pic.name:'–')}${l.pf&&l.pf===l.pic?' <span class="ann info" style="font-size:.62rem;padding:0 4px">PF</span>':''}<small>SIC ${sic?esc(sic.name):l.sicTxt?esc(l.sicTxt)+' <span class="ann caution" style="font-size:.6rem;padding:0 4px">ověřit</span>':'–'}${(l.pf&&l.sic&&l.pf===l.sic)||l.pf==='ext'?' · PF':''}</small></td>
      <td class="sig c-w" data-l="Podpis">${l.state==='open'?'<span class="ann info">Probíhá</span>':`${esc(l.signed.name)}<small>${fmtTs(l.signed.at)}</small>`}${l.sec?`<small>SEC ${esc(l.sec.time)}Z · ${esc(l.sec.byName||'')}</small>`:''}${flags.length?`<div class="flags">${flags.join('')}</div>`:''}</td>
      <td class="keep"><div class="keep-in">${op?`<button class="btn sm primary" data-act="complete-leg" data-id="${esc(l.legId)}">Uzavřít let</button>`:''}<button class="btn sm" data-act="leg-detail" data-id="${esc(l.legId)}">Detail</button>${crsOf(l).map(c=>`<span class="ann ok" title="${esc(c.name)} ${fmtTs(c.at)}">CRS ✓</span>`).join('')}${rectOf(l).map(d=>`<span class="ann ok" title="${esc(d.no)} · ${esc(d.rect.name)} ${fmtTs(d.rect.at)}">CRS ✓</span>`).join('')}</div></td></tr>`;
  }).join('');
  const dailies=S.daily[ac.acId+'|'+pg.date]||[];
  const pageDefs=ac.defects.filter(d=>pg.legs.some(l=>l.legId===d.pageLeg||(d.rect&&d.rect.atLeg===l.legId)));
  const addBtn=can.leg(u)&&ac.isLive&&!ac.archived&&!ac.openLeg?`<button class="btn primary" data-act="log-add">${ICON.plus}Přidat let</button>`:'';
  return `${unfinishedBlock(ac,true)}<div class="panel-head">${pager}<span class="log-side"><span class="muted log-rule">Stránka = letadlo + den, max. ${PER_PAGE} letů</span>${addBtn}</span></div>
  <article class="atl-page">
    <header class="atl-head">
      <div class="kv"><span class="label">Registrace</span><b>${esc(ac.reg)}</b></div>
      <div class="kv"><span class="label">Typ</span><b>${esc(ac.type||'–')}</b></div>
      <div class="kv"><span class="label">Výr. číslo</span><b>${esc(ac.msn||'–')}</b></div>
      <div class="kv"><span class="label">Datum (UTC)</span><b>${fmtDate(pg.date)}</b></div>
      <div class="pg"><span class="label">Stránka</span><b>${pg.no}</b>${pg.paperNo?'<span class="ann mute">přepis z papíru</span>':''}${pg.pending?'<span class="ann caution">čeká na sync</span>':''}</div>
    </header>
    <div class="scroll-x atl-x"><table class="atl">
      <thead><tr><th>#</th><th>Č. letu</th><th>Odkud</th><th>Kam</th><th>Off-blk</th><th>Vzlet</th><th>Přist.</th><th>On-blk</th><th>Let</th><th>Blok</th><th>Ldg</th><th>APP</th><th>Palivo</th><th>Druh</th><th>PIC / SIC</th><th>Podpis</th><th></th></tr></thead>
      <tbody>${rows}</tbody></table></div>
    <div class="totals">
      <div class="h"></div><div class="h">Drak – let</div><div class="h">Blok</div><div class="h">Cykly</div>
      <div class="label" style="align-self:center"><span class="l-long">Převod z předchozí strany</span><span class="l-short">Převod</span></div><div class="v">${hm(pg.bfAir)}</div><div class="v">–</div><div class="v">${pg.bfCyc}</div>
      <div class="label" style="align-self:center"><span class="l-long">Tato stránka</span><span class="l-short">Tato str.</span></div><div class="v">${hm(pg.air)}</div><div class="v">${hm(pg.block)}</div><div class="v">${pg.ldg}</div>
      <div class="label" style="align-self:center"><span class="l-long">Celkem k přenosu</span><span class="l-short">Celkem</span></div><div class="v strong">${hm(pg.cfAir)}</div><div class="v">–</div><div class="v strong">${pg.cfCyc}</div>
    </div>
    <section class="sheet-sec"><span class="label">Prohlídky ${fmtDate(pg.date)}</span>
      ${dailies.length?`<div class="list">${dailies.map(d=>`<div class="line-item${d.insId?' tap" data-act="svc-detail" data-id="'+esc(d.insId)+'" role="button" tabindex="0':''}"><span class="ann ${d.insId&&svcOpenFlags(d).length?'caution':'ok'}">${esc(DLAB(d.kind))}${preSecLeg(ac,d)?' + security search':''}</span><span>${esc(d.name)}</span><span class="mono muted">${d.time||preSecLeg(ac,d)?fmtDate(d.date)+' '+esc(dailyHM(ac,d))+'Z':fmtTs(d.at)}</span>${d.tyres?`<span class="muted">Pneu N/L/P ${esc(d.tyres)} psi</span>`:''}${d.oil?`<span class="muted">Olej ${esc(d.oil)}</span>`:''}${d.brakes?'<span class="muted">Brzdy OK</span>':''}${d.notes?`<span>${esc(d.notes)}</span>`:''}</div>`).join('')}</div>`:`<p class="muted">Na tento den není podepsaná žádná prohlídka.</p>`}
    </section>
    ${(()=>{const cr=pg.legs.flatMap(l=>crsOf(l).map(c=>({at:c.at,html:`<div class="line-item tap" data-act="crs-detail" data-id="crs|${esc(c.crsId)}" role="button" tabindex="0"><span class="ann ok">CRS</span><span>po letu ${l.idx} ${esc(l.from)} → ${esc(l.to)}</span><span>${esc(crsTitle(c))}${c.wo?' · WO '+esc(c.wo):''} ${phBadge(c.photos)}</span><span class="muted">${esc(c.name)} · ${esc(c.licence||'')} · ${fmtTs(c.at)}</span></div>`})).concat(
      rectOf(l).map(d=>({at:d.rect.at,html:`<div class="line-item tap" data-act="crs-detail" data-id="rect|${esc(d.defId)}" role="button" tabindex="0"><span class="ann ok">CRS k závadě</span><span>po letu ${l.idx} ${esc(l.from)} → ${esc(l.to)}</span><span>${esc(d.no)} – ${esc(d.text)}${d.rect.wo?' · WO '+esc(d.rect.wo):''} ${phBadge(d.rect.photos)}</span><span class="muted">${esc(d.rect.name)} · ${esc(d.rect.licence||'')} · ${fmtTs(d.rect.at)}</span></div>`})))).sort((a,b)=>a.at<b.at?-1:1);
      return `<section class="sheet-sec"><span class="label">Uvolnění do provozu na této stránce</span>${cr.length?`<div class="list">${cr.map(x=>x.html).join('')}</div>`:'<p class="muted">Na této stránce zatím žádné CRS.</p>'}</section>`})()}
    <section class="sheet-sec"><span class="label">Závady a jejich odstranění</span>
      ${pageDefs.length?`<div class="scroll-x"><table class="plain defrect"><thead><tr><th>Let</th><th>Závada</th><th>Odstranění závady / odklad</th></tr></thead><tbody>${pageDefs.map(d=>defRectRow(d,pg)).join('')}</tbody></table></div>`:`<p class="muted">NIL – žádné závady.</p>`}
    </section>
  </article>`;
}

function defRectRow(d,pg){
  const l=pg.legs.find(x=>x.legId===d.pageLeg);const st=d.status;
  const where=l?(d.ground?`na zemi po letu ${l.idx}`:`${l.idx} · ${esc(l.from)}–${esc(l.to)}`):(d.pageRef?'ze str. '+esc(d.pageRef):d.src==='paper'?'z papíru':'mimo let');
  const rl=d.rect&&pg.legs.find(x=>x.legId===d.rect.atLeg);
  const df=d.deferral,r=d.rect;
  const defTxt=df?`<div class="${r?'muted':''}"><b>Odloženo dle MEL ${esc(df.melItem||'')} kat. ${esc(df.cat||'')}</b> – platí do ${fmtDate(df.due)}${df.procO||df.procM?` · ${df.procO?'(O)':''}${df.procM?' (M)':''} provedeno`:''}${df.rem?`<br>${esc(df.rem)}`:''}<br><small>${esc(df.name)} · ${fmtTs(df.at)}</small></div>`:'';
  const rectTxt=r?`<div><b>${esc(r.action)}</b> ${phBadge(r.photos)}<br><span class="mono">ATA ${esc(r.ata||'–')} · WO ${esc(r.wo||'–')}</span><br><small>CRS ${esc(r.name)} (${esc(r.licence||'–')}) · ${fmtTs(r.at)} · TTAF ${hm(r.acAir)} / ${esc(r.acCyc)} cyklů${rl?` · po letu ${rl.idx}`:d.rectRef?` · po letu str. ${esc(d.rectRef)}`:''}</small></div>`:'';
  const right=defTxt+rectTxt||`<span class="ann warn">Otevřená</span> <span class="muted">čeká na odstranění nebo odklad</span>`;
  return `<tr class="${st}"><td class="mono dr-where">${where}<br><span class="muted dr-no">${esc(d.no)}</span></td>
    <td class="dr-def" data-l="Závada">${esc(d.text)}<br><small class="muted">${d.ata?'ATA '+esc(d.ata)+' · ':''}${esc(d.reported.name)} · ${fmtTs(d.reported.at)}</small></td>
    <td class="dr-rect" data-l="Odstranění závady / odklad"><span class="ann ${st==='open'?'warn':st==='deferred'?'caution':'ok'}" style="margin-bottom:4px">${st==='open'?'Otevřená':st==='deferred'?'Odložená':'Odstraněná'}</span>${st==='open'?'<br><span class="muted">čeká na odstranění nebo odklad</span>':'<br>'+right}</td></tr>`;
}

/* --- defects view --- */
function defectCard(d,u,ac){
  const st=d.status;const lbl={open:'Otevřená',deferred:'Odložená',closed:'Uzavřená'}[st];
  let extra='';
  if(d.deferral){const left=d.deferral.due?daysBetween(todayISO(),d.deferral.due):null;
    extra+=`<div class="box"><b>MEL ${esc(d.deferral.melItem)} · kategorie ${esc(d.deferral.cat)}</b><span>Platí do ${fmtDate(d.deferral.due)}${left!=null?(left<0?` – <b style="color:var(--warn)">prošlé o ${-left} d</b>`:` – zbývá ${left} d`):''}</span><span class="muted">${[d.deferral.procO?'(O) provedeno':'',d.deferral.procM?'(M) provedeno':'',d.deferral.placard?'štítek INOP umístěn':''].filter(Boolean).join(' · ')}${d.deferral.rem?' · '+esc(d.deferral.rem):''}</span><span class="muted">Odložil ${esc(d.deferral.name)}, ${fmtTs(d.deferral.at)}</span></div>`}
  if(d.rect)extra+=`<div class="box"><b>Odstranění · ATA ${esc(d.rect.ata||'–')} · WO ${esc(d.rect.wo||'–')}</b><span>${esc(d.rect.action)}</span>${phThumbs(d.rect.photos,{small:true})}${d.rect.parts?`<span class="muted">Díly: ${esc(d.rect.parts)}</span>`:''}<span class="muted">CRS: ${esc(d.rect.name)} (${esc(d.rect.licence||'–')}) · ${fmtTs(d.rect.at)} · TTAF ${hm(d.rect.acAir)} / ${esc(d.rect.acCyc)} cyklů</span><span class="muted">${d.rectRef?'Přiřazeno k letu – str. '+esc(d.rectRef):'Nepřiřazeno k letu'}</span></div>`;
  const btns=[];
  if(st==='open'&&can.defer(u))btns.push(`<button class="btn sm" data-act="defer-form" data-id="${esc(d.defId)}">Odložit dle MEL</button>`);
  const pr=st!=='closed'?prepFor(d.defId):null;
  if(pr)extra+=`<div class="box prep"><b>Odstranění připraveno – čeká na podpis CRS</b><span>${esc(pr.action)}${pr.wo?' · WO '+esc(pr.wo):''}</span><span class="muted">Připravil ${esc(pr.who.name)} · ${fmtTs(pr.at)}</span></div>`;
  if(st!=='closed'&&pr&&can.crs(u))btns.push(`<button class="btn sm primary" data-act="prep-sign" data-id="${esc(pr.prepId)}">Zkontrolovat a podepsat CRS</button>`);
  else if(st!=='closed'&&!pr&&can.rectify(u))btns.push(`<button class="btn sm primary" data-act="rectify-form" data-id="${esc(d.defId)}">${can.crs(u)?'Odstranit a uvolnit (CRS)':'Odstranit – připravit k podpisu CRS'}</button>`);
  if(pr&&canDropPrep(u,pr))btns.push(`<button class="btn sm ghost" data-act="prep-drop" data-id="${esc(pr.prepId)}">Zrušit přípravu</button>`);
  btns.push(`<button class="btn sm ghost" data-act="defect-detail" data-id="${esc(d.defId)}">Historie</button>`);
  return `<div class="defect ${st}"><div class="stripe"></div><div class="body">
    <div class="top-row"><span class="mono">${esc(d.no)}</span><span class="ann ${st==='open'?'warn':st==='deferred'?'caution':'ok'}">${lbl}</span>${d.pageRef?`<span class="muted mono">${d.ground?'na zemi · ':''}str. ${esc(d.pageRef)}</span>`:d.src==='paper'?`<span class="ann mute">z papíru${d.paperPage?' str. '+esc(d.paperPage):''}</span>`:`<span class="muted">mimo let</span>`}${S.out.has(d.reported.ev)?'<span class="ann caution">neodesláno</span>':''}</div>
    <p class="txt">${esc(d.text)}</p>
    <p class="meta">Zapsal ${esc(d.reported.name)} · ${fmtTs(d.reported.at)}${d.ata?` · ATA ${esc(d.ata)}`:''}</p>
    ${extra}<div class="btns">${btns.join('')}</div></div></div>`;
}
function viewDefects(ac,u){
  const f=UI.defFilter;const all=[...ac.defects].reverse();
  const list=all.filter(d=>f==='all'||(f==='active'?d.status!=='closed':d.status===f));
  const chips=[['active','Aktivní'],['open','Otevřené'],['deferred','Odložené'],['closed','Uzavřené'],['all','Vše']];
  return `<div class="panel-head"><div class="chips">${chips.map(c=>`<button class="chip ${f===c[0]?'on':''}" data-act="def-filter" data-id="${c[0]}">${c[1]}</button>`).join('')}</div><button class="btn" data-act="defect-form">${ICON.alert}Zapsat závadu</button></div>
  ${list.length?`<div class="grid-list">${list.map(d=>defectCard(d,u,ac)).join('')}</div>`:`<div class="empty"><p>Žádné závady v tomto filtru.</p></div>`}`;
}

/* --- CRS view --- */
function viewCrs(ac,u){
  const items=[];
  S.crs.filter(c=>c.acId===ac.acId).forEach(c=>items.push({at:c.at,kind:'crs',c}));
  S.grounds.filter(g=>g.acId===ac.acId).forEach(g=>items.push({at:g.at,kind:'ground',c:g}));
  ac.defects.filter(d=>d.rect).forEach(d=>items.push({at:d.rect.at,kind:'rect',c:d}));
  items.sort((a,b)=>a.at<b.at?1:-1);
  const row=it=>{
    if(it.kind==='crs')return `<div class="defect closed tap" data-act="crs-detail" data-id="crs|${esc(it.c.crsId)}" role="button" tabindex="0"><div class="stripe"></div><div class="body"><div class="top-row">${delLink('crs:'+it.c.crsId,'Smazat',true)}<span class="ann ok">CRS</span><span class="mono">WO ${esc(it.c.wo||'–')}</span><span class="muted mono">${fmtTs(it.at)}</span>${phBadge(it.c.photos)}</div><p class="txt">${esc(crsTitle(it.c))}</p>${(()=>{const L=it.c.legId&&S.legs[it.c.legId];return L?`<p class="meta">Po letu ${esc(L.page)}/${L.idx} · ${fmtDate(L.date)} · ${esc(L.from)} → ${esc(L.to)}</p>`:'<p class="meta">Nepřiřazeno k letu</p>'})()}${it.c.wo?'<p class="meta">Rozsah a dílčí podpisy viz workpack '+esc(it.c.wo)+'</p>':''}<p class="meta">${esc(it.c.name)} · ${esc(it.c.licence||'–')} · ${esc(it.c.org||'')} · TTAF ${hm(it.c.acAir)} / ${esc(it.c.acCyc)} cyklů</p></div></div>`;
    if(it.kind==='ground')return `<div class="defect open tap" data-act="crs-detail" data-id="ground|${esc(it.c.ev)}" role="button" tabindex="0"><div class="stripe"></div><div class="body"><div class="top-row">${delLink('ev:'+it.c.ev,'Smazat',true)}<span class="ann warn">Uzemněno</span><span class="muted mono">${fmtTs(it.at)}</span></div><p class="txt">${esc(it.c.reason)}</p><p class="meta">${esc(it.c.name)}${it.c.wo?' · WO '+esc(it.c.wo):''}</p></div></div>`;
    return `<div class="defect closed tap" data-act="crs-detail" data-id="rect|${esc(it.c.defId)}" role="button" tabindex="0"><div class="stripe"></div><div class="body"><div class="top-row">${delLink('ev:'+it.c.rect.ev,'Smazat odstranění',true)}<span class="ann ok">CRS k závadě</span><span class="mono">${esc(it.c.no)}</span><span class="muted mono">${fmtTs(it.at)}</span>${phBadge(it.c.rect.photos)}</div><p class="txt">${esc(it.c.text)}</p><p class="meta">${esc(it.c.rect.action)} · ${esc(it.c.rect.name)} (${esc(it.c.rect.licence||'–')})</p>${(()=>{const L=it.c.rect.atLeg&&S.legs[it.c.rect.atLeg];return L?`<p class="meta">Po letu ${esc(L.page)}/${L.idx} · ${fmtDate(L.date)} · ${esc(L.from)} → ${esc(L.to)}</p>`:'<p class="meta">Nepřiřazeno k letu</p>'})()}</div></div>`;
  };
  return prepPanel(ac,u)+`<div class="panel"><div class="panel-head"><div><p class="label">Aktuální stav</p><h2>${esc(ac.reg)} · <span class="ann ${ac.status}">${STATUS_LABEL[ac.status]}</span></h2></div>${can.prepCrs(u)?`<button class="btn primary" data-act="crs-form">${ICON.check}${can.crs(u)?'Vydat CRS':'Připravit CRS'}</button>`:''}</div>
  <p class="muted">${ac.lastCrs?`Poslední samostatné CRS ${fmtTs(ac.lastCrs.at)} – ${esc(ac.lastCrs.name)}, WO ${esc(ac.lastCrs.wo||'–')}.`:'Zatím žádné samostatné CRS.'} Otevřené závady se uzavírají přes „Odstranit a uvolnit“ v záložce Závady, uzemnění ruší vydání CRS.</p></div>
  ${items.length?`<div class="grid-list">${items.map(row).join('')}</div>`:`<div class="empty"><p>Zatím žádná uvolnění ani uzemnění.</p></div>`}`;
}

/* --- reports --- */
function monthly(ac){
  const m={};
  for(const l of ac.legs){if(l.void||l.state==='open')continue;const k=l.date.slice(0,7);const r=m[k]=m[k]||{k,legs:0,air:0,block:0,ldg:0,ttaf:0,tcyc:0};r.legs++;r.air+=l.air;r.block+=l.block;r.ldg+=(+l.ldg||0);r.ttaf=l.ttaf;r.tcyc=l.tcyc}
  return Object.values(m).sort((a,b)=>a.k<b.k?1:-1);
}
function viewReports(ac){
  const rows=monthly(ac);
  return `<div class="panel"><div class="panel-head"><div><p class="label">Měsíční výkaz hodin a cyklů</p><h2>${esc(ac.reg)}</h2></div><div class="chips"><button class="btn sm" data-act="export-month">Export CSV výkazu</button><button class="btn sm" data-act="export-legs">Export CSV letů</button></div></div>
  ${rows.length?`<div class="scroll-x"><table class="plain"><thead><tr><th>Měsíc</th><th class="r">Lety</th><th class="r">Let (drak)</th><th class="r">Blok</th><th class="r">Přistání</th><th class="r">TTAF na konci</th><th class="r">Cykly na konci</th></tr></thead><tbody>${rows.map(r=>`<tr><td class="mono">${r.k.slice(5)}/${r.k.slice(0,4)}</td><td class="r mono">${r.legs}</td><td class="r mono">${hm(r.air)}</td><td class="r mono">${hm(r.block)}</td><td class="r mono">${r.ldg}</td><td class="r mono">${hm(r.ttaf)}</td><td class="r mono">${r.tcyc}</td></tr>`).join('')}</tbody></table></div>`:'<p class="muted">Zatím žádné lety.</p>'}
  <p class="muted">Tohle je podklad, který dnes CAMO ručně přepisuje z papírových stránek. Zneplatněné lety se nepočítají. Spotřeba oleje a opotřebení jsou v záložce Prohlídky.</p></div>`;
}


/* --- duty time (FTL), computed from the flights in the ATL (ftl.js) --- */
if(!self.ETL_FTL)self.ETL_FTL={compute:()=>({duties:[],now:{d7:0,d14:0,d28:0,b28:0,bYear:0,b12m:0},peak:{},legs:0}),tzOf:()=>null,parseOverrides:()=>({}),legTimes:()=>null};
let FTLC={s:null,m:{}};
const LIMH={d7:60,d14:110,d28:190,b28:100,bYear:900,b12m:1000};
const FTL_LIM=[['d7','Služba 7 dní'],['d14','Služba 14 dní'],['d28','Služba 28 dní'],['b28','Let 28 dní'],['bYear','Let – kalendářní rok'],['b12m','Let – 12 měsíců']];
const FTL_FLAG={overlap:'lety se překrývají',fdp:'FDP překročena',rest:'kratší než min. odpočinek',split:'split neplatí (přerušení < 3 h)',cum:'překročen kumulativní limit'};
const FTL_TAG={early:'časný nástup',late:'pozdní konec',night:'noční služba'};
function ftlOpts(x){const c=S.cfg;const tzOver=ETL_FTL.parseOverrides(c.tzOver);const bases=(c.bases||[]).length?c.bases:['LKPR'];const hb=x&&x.homeBase&&bases.includes(x.homeBase)?x.homeBase:null;
  return {homeTz:ETL_FTL.tzOf(hb||bases[0],tzOver)||'Europe/Prague',homeBases:hb?[hb]:bases,reportBase:+(c.reportMin??60),reportAway:+(c.reportMinAway??c.reportMin??60),post:+(c.postMin??30),prePost:+(c.splitPrePost??30),splitAllowed:!!c.splitDuty,tzOver,now:Date.now()}}
function ftlLegs(id){return Object.values(S.legs).filter(l=>!l.void&&l.state==='closed'&&(l.pic===id||l.sic===id||l.ca===id)).map(l=>({legId:l.legId,date:l.date,out:l.out,off:l.off,on:l.on,in:l.in,rep:l.rep||null,from:l.from,to:l.to,split:l.split||null,fno:l.fno,reg:(S.ac[l.acId]||{}).reg||'',role:l.pic===id?'PIC':l.sic===id?'SIC':'CA'}))}
function ftlOf(id){if(FTLC.s!==S)FTLC={s:S,m:{}};if(!FTLC.m[id])FTLC.m[id]=ETL_FTL.compute(ftlLegs(id),ftlOpts(S.users[id]));return FTLC.m[id]}
function ftlPeople(){const ids=new Set();Object.values(S.users).forEach(x=>{if(x.active!==false&&(has(x,'crew')||has(x,'cabin')))ids.add(x.userId)});
  Object.values(S.legs).forEach(l=>{if(!l.void)[l.pic,l.sic,l.ca].forEach(i=>{if(i&&S.users[i])ids.add(i)})});return [...ids].map(i=>S.users[i]).sort((a,b)=>a.name.localeCompare(b.name))}
function limCls(v,lim){return v>lim*60?'warn':v>=lim*60*0.9?'caution':'ok'}
const hmUtc=ms=>new Date(ms).toISOString().slice(11,16);
function ftlBanner(){return `<div class="warnline caution">Počítáno jen z letů zapsaných v ATL podle ORO.FTL / CS FTL.1${S.cfg.omRef?' ('+esc(S.cfg.omRef)+')':''}. <b>Služby bez letu</b> (pohotovost, přelet jako cestující, simulátor, výcvik, kancelář) tu nejsou – skutečná doba služby může být vyšší; lety před uvedením letadla do e-deníku chybí. Nehlídá se prodloužení FDP, odpočinek během letu, zkrácený ani týdenní odpočinek.</div>`}
function viewFtl(u){
  if(!can.ftlAll(u))return viewFtlPerson(u.id,u);
  if(UI.ftlUser&&S.users[UI.ftlUser])return `<div class="chips"><button class="btn" data-act="ftl-user" data-id="">‹ Všechny posádky</button></div>`+viewFtlPerson(UI.ftlUser,u);
  const now=Date.now();
  const rows=ftlPeople().map(x=>{const r=ftlOf(x.userId);const last=r.duties[r.duties.length-1];const nf=r.duties.filter(d=>d.endMs>now-28*864e5&&d.flags.length).length;
    const since=last?Math.max(0,Math.round((now-last.endMs)/6e4)):null;
    return `<tr class="tap" data-act="ftl-user" data-id="${esc(x.userId)}" role="button" tabindex="0"><td><b>${esc(x.name)}</b><br><span class="muted" style="font-size:.84rem">${x.roles.filter(r=>r==='crew'||r==='cabin').map(r=>ROLE[r]).join(', ')}</span></td>
      <td>${last?`${fmtDate(last.dateLocal)} · <span class="mono">${esc(last.route)}</span><br><span class="mono" style="font-size:.86rem">FDP ${hm(last.fdp)} / ${hm(last.maxFdp)}</span>`:'<span class="muted">zatím bez letů</span>'}</td>
      <td class="mono">${since==null?'–':since>24*60?`<span title="${hm(since)}">&gt;24h</span>`:hm(since)}</td>
      ${Object.keys(LIMH).map(k=>`<td class="r mono"><span class="ftl-v ${limCls(r.now[k],LIMH[k])}">${hm(r.now[k])}</span></td>`).join('')}
      <td>${nf?`<span class="ann warn">${nf}× nález</span>`:r.duties.length?'<span class="ann ok">v limitu</span>':''}</td></tr>`}).join('');
  return `<div class="panel"><div class="panel-head"><div><p class="label">Doba letu a služby · ${esc(FTL_RULES[S.cfg.ftlRules]||'')}</p><h2>Posádky</h2></div><button class="btn sm" data-act="ftl-export">Export CSV (pro Fl3xx)</button></div>
    ${ftlBanner()}
    <div class="scroll-x"><table class="plain ftl-tab"><thead><tr><th>Jméno</th><th>Poslední služba</th><th>Od konce služby</th><th class="r">Služba 7 d<br><small>max 60 h</small></th><th class="r">14 d<br><small>110 h</small></th><th class="r">28 d<br><small>190 h</small></th><th class="r">Let 28 d<br><small>100 h</small></th><th class="r">Rok<br><small>900 h</small></th><th class="r">12 měs.<br><small>1000 h</small></th><th>Posl. 28 dní</th></tr></thead>
    <tbody>${rows||'<tr><td colspan="10" class="muted">Zatím žádné posádky.</td></tr>'}</tbody></table></div>
    <p class="muted" style="font-size:.86rem">Řádek otevře služby posádky. Zelená = v limitu, oranžová = nad 90 % limitu, červená = překročeno.</p></div>`;
}
function viewFtlPerson(id,u){
  const x=S.users[id];if(!x)return '';const r=ftlOf(id);const per=UI.ftlPer||'28';const own=u&&u.id===id;
  const from=per==='all'?0:Date.now()-(+per)*864e5;const list=r.duties.filter(d=>d.endMs>=from).slice().reverse();
  const tiles=FTL_LIM.map(([k,l])=>{const lim=LIMH[k],v=r.now[k],pk=r.peak[k];const pct=Math.min(100,Math.round(v/(lim*60)*100));
    return `<div class="ftl-tile ${limCls(v,lim)}"><span class="label">${l}</span><b class="mono">${hm(v)}</b><span class="muted" style="font-size:.84rem">limit ${lim} h</span><div class="bar"><i style="width:${pct}%"></i></div>${pk&&pk.t&&pk.v>v?`<span class="muted" style="font-size:.78rem">nejvíc ${hm(pk.v)} · ${fmtTs(new Date(pk.t).toISOString())}</span>`:''}</div>`}).join('');
  const row=d=>{const fc=d.flags.includes('fdp')?'warn':d.fdp>=d.maxFdp*0.95?'caution':'';
    const chips=[...d.tags.map(t=>`<span class="ann info">${FTL_TAG[t]}</span>`),...d.flags.map(f=>`<span class="ann warn">${FTL_FLAG[f]}</span>`),d.split&&d.split.valid?`<span class="ann ok">split ${hm(d.split.brk)}${SPLIT_ACC[d.split.acc]?' · '+SPLIT_ACC[d.split.acc]:''}</span>`:'',d.accl&&d.accl!=='A'?`<span class="ann caution">aklimatizace ${d.accl}</span>`:''].filter(Boolean).join(' ');
    return `<tr class="${d.flags.length?'bad':''}"><td class="mono">${fmtDate(d.dateLocal)}</td><td class="mono">${d.reportLocal} <span class="muted">/ ${hmUtc(d.reportMs)}Z</span></td><td>${d.sectors} · <span class="mono">${esc(d.route)}</span></td>
      <td class="r mono"><span class="ftl-v ${fc}">${hm(d.fdp)}</span> / ${hm(d.maxFdp)}${d.ext?`<br><small class="muted">vč. split +${hm(d.ext)}</small>`:''}</td><td class="r mono">${hm(d.duty)}</td><td class="r mono">${hm(d.block)}</td>
      <td class="r mono">${d.restBefore?`${hm(d.restBefore.min)} / ${hm(d.restBefore.req)}`:'–'}</td><td class="r mono">${d.wocl?hm(d.wocl):'–'}</td>
      <td>${chips}${d.notes.length?`<div class="muted" style="font-size:.82rem;margin-top:2px">${d.notes.map(esc).join('<br>')}</div>`:''}</td></tr>`};
  return `<div class="panel"><div class="panel-head"><div><p class="label">${own?'Moje doba letu a služby':'Doba letu a služby'} · ${esc(FTL_RULES[S.cfg.ftlRules]||'')}</p><h2>${esc(x.name)}</h2></div>${can.ftlAll(u)?'<button class="btn sm" data-act="ftl-export">Export CSV</button>':''}</div>
    ${ftlBanner()}<div class="ftl-tiles">${tiles}</div></div>
    <div class="panel"><div class="panel-head"><p class="label">Služby · nejnovější nahoře</p><div class="seg">${[['28','28 dní'],['90','90 dní'],['all','Vše']].map(([k,l])=>`<button type="button" class="${per===k?'on':''}" data-act="ftl-per" data-id="${k}">${l}</button>`).join('')}</div></div>
    ${list.length?`<div class="scroll-x"><table class="plain ftl-duties"><thead><tr><th>Datum</th><th>Nástup<br><small>místní / UTC</small></th><th>Úseky</th><th class="r">FDP / max</th><th class="r">Služba</th><th class="r">Blok</th><th class="r">Odpočinek před<br><small>skut. / min.</small></th><th class="r">WOCL</th><th>Poznámky</th></tr></thead><tbody>${list.map(row).join('')}</tbody></table></div>`:'<p class="muted">V tomto období žádné lety.</p>'}
    <p class="muted" style="font-size:.84rem">Nástup = off-block − ${esc(S.cfg.reportMin??60)} min na základně / ${esc(S.cfg.reportMinAway??S.cfg.reportMin??60)} min mimo; konec služby = poslední on-block + ${esc(S.cfg.postMin??30)} min. Místní čas = čas, ke kterému je posádka aklimatizovaná. WOCL = část FDP mezi 02:00 a 05:59.</p></div>`;
}
function exportFtl(){const u=me();const ppl=can.ftlAll(u)?ftlPeople():[u];const iso=ms=>new Date(ms).toISOString().slice(0,16).replace('T',' ');
  const rows=[['jmeno','datum_mistni','nastup_utc','konec_fdp_utc','konec_sluzby_utc','useky','trasa','fdp_min','max_fdp_min','split_prodlouzeni_min','sluzba_min','blok_min','wocl_min','aklimatizace','priznaky','poznamky']];
  for(const x of ppl){for(const d of ftlOf(x.userId).duties)rows.push([x.name,d.dateLocal,iso(d.reportMs),iso(d.fdpEndMs),iso(d.endMs),d.sectors,d.route,d.fdp,d.maxFdp,d.ext,d.duty,d.block,d.wocl,d.accl,d.flags.map(f=>FTL_FLAG[f]).concat(d.tags.map(t=>FTL_TAG[t])).join(', '),d.notes.join(' | ')])}
  saveFile(`doba-sluzby-${todayISO()}.csv`,csv(rows))}

/* --- TEST MODE: delete records (temporary, for testing only – remove before live operation) ---
   Nothing is erased from the log: a signed "rec.del" / "rec.reset" tells every device to leave those records out. */
function testOn(){return !!(S&&S.cfg&&S.cfg.testDel)}
function canDel(u){return testOn()&&mode()==='office'&&has(u,'admin')}
function delLink(key,label,small){if(!canDel(me()))return '';return `<div class="del-test${small?' sm':''}"><button type="button" class="linkbtn" data-act="rec-del" data-id="${esc(key)}">${esc(label)} (test)</button></div>`}
function recSplit(key){const i=key.indexOf(':');return [key.slice(0,i),key.slice(i+1)]}
function recAc(key){const [t,id]=recSplit(key);
  const r=t==='leg'?S.legs[id]:t==='ofp'?S.ofps[id]:t==='def'?S.defects[id]:t==='crs'?S.crs.find(c=>c.crsId===id):t==='oil'?S.oilAdds[id]:t==='prep'?S.preps[id]:null;
  if(r)return r.acId;if(t==='ev'&&EV[id])return evAc(EV[id]);return null}
function recDesc(key){const [t,id]=recSplit(key);
  if(t==='leg'){const l=S.legs[id];return l?`Let ${l.page?l.page+'/'+l.idx+' · ':''}${fmtDate(l.date)} · ${l.from} → ${l.to}${l.fno?' · '+l.fno:''}${l.state==='open'?' · otevřený':''}${l.void?' · zneplatněný':''}`:'Let'}
  if(t==='ofp'){const o=S.ofps[id];return o?`OFP ${o.ofpId} · ${o.flt||''} ${o.dep} → ${o.des} · ${fmtDate(o.date)}${o.void?' · zrušený':''}`:'OFP'}
  if(t==='def'){const d=S.defects[id];return d?`Závada ${d.no} – ${d.text}`:'Závada'}
  if(t==='crs'){const c=S.crs.find(x=>x.crsId===id);return c?`CRS ${crsTitle(c)}${c.wo?' · WO '+c.wo:''} · ${c.name} ${fmtTs(c.at)}`:'CRS'}
  if(t==='prep'){const x=S.preps[id];return x?`Příprava: ${prepTitle(x)} · ${x.who.name} ${fmtTs(x.at)}${x.used?' · podepsáno':x.dropped?' · zrušeno':''}`:'Příprava uvolnění'}
  if(t==='oil'){const x=S.oilAdds[id];return x?`Doplnění oleje L ${x.l} / P ${x.r} l · ${x.who.name} ${fmtDate(x.date)} ${x.time}Z`:'Doplnění oleje'}
  const e=EV[id];if(!e)return 'Záznam';const p=e.p||{};
  switch(e.type){
    case 'daily.sign':return `${DLAB(p.kind)||'Prohlídka'} ${fmtDate(p.date)} · ${e.bn}`;
    case 'svc.resolve':return `Nedostatek vyřešen – ${svcItemTitle(p.key,(S.svc[p.insId]||{}).kind)}`;
    case 'ac.ground':return `Uzemnění ${fmtTs(e.at)} – ${p.reason||''}`;
    case 'sec.sign':return `Security search ${p.from||''} ${fmtTs(e.at)} · ${e.bn}`;
    case 'crew.login':return `Přihlášení na iPadu ${fmtDate(p.date)} · ${e.bn}`;
    case 'defect.rectify':{const d=S.defects[p.defId];return `Odstranění závady ${d?d.no:''} (CRS k závadě) – závada se znovu otevře`}
    case 'defect.defer':{const d=S.defects[p.defId];return `Odklad závady ${d?d.no:''} dle MEL ${p.melItem||''} – závada bude zase otevřená`}
    default:return String(evText(e)).replace(/<[^>]+>/g,'')}
}
// records that only make sense together with this one (pre-ticked in the delete sheet)
function recDeps(key){const [t,id]=recSplit(key);const out=[];
  if(t==='leg'){const l=S.legs[id];if(!l)return out;
    if(l.ofpId&&S.ofps[l.ofpId])out.push('ofp:'+l.ofpId);
    Object.values(S.defects).forEach(d=>{if(d.legId===id)out.push('def:'+d.defId)});
    S.crs.forEach(c=>{if(c.legId===id&&c.crsId)out.push('crs:'+c.crsId)});
    (l.oilSvc||[]).forEach(x=>{if(S.oilAdds[x])out.push('oil:'+x)});
    const oe=l.openEv&&EV[l.openEv];if(oe)S.list.forEach(e=>{if(e.dev===oe.dev&&e.at===oe.at&&(e.type==='daily.sign'||e.type==='sec.sign'))out.push('ev:'+e.id)})}
  if(t==='ofp')Object.values(S.legs).forEach(l=>{if(l.ofpId===id)out.push('leg:'+l.legId)});
  return out}
function recRelated(key){const seen=new Set([key]),q=[key];while(q.length){for(const r of recDeps(q.shift()))if(!seen.has(r)){seen.add(r);q.push(r)}}seen.delete(key);return [...seen]}
// every record of one aircraft, grouped for the test tab
const REC_GROUPS=[['leg','Lety v ATL'],['ofp','OFP'],['def','Závady'],['crs','Uvolnění (CRS)'],['ground','Uzemnění'],['daily','Prohlídky'],['oil','Doplnění oleje'],['prep','Připravená uvolnění'],['sec','Security search (samostatné)'],['login','Přihlášení na iPadu']];
function recList(acId){const r=[];const A=(g,k,at)=>r.push({g,k,at:at||''});
  Object.values(S.legs).filter(l=>l.acId===acId).forEach(l=>A('leg','leg:'+l.legId,legDepIso(l)));
  Object.values(S.ofps).filter(o=>o.acId===acId).forEach(o=>A('ofp','ofp:'+o.ofpId,(o.date||'')+'T'+(o.std||'')));
  Object.values(S.defects).filter(d=>d.acId===acId).forEach(d=>A('def','def:'+d.defId,d.reported.at));
  S.crs.filter(c=>c.acId===acId&&c.crsId).forEach(c=>A('crs','crs:'+c.crsId,c.at));
  S.grounds.filter(g=>g.acId===acId).forEach(g=>A('ground','ev:'+g.ev,g.at));
  Object.values(S.daily).flat().filter(x=>x.acId===acId).forEach(x=>A('daily','ev:'+x.ev,x.at));
  Object.values(S.oilAdds).filter(x=>x.acId===acId).forEach(x=>A('oil','oil:'+x.svcId,x.at));
  Object.values(S.preps).filter(x=>x.acId===acId).forEach(x=>A('prep','prep:'+x.prepId,x.at));
  S.secs.filter(x=>x.acId===acId).forEach(x=>A('sec','ev:'+x.ev,x.at));
  S.loginEv.filter(x=>x.acId===acId).forEach(x=>A('login','ev:'+x.ev,x.at));
  return r.sort((a,b)=>a.at<b.at?1:-1)}
function viewTestDel(ac,u){
  const list=recList(ac.acId);
  return `<div class="panel test-panel"><div class="panel-head"><div><p class="label">Testovací režim</p><h2>Mazání záznamů – ${esc(ac.reg)}</h2></div>${list.length?`<button class="btn danger" data-act="rec-del-ac" data-id="${esc(ac.acId)}">Smazat všechny záznamy ${esc(ac.reg)}</button>`:''}</div>
    <p class="muted">Smazaný záznam zmizí z deníku, výkazů i z ostatních zařízení. Letadlo, uživatelé a nastavení zůstávají; počáteční nálet a cykly se nemění. U letu se nabídnou i související záznamy (OFP, závady z letu, CRS po letu, olej, předletová prohlídka).</p></div>
  ${REC_GROUPS.map(([g,lab])=>{const rows=list.filter(x=>x.g===g);if(!rows.length)return '';
    return `<div class="panel"><p class="label">${lab} · ${rows.length}</p><div class="del-list">${rows.map(x=>`<div class="del-row"><span>${esc(recDesc(x.k))}</span><button type="button" class="btn sm danger" data-act="rec-del" data-id="${esc(x.k)}">Smazat</button></div>`).join('')}</div></div>`}).join('')||'<div class="panel"><p class="muted">U tohoto letadla nejsou žádné záznamy.</p></div>'}`;
}
function delWarn(){return `<div class="warnline warn">Prozatímní funkce pro testování. Smazání se rozešle na všechna zařízení a zpět nejde vrátit (jen ze zálohy stažené předem).</div>`}
function openRecDel(key){
  const u=me();if(!canDel(u))return;const rel=recRelated(key);const acId=recAc(key);
  openSheet('Smazat záznam (test)',`${delWarn()}<p class="txt"><b>${esc(recDesc(key))}</b></p>
    ${rel.length?`<div><p class="label">Spolu s tím smazat</p><div style="display:grid;gap:8px">${rel.map(k=>`<label class="check"><input type="checkbox" data-del-k="${esc(k)}" checked><span>${esc(recDesc(k))}</span></label>`).join('')}</div></div>`:''}`,
    {submit:'Smazat',sign:true,onSubmit:async()=>{await checkPin();
      const keys=[key,...[...document.querySelectorAll('#sheet [data-del-k]')].filter(x=>x.checked).map(x=>x.dataset.delK)];
      emit([['rec.del',{keys,what:recDesc(key),n:keys.length,acId}]]);closeSheet();toast(keys.length>1?`Smazáno ${keys.length} záznamů`:'Záznam smazán')}});
}
const confirmField=()=>F.text('f-confirm','Pro potvrzení napište SMAZAT','',{attrs:'autocapitalize="characters" autocomplete="off"'});
const confirmOk=()=>{if(v('f-confirm').toUpperCase()!=='SMAZAT')fail('Pro potvrzení napište do pole SMAZAT.')};
function openRecDelAc(acId){
  const u=me();const ac=S.ac[acId];if(!canDel(u)||!ac)return;const list=recList(acId);
  openSheet('Smazat všechny záznamy '+ac.reg+' (test)',`${delWarn()}<p>Smaže se ${list.length} záznamů letadla <b>${esc(ac.reg)}</b>: ${REC_GROUPS.map(([g,lab])=>{const n=list.filter(x=>x.g===g).length;return n?`${lab.toLowerCase()} ${n}`:''}).filter(Boolean).join(', ')}.
    Letadlo zůstane s počátečním náletem a cykly.</p>${confirmField()}`,
    {submit:'Smazat vše u '+ac.reg,sign:true,onSubmit:async()=>{confirmOk();await checkPin();
      emit([['rec.del',{keys:list.map(x=>x.k),what:'všechny záznamy '+ac.reg,n:list.length,acId,all:true}]]);closeSheet();toast('Záznamy '+ac.reg+' smazány')}});
}
function openRecReset(scope){
  const u=me();if(!canDel(u))return;const all=scope==='all';
  openSheet(all?'Začít úplně od nuly (test)':'Smazat všechny provozní záznamy (test)',`${delWarn()}
    ${all?`<p>Smaže se <b>úplně vše</b>: lety, OFP, závady, CRS, prohlídky, olej, uzemnění, ale i <b>letadla, uživatelé a nastavení</b>. Všechna zařízení se vrátí na první spuštění – založí se znovu správce a projde úvodní nastavení.</p>`
      :`<p>Smažou se všechny lety, OFP, závady, CRS, prohlídky, doplnění oleje, uzemnění, security search a přihlášení – <b>u všech letadel</b>. Letadla (s počátečním náletem a cykly), uživatelé, PINy a nastavení zůstanou.</p>`}
    <p class="muted" style="font-size:.86rem">Doporučení: předtím Správa → <i>Stáhnout úplnou zálohu (JSON)</i>.</p>${confirmField()}`,
    {submit:all?'Smazat úplně vše':'Smazat provozní záznamy',sign:true,onSubmit:async()=>{confirmOk();await checkPin();
      emit([['rec.reset',{scope:all?'all':'ops'}]]);closeSheet();
      if(all){SESSION=null;store.set('etl.session',null);CREW=null;store.set('etl.crew',null);BIND=null;store.set('etl.bind',null);UI.draft={};saveDraft();UI.tab='log';render();window.scrollTo(0,0);toast('Vše smazáno – založte správce')}
      else toast('Provozní záznamy smazány')}});
}
function openTestToggle(){
  const u=me();if(!has(u,'admin'))return;const on=testOn();
  openSheet(on?'Vypnout testovací mazání':'Zapnout testovací mazání',on?`<p>Mazání záznamů se vypne na všech zařízeních. Už smazané záznamy zůstanou smazané.</p>`
    :`<p>Zapne prozatímní funkci pro testování: správce v Kanceláři může mazat jednotlivé záznamy (lety, OFP, závady, CRS, prohlídky, olej…) i vše najednou.
      Na všech zařízeních pak svítí pruh <b>TESTOVACÍ REŽIM</b>. Před ostrým provozem se musí vypnout.</p>`,
    {submit:on?'Vypnout':'Zapnout',sign:true,onSubmit:async()=>{await checkPin();emit([['cfg.set',{testDel:!on}]]);closeSheet();toast(on?'Testovací mazání vypnuto':'Testovací mazání zapnuto')}});
}
function openDevWipe(){
  const u=me();if(!canDel(u))return;const n=OUT.length;
  openSheet('Vymazat data v tomto zařízení',`<p>Smaže záznamy uložené v tomto zařízení a znovu je stáhne ze serveru. Přihlášení k databázi a vazba iPadu na účet zůstanou.
    Hodí se po úplném vyčištění databáze v Supabase (viz README), aby si zařízení nedrželo staré záznamy.</p>
    ${n?`<div class="warnline warn"><b>${n} záznamů z tohoto zařízení ještě není odeslaných</b> – smazáním se ztratí.</div>`:'<div class="warnline ok">Vše z tohoto zařízení je odeslané.</div>'}
    ${db?'':'<div class="warnline caution">Zařízení není napojené na databázi – data se nebudou mít odkud stáhnout.</div>'}${confirmField()}`,
    {submit:'Vymazat toto zařízení',sign:true,onSubmit:async()=>{confirmOk();await checkPin();
      for(const k of ['etl.ev','etl.out','etl.cursor','etl.cur2','etl.session','etl.crew','etl.bind','etl.draft','etl.ac'])store.set(k,k==='etl.ev'?{}:k==='etl.out'?[]:k==='etl.draft'?{}:null);
      if(EVS.db)await EVS.clear();
      closeSheet();setTimeout(()=>location.reload(),300)}});
}
/* paper ATL pages transcribed into the e-log (with the paper page number, crew, times and the transition point).
   OK-WND 10.–13. 11.: test only (random crew). OK-UFF 15.–17. 11.: history before the first electronic flight (crew codes → pilots). */
const PAPER_WND=[
  {page:'800151',date:'2026-11-10',legs:[
    {fno:'SUA4J',from:'LSZH',to:'EGJJ',out:'05:20',off:'05:30',on:'06:45',in:'07:05',app:'ILS',pf:'pic',fuelMin:3315,fuelUp:2380,fuelBlk:6700,fuelRem:4600,fuelBurn:2100,oil:'0.2 / 0',sec:'05:10'},
    {fno:'SUA4L',from:'EGJJ',to:'LEZL',out:'08:35',off:'08:45',on:'10:45',in:'11:00',app:'ILS',pf:'sic',fuelMin:4415,fuelUp:200,fuelBlk:5000,fuelRem:2100,fuelBurn:2900,oil:'',sec:'07:35'}]},
  {page:'800152',date:'2026-11-11',legs:[
    {fno:'SUA4G',from:'LEZL',to:'LSGG',out:'05:45',off:'06:00',on:'08:05',in:'08:20',app:'ILS',pf:'pic',fuelMin:4891,fuelUp:2002,fuelBlk:5500,fuelRem:2500,fuelBurn:3000,oil:'',sec:'05:20'},
    {fno:'SUA4L',from:'LSGG',to:'LEZL',out:'14:55',off:'15:05',on:'17:25',in:'17:40',app:'ILS',pf:'sic',fuelMin:4949,fuelUp:2001,fuelBlk:6000,fuelRem:2700,fuelBurn:3300,oil:'',sec:'14:30'},
    {fno:'SUA4G',from:'LEZL',to:'LEMG',out:'18:00',off:'18:10',on:'18:35',in:'18:50',app:'ILS',pf:'pic',fuelMin:2630,fuelUp:303,fuelBlk:3200,fuelRem:2500,fuelBurn:700,oil:'',sec:'17:50'}]},
  {page:'800153',date:'2026-11-12',legs:[
    {fno:'SUA4D',from:'LEMG',to:'EGPD',out:'13:15',off:'13:30',on:'16:35',in:'16:45',app:'ILS',pf:'sic',fuelMin:5786,fuelUp:2200,fuelBlk:6200,fuelRem:1800,fuelBurn:4400,oil:'',sec:'12:45'},
    {fno:'SUA4N',from:'EGPD',to:'EDLN',out:'17:20',off:'17:30',on:'18:40',in:'18:50',app:'RNAV',pf:'pic',fuelMin:3442,fuelUp:1200,fuelBlk:3800,fuelRem:2000,fuelBurn:1800,oil:'',sec:'17:00'}]},
  {page:'800154',date:'2026-11-13',legs:[
    {fno:'SUA4L',from:'EDLN',to:'LIML',out:'13:40',off:'14:10',on:'15:15',in:'15:25',app:'ILS',pf:'sic',fuelMin:3197,fuelUp:901,fuelBlk:3500,fuelRem:1800,fuelBurn:1700,oil:'1 / 1',sec:'13:15'}]}];
// OK-UFF pages 600227–600229; rep = report (duty on) from the page, first flight of the day
const PAPER_UFF=[
  {page:'600227',date:'2026-11-15',pic:'PENA',sic:'JOPA',legs:[
    {fno:'SUA6S',from:'LIEO',to:'ESMS',out:'11:35',off:'11:40',on:'13:50',in:'14:05',app:'ILS',pf:'sic',fuelMin:4571,fuelUp:1550,fuelBlk:5300,fuelRem:1900,fuelBurn:3400,oil:'',sec:'11:00',rep:'10:30'},
    {fno:'SUA6C',from:'ESMS',to:'EGLC',out:'15:10',off:'15:15',on:'16:45',in:'17:00',app:'ILS',pf:'pic',fuelMin:3694,fuelUp:1450,fuelBlk:4500,fuelRem:2100,fuelBurn:2400,oil:'',sec:'14:10'}]},
  {page:'600228',date:'2026-11-16',pic:'PENA',sic:'JOPA',legs:[
    {fno:'SUA6R',from:'EGLC',to:'EBBR',out:'13:40',off:'13:50',on:'14:20',in:'14:40',app:'ILS',pf:'sic',fuelMin:2577,fuelUp:900,fuelBlk:3500,fuelRem:2300,fuelBurn:1200,oil:'',sec:'12:45',rep:'12:45'},
    {fno:'SUA6C',from:'EBBR',to:'EGLC',out:'16:15',off:'16:20',on:'16:55',in:'17:00',app:'ILS',pf:'pic',fuelMin:3148,fuelUp:1000,fuelBlk:4000,fuelRem:2900,fuelBurn:1100,oil:'',sec:'15:00'}]},
  {page:'600229',date:'2026-11-17',pic:'PENA',sic:'JOPA',legs:[
    {fno:'SUA6L',from:'EGLC',to:'LIML',out:'09:10',off:'09:30',on:'11:00',in:'11:05',app:'ILS',pf:'sic',fuelMin:3865,fuelUp:1000,fuelBlk:4500,fuelRem:2300,fuelBurn:2200,oil:'',sec:'07:30',rep:'07:00'},
    {fno:'SUA6A',from:'LIML',to:'LIRA',out:'11:45',off:'12:00',on:'12:40',in:'12:50',app:'ILS',pf:'pic',fuelMin:2997,fuelUp:1000,fuelBlk:4000,fuelRem:2700,fuelBurn:1300,oil:'',sec:'11:15'},
    {fno:'SUA6R',from:'LIRA',to:'LKPR',out:'17:50',off:'18:00',on:'19:30',in:'19:35',app:'ILS',pf:'sic',fuelMin:3981,fuelUp:1401,fuelBlk:5000,fuelRem:2800,fuelBurn:2200,oil:'',sec:'14:00'}]}];
// OK-UFF pages 600237–600248 (25. 11.–6. 12.): paper continued after the e-log start; cf = paper carried forward of the first page
const PAPER_UFF2=[
  {page:'600237',date:'2026-11-25',pic:'PEHA',sic:'JIDR',legs:[
    {fno:'SUA6L',from:'LKPR',to:'LIML',out:'05:00',off:'05:20',on:'06:35',in:'06:40',app:'ILS',pf:'pic',fuelMin:3828,fuelUp:1590,fuelBlk:5000,fuelRem:3000,fuelBurn:2000,oil:'',sec:'04:45',rep:'04:00',note:'Odmrazování 05:15 UTC, Type I, 40/60'},
    {fno:'SUA6C',from:'LIML',to:'EGLC',out:'08:10',off:'08:25',on:'10:00',in:'10:10',app:'ILS',pf:'pic',fuelMin:4052,fuelUp:1151,fuelBlk:4800,fuelRem:2400,fuelBurn:2400,oil:'',sec:'07:00'},
    {fno:'SUA6X',from:'EGLC',to:'EDDF',out:'11:10',off:'11:15',on:'12:10',in:'12:20',app:'ILS',pf:'sic',fuelMin:3069,fuelUp:1000,fuelBlk:4000,fuelRem:2500,fuelBurn:1500,oil:'',sec:'10:20'}]},
  {page:'600238',date:'2026-11-26',pic:'PEHA',sic:'JIDR',legs:[
    {fno:'SUA6R',from:'EDDF',to:'LKPR',out:'06:10',off:'06:20',on:'07:00',in:'07:10',app:'ILS',pf:'pic',fuelMin:3035,fuelUp:1000,fuelBlk:4000,fuelRem:2900,fuelBurn:1100,oil:'',sec:'05:40',rep:'04:45'},
    {fno:'SUA6X',from:'LKPR',to:'ELLX',out:'11:15',off:'11:25',on:'12:20',in:'12:25',app:'ILS',pf:'sic',fuelMin:3115,fuelUp:800,fuelBlk:4100,fuelRem:2300,fuelBurn:1800,oil:'0.2 / 0',sec:'10:00'},
    {fno:'SUA6N',from:'ELLX',to:'LFMN',out:'14:10',off:'14:20',on:'15:30',in:'15:40',app:'RNP',pf:'pic',fuelMin:3366,fuelUp:1000,fuelBlk:4100,fuelRem:2500,fuelBurn:1600,oil:'',sec:'12:40'}]},
  {page:'600239',date:'2026-11-27',pic:'PEHA',sic:'JIDR',legs:[
    {fno:'SUA6R',from:'LFMN',to:'LSZH',out:'10:30',off:'10:35',on:'11:30',in:'11:40',app:'ILS',pf:'sic',fuelMin:3341,fuelUp:1000,fuelBlk:4200,fuelRem:2700,fuelBurn:1500,oil:'',sec:'09:40',rep:'09:25'},
    {fno:'SUA6N',from:'LSZH',to:'LFMN',out:'13:05',off:'13:10',on:'14:00',in:'14:10',app:'RNP',pf:'pic',fuelMin:3325,fuelUp:850,fuelBlk:4200,fuelRem:2700,fuelBurn:1500,oil:'',sec:'12:00'},
    {fno:'SUA6X',from:'LFMN',to:'ELLX',out:'14:45',off:'14:50',on:'15:55',in:'16:05',app:'ILS',pf:'sic',fuelMin:3425,fuelUp:900,fuelBlk:4200,fuelRem:2200,fuelBurn:2000,oil:'',sec:'14:20'},
    {fno:'SUA6F',from:'ELLX',to:'EGLF',out:'16:45',off:'16:55',on:'18:00',in:'18:10',app:'ILS',pf:'pic',fuelMin:3574,fuelUp:1305,fuelBlk:4500,fuelRem:2800,fuelBurn:1700,oil:'',sec:'16:15'}]},
  {page:'600240',date:'2026-11-28',pic:'PEHA',sic:'JIDR',legs:[
    {fno:'SUA6B',from:'EGLF',to:'LFPB',out:'13:55',off:'14:00',on:'14:40',in:'14:50',app:'ILS',pf:'sic',fuelMin:3159,fuelUp:700,fuelBlk:4000,fuelRem:2600,fuelBurn:1400,oil:'',sec:'12:45',rep:'12:30'}]},
  {page:'600241',date:'2026-11-29',pic:'PEHA',sic:'JIDR',legs:[
    {fno:'SUA6W',from:'LFPB',to:'EGGW',out:'08:55',off:'09:05',on:'09:45',in:'10:00',app:'ILS',pf:'pic',fuelMin:2505,fuelUp:800,fuelBlk:4000,fuelRem:2400,fuelBurn:1600,oil:'',sec:'08:10',rep:'08:00'},
    {fno:'SUA6A',from:'EGGW',to:'LEPA',out:'12:10',off:'12:15',on:'14:10',in:'14:20',app:'ILS',pf:'sic',fuelMin:4272,fuelUp:1500,fuelBlk:5000,fuelRem:2200,fuelBurn:2800,oil:'',sec:'10:10'},
    {fno:'SUA6R',from:'LEPA',to:'LEVC',out:'15:00',off:'15:10',on:'15:40',in:'15:50',app:'ILS',pf:'pic',fuelMin:2790,fuelUp:700,fuelBlk:3300,fuelRem:2300,fuelBurn:1000,oil:'',sec:'14:30'},
    {fno:'SUA6G',from:'LEVC',to:'LEMG',out:'16:20',off:'16:25',on:'17:10',in:'17:25',app:'ILS',pf:'sic',fuelMin:2887,fuelUp:700,fuelBlk:3600,fuelRem:2100,fuelBurn:1500,oil:'',sec:'16:00'}]},
  {page:'600242',date:'2026-11-30',pic:'PEHA',sic:'JIDR',legs:[
    {fno:'SUA6M',from:'LEMG',to:'EHAM',out:'09:00',off:'09:10',on:'11:55',in:'12:10',app:'ILS',pf:'pic',fuelMin:5172,fuelUp:2748,fuelBlk:6600,fuelRem:2700,fuelBurn:3900,oil:'',sec:'08:20',rep:'08:00'},
    {fno:'SUA6N',from:'EHAM',to:'LFMN',out:'13:15',off:'13:20',on:'14:50',in:'14:55',app:'RNP',pf:'sic',fuelMin:3945,fuelUp:1100,fuelBlk:4600,fuelRem:2550,fuelBurn:2050,oil:'',sec:'12:30'}]},
  {page:'600243',date:'2026-12-01',pic:'PEHA',sic:'JIDR',legs:[
    {fno:'SUA6Z',from:'LFMN',to:'LZKZ',out:'08:35',off:'08:45',on:'10:30',in:'10:35',app:'ILS',pf:'pic',fuelMin:4012,fuelUp:1400,fuelBlk:5000,fuelRem:2300,fuelBurn:2700,oil:'',sec:'07:45',rep:'07:10'},
    {fno:'SUA6R',from:'LZKZ',to:'LKPR',out:'11:30',off:'11:35',on:'12:25',in:'12:35',app:'ILS',pf:'sic',fuelMin:3516,fuelUp:1001,fuelBlk:4000,fuelRem:2600,fuelBurn:1400,oil:'',sec:'10:45'}]},
  {page:'600244',date:'2026-12-02',pic:'KAPF',sic:'MABO',legs:[
    {fno:'SUA6A',from:'LKPR',to:'LEPA',out:'16:15',off:'16:25',on:'18:15',in:'18:25',app:'ILS',pf:'sic',fuelMin:4625,fuelUp:1505,fuelBlk:5100,fuelRem:2400,fuelBurn:2700,oil:'',sec:'15:30',rep:'15:15'}]},
  {page:'600245',date:'2026-12-03',pic:'KAPF',sic:'MABO',legs:[
    {fno:'SUA6C',from:'LEPA',to:'EGLC',out:'08:50',off:'09:00',on:'11:10',in:'11:20',app:'ILS',pf:'pic',fuelMin:4764,fuelUp:1901,fuelBlk:5700,fuelRem:2300,fuelBurn:3400,oil:'',sec:'08:30',rep:'08:15'},
    {fno:'SUA6H',from:'EGLC',to:'EHAM',out:'17:40',off:'17:45',on:'18:25',in:'19:00',app:'ILS',pf:'sic',fuelMin:2859,fuelUp:800,fuelBlk:3600,fuelRem:2200,fuelBurn:1400,oil:'',sec:'11:30'},
    {fno:'SUA6C',from:'EHAM',to:'EDLN',out:'19:25',off:'19:30',on:'19:50',in:'19:55',app:'ILS',pf:'pic',fuelMin:2357,fuelUp:600,fuelBlk:3000,fuelRem:2300,fuelBurn:700,oil:'',sec:'19:10'}]},
  {page:'600246',date:'2026-12-04',pic:'KAPF',sic:'MABO',legs:[
    {fno:'SUA6C',from:'EDLN',to:'EGLC',out:'14:45',off:'14:55',on:'15:35',in:'15:40',app:'ILS',pf:'pic',fuelMin:2906,fuelUp:600,fuelBlk:3300,fuelRem:1800,fuelBurn:1500,oil:'',sec:'13:30',rep:'13:15'},
    {fno:'SUA6A',from:'EGLC',to:'LEPA',out:'16:20',off:'16:30',on:'18:15',in:'18:25',app:'ILS',pf:'sic',fuelMin:4120,fuelUp:1900,fuelBlk:5000,fuelRem:2300,fuelBurn:2700,oil:'',sec:'15:40'},
    {fno:'SUA6B',from:'LEPA',to:'LEIB',out:'19:00',off:'19:10',on:'19:30',in:'19:40',app:'ILS',pf:'pic',fuelMin:2250,fuelUp:408,fuelBlk:3000,fuelRem:2200,fuelBurn:800,oil:'',sec:'18:30'}]},
  {page:'600247',date:'2026-12-05',pic:'KAPF',sic:'MABO',legs:[
    {fno:'SUA6G',from:'LEIB',to:'LSGG',out:'11:05',off:'11:15',on:'12:40',in:'12:50',app:'ILS',pf:'sic',fuelMin:4240,fuelUp:1504,fuelBlk:4700,fuelRem:2400,fuelBurn:2300,oil:'',sec:'10:40',rep:'10:15'},
    {fno:'SUA6A',from:'LSGG',to:'EVRA',out:'14:00',off:'14:05',on:'16:40',in:'16:50',app:'ILS',pf:'pic',fuelMin:5153,fuelUp:2100,fuelBlk:6000,fuelRem:2100,fuelBurn:3900,oil:'',sec:'12:55'}]},
  {page:'600248',date:'2026-12-06',pic:'KAPF',sic:'MABO',legs:[
    {fno:'SUA6G',from:'EVRA',to:'LSGG',out:'13:05',off:'13:15',on:'15:45',in:'15:55',app:'ILS',pf:'sic',fuelMin:5093,fuelUp:2104,fuelBlk:5800,fuelRem:2000,fuelBurn:3800,oil:'',sec:'12:40',rep:'12:25'},
    {fno:'SUA6Z',from:'LSGG',to:'LIPZ',out:'17:00',off:'17:05',on:'17:50',in:'18:00',app:'ILS',pf:'pic',fuelMin:3402,fuelUp:1200,fuelBlk:4000,fuelRem:2900,fuelBurn:1100,oil:'',sec:'16:00'}]}];
const PAPER_SETS={
  wnd:{reg:'OK-WND',span:'10.–13. 11.',from:'2026-11-10',to:'2026-11-13',pages:PAPER_WND,open:{air:3166*60+15,cyc:2043,date:'2026-11-10',lastPaper:'800150'},test:true},
  uff:{reg:'OK-UFF',span:'15.–17. 11.',from:'2026-11-15',to:'2026-11-17',pages:PAPER_UFF,open:{air:4560*60+45,cyc:3401,date:'2026-11-15',lastPaper:'600226'}},
  // a later batch: no new transition point – it must follow on from the flights already in the log (cf = Carried forward of its first page)
  uff2:{reg:'OK-UFF',span:'25. 11.–6. 12.',from:'2026-11-25',to:'2026-12-06',pages:PAPER_UFF2,cf:{air:4587*60+10,cyc:3422},
    note:'Na papíře má str. 600247 Carried forward cyklů 3445 místo 3448 (opsané z Carried forward str. 600246, ne z Total). E-deník počítá z přistání: po str. 600248 bude mít 3452 cyklů, papír 3449.'}};
const deacc=x=>String(x||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase();
// crew code from the paper (PENA) → the one pilot whose name gives it (PEtr NAvrátil or NAvrátil PEtr)
function crewCodeGuess(code,list){const c=deacc(code);const hit=list.filter(x=>{const w=deacc(x.name).split(/\s+/).filter(Boolean);if(w.length<2)return false;const f=w[0],l=w[w.length-1];
  return f.slice(0,2)+l.slice(0,2)===c||l.slice(0,2)+f.slice(0,2)===c});return hit.length===1?hit[0].userId:''}
function paperDone(set,ac){const nos=set.pages.map(p=>p.page);return ac?ac.legs.filter(l=>!l.void&&l.paper&&nos.includes(String(l.paper.page))):[]}
function openPaperSeed(id){
  const set=PAPER_SETS[id||'wnd'];const u=me();if(!set||!u)return;
  if(set.test?!canDel(u):!(mode()==='office'&&has(u,'admin')))return;
  const title=`Lety z papíru – ${set.reg} ${set.span}`;const ac=Object.values(S.ac).find(a=>a.reg===set.reg&&!a.archived);
  if(!ac){openSheet(title,`<div class="warnline caution">V systému není letadlo ${set.reg}. Nejdřív ho založte (Správa → Letadla) – na počátečních hodnotách nezáleží, nastaví se tady.</div>`,{focus:false});return}
  const codes=set.test?[]:[...new Set(set.pages.flatMap(pg=>[pg.pic,pg.sic]).filter(Boolean))];
  const pilots=Object.values(S.users).filter(x=>x.active!==false&&has(x,'crew')&&(codes.length||x.pinHash)).sort((a,b)=>a.name.localeCompare(b.name,'cs'));
  if(set.test){const pick=()=>{const a=[...pilots].sort(()=>Math.random()-.5);return {pic:a[0]||null,sic:a[1]||null}};UI.seedCrew=set.pages.map(()=>pick())}
  const nos=set.pages.map(p=>p.page),pgTxt=nos[0]+(nos.length>1?'–'+nos[nos.length-1]:'');const n=set.pages.reduce((a,pg)=>a+pg.legs.length,0);
  const done=paperDone(set,ac),exist=ac.legs.filter(l=>!l.void&&l.date>=set.from&&l.date<=set.to),wipe=canDel(u);
  const o=set.open,before=String(+nos[0]-1);
  // a later batch must follow on: the log's hours and cycles before its first day = the paper Carried forward
  let cont='';if(set.cf){const prior=ac.legs.filter(l=>!l.void&&l.state!=='open'&&l.date<set.from),last=prior[prior.length-1];
    const air=last?last.ttaf:(ac.openAir||0),cyc=last?last.tcyc:(ac.openCyc||0),da=set.cf.air-air,dc=set.cf.cyc-cyc;
    cont=!da&&!dc?`<div class="warnline ok">Navazuje: e-deník má před ${fmtDate(set.from)} TTAF ${hm(air)} · cykly ${cyc}, stejně jako Carried forward na str. ${nos[0]}.</div>`
      :`<div class="warnline warn"><b>Nenavazuje.</b> <span>E-deník má před ${fmtDate(set.from)} TTAF ${hm(air)} · cykly ${cyc}.</span>${last?` <span>Poslední let v e-deníku: ${fmtDate(last.date)}, str. ${esc(last.page)}.</span>`:''} <span>Papír na str. ${nos[0]}: ${hm(set.cf.air)} · ${set.cf.cyc} – rozdíl ${da<0?'−':''}${hm(Math.abs(da))} h a ${dc} cyklů.</span> <span>Nejspíš v e-deníku chybí lety před ${fmtDate(set.from)} – vložte je nejdřív, jinak nebudou sedět hodiny.</span></div>`}
  const crewOf=(pg,i)=>set.test?{pic:UI.seedCrew[i].pic?UI.seedCrew[i].pic.name:'–',sic:UI.seedCrew[i].sic?UI.seedCrew[i].sic.name:'–'}:{pic:pg.pic,sic:pg.sic};
  const roleOf=c=>set.pages.some(pg=>pg.pic===c)?'velitel (PIC)':'druhý pilot (SIC)';
  openSheet(title,`<div class="warnline info">Vloží ${n} letů ze stránek ${pgTxt} jako přepis z papíru (s číslem papírové stránky). ${set.test?'Posádka je náhodná z pilotů v systému – pro každý den jedna dvojice, PF podle papíru.':'Časy, palivo, PF, security prohlídka a začátek služby jsou opsané ze stránek – zkontrolujte je proti papíru.'}</div>
    ${codes.length?`<p class="label">Kdo je kdo – zkratky z papíru</p><div class="fgrid">${codes.map(c=>{const g=crewCodeGuess(c,pilots);return `<label class="fld"><span>${esc(c)} – ${roleOf(c)}</span><select id="f-cc-${esc(c)}"><option value="">– vyberte pilota –</option>${pilots.map(x=>`<option value="${esc(x.userId)}" ${x.userId===g?'selected':''}>${esc(x.name)}</option>`).join('')}</select></label>`}).join('')}</div>
      ${pilots.length<2?'<div class="warnline caution">V systému jsou méně než 2 piloti (role Posádka) – nejdřív je založte ve Správě.</div>':''}`:''}
    <div class="scroll-x"><table class="plain"><thead><tr><th>Str.</th><th>Datum</th><th>Let</th><th>Off · vzlet · přist. · on</th><th>PIC / SIC · PF</th><th>Palivo min / odlet / přist. · L</th><th>Služba od · security</th></tr></thead><tbody>${set.pages.map((pg,i)=>pg.legs.map(l=>{const c=crewOf(pg,i);
      return `<tr><td class="mono">${pg.page}</td><td>${fmtDate(pg.date)}</td><td class="mono">${l.fno} ${l.from}→${l.to}</td><td class="mono">${l.out} · ${l.off} · ${l.on} · ${l.in}</td><td>${esc(c.pic)} / ${esc(c.sic)} · PF ${l.pf==='sic'?'SIC':'PIC'}</td><td class="mono">${fmtN(l.fuelMin)} / ${fmtN(l.fuelBlk)} / ${fmtN(l.fuelRem)} · ${fmtN(l.fuelUp)} L</td><td class="mono">${l.rep?esc(l.rep):'–'} · ${esc(l.sec)}</td></tr>`}).join('')).join('')}</tbody></table></div>
    ${S.cfg.pageFmt!=='date'&&(parseInt(ac.startPage,10)||0)<=+nos[nos.length-1]&&(parseInt(ac.startPage,10)||0)>=+nos[0]?`<div class="warnline warn">První elektronická stránka ${esc(ac.startPage)} se kryje s papírovými stránkami ${pgTxt} – v úpravě letadla ji nastavte aspoň na ${+nos[nos.length-1]+1}.</div>`:''}
    ${done.length?`<div class="warnline ${wipe?'caution':'warn'}"><b>Stránky ${pgTxt} už v systému jsou (${done.length} letů).</b> ${wipe?'Podruhé je vložit nejde – leda je napřed smazat (níže).':'Podruhé je vložit nejde. Smazat je jde jen v testovacím režimu.'}</div>`:''}
    ${exist.length&&!done.length&&!wipe?`<div class="warnline warn">${set.reg} už má v těchto dnech ${exist.length} let(y) v e-deníku – nejdřív zkontrolujte, že nejde o stejné lety (zneplatnit je jde v detailu letu).</div>`:''}
    ${exist.length&&wipe?F.check('f-seeddel',`Nejdřív smazat ${exist.length} let(y) ${set.reg}, které už v těch dnech jsou (testovací mazání)`,!!set.test||!!done.length):''}
    ${cont}${set.cf&&S.cfg.pageFmt!=='date'&&ac.pages.some(p=>!p.paperNo)&&+ac.nextPage<=+nos[nos.length-1]?`<div class="warnline caution">Stránky se číslují jako na papíře: další elektronická stránka ${esc(ac.reg)} dostane číslo ${esc(ac.nextPage)}, ale papír už došel do ${nos[nos.length-1]}. Čísla elektronických a papírových stránek se budou opakovat.</div>`:''}${set.note?`<div class="warnline caution">${esc(set.note)}</div>`:''}
    ${o?F.check('f-seedopen',`Přechodový bod ${set.reg} nastavit na stav před stránkou ${nos[0]}: TTAF ${hm(o.air)}, cykly ${o.cyc}, poslední papírová stránka ${before}, datum přechodu ${fmtDate(o.date)} (teď ${hm(ac.openAir||0)} · ${ac.openCyc||0} · str. ${esc(ac.lastPaper||'–')}) – jinak by se hodiny započítaly dvakrát`,true):''}`,
    {submit:`Vložit ${n} letů`,sign:true,onSubmit:async()=>{
      const del=exist.length&&wipe&&chk('f-seeddel');
      if(done.length&&!del)fail(`Stránky ${pgTxt} už v systému jsou – podruhé je vložit nejde.`);
      if(exist.length&&!wipe)fail(`${set.reg} už má v těchto dnech lety v e-deníku – nejdřív je zkontrolujte nebo zneplatněte.`);
      let map={};
      if(set.test){if(!pilots.length)fail('V systému není žádný pilot (role Posádka s PINem).')}
      else{codes.forEach(c=>{map[c]=v('f-cc-'+c)});
        set.pages.forEach(pg=>{if(!map[pg.pic])fail(`Vyberte pilota pro zkratku ${pg.pic} (velitel).`)});
        const ids=codes.map(c=>map[c]).filter(Boolean);if(new Set(ids).size<ids.length)fail('Jeden pilot je vybraný pro dvě zkratky.')}
      await checkPin();
      const items=[];
      if(del)items.push(['rec.del',{keys:exist.map(l=>'leg:'+l.legId),what:`lety ${set.reg} ${set.span} před vložením z papíru`,n:exist.length,acId:ac.acId}]);
      if(o&&chk('f-seedopen'))items.push(['ac.upsert',{acId:ac.acId,openAir:o.air,openCyc:o.cyc,openDate:o.date,lastPaper:before}]);
      set.pages.forEach((pg,i)=>{let pic,sic;if(set.test){const c=UI.seedCrew[i];pic=c.pic?c.pic.userId:'';sic=c.sic?c.sic.userId:''}else{pic=map[pg.pic]||'';sic=map[pg.sic]||''}
        const picName=(S.users[pic]||{}).name||'';
        pg.legs.forEach(l=>items.push(['leg.sign',{legId:rid('leg'),acId:ac.acId,date:pg.date,kind:'CAT',fno:l.fno,from:l.from,to:l.to,out:l.out,off:l.off,on:l.on,in:l.in,ldg:1,app:l.app,
          pic,sic,sicTxt:'',ca:'',caTxt:'',pf:l.pf==='sic'&&sic?sic:pic,fuelUp:l.fuelUp,fuelBlk:l.fuelBlk,fuelMin:l.fuelMin,fuelRem:l.fuelRem,fuelBurn:l.fuelBurn,oil:l.oil,oilSvc:[],
          rem:'Přepsáno z papírové stránky '+pg.page+(l.note?' · '+l.note:''),nil:true,paper:{page:pg.page},split:null,...(l.rep?{rep:l.rep}:{}),
          sec:{time:l.sec,place:l.from,result:'NIL',notes:'Přepsáno z papírového deníku',byName:picName}}]))});
      UI.seedCrew=null;UI.acId=ac.acId;UI.tab='log';emit(items);closeSheet();render();toast(`Vloženo ${n} letů z papíru`)}});
}
// admin: carry over the paper history of an aircraft going electronic (not tied to the test mode)
function paperPanel(u){
  if(!has(u,'admin')||mode()!=='office')return '';
  const row=id=>{const set=PAPER_SETS[id];const ac=Object.values(S.ac).find(a=>a.reg===set.reg&&!a.archived);const done=paperDone(set,ac);const pg=`${set.pages[0].page}–${set.pages[set.pages.length-1].page}`;
    return `<div class="chips"><button class="btn" data-act="paper-seed" data-id="${id}">Vložit lety ${set.reg} z papíru (${set.span}, str. ${pg})</button></div>
    <p class="muted" style="font-size:.86rem">${!ac?`Nejdřív založte letadlo ${set.reg}.`:done.length?`<span class="ann ok">vloženo</span> ${done.length} letů ze stránek ${pg}.`:'Zatím nevloženo.'}</p>`};
  return `<div class="panel adm-sec" id="adm-paper"><div class="panel-head"><div><p class="label">Přechod z papírového deníku</p><h2>Lety z papíru</h2></div></div>
    <p class="muted">Přepis papírových stránek ATL do e-deníku – s číslem papírové stránky, posádkou, časy a začátkem služby, aby navazovaly hodiny, cykly i doba služby posádek.</p>
    ${row('uff')}${row('uff2')}</div>`;
}
function testPanel(u){
  if(!has(u,'admin'))return '';const on=testOn();
  return `<div class="panel test-panel adm-sec" id="adm-test"><div class="panel-head"><div><p class="label">Prozatímní – jen pro testování</p><h2>Testovací režim: mazání záznamů</h2></div><button class="btn ${on?'':'danger'}" data-act="test-toggle">${on?'Vypnout':'Zapnout'}</button></div>
    ${on?`<p class="muted">Jednotlivé záznamy se mažou v záložce <b>Mazání (test)</b> u letadla nebo odkazem „… (test)“ u letu, OFP, závady a CRS.</p>
    <div class="chips"><button class="btn danger" data-act="rec-reset" data-id="ops">Smazat všechny provozní záznamy</button><button class="btn danger" data-act="rec-reset" data-id="all">Začít úplně od nuly</button><button class="btn" data-act="dev-wipe">Vymazat data v tomto zařízení</button><button class="btn" data-act="paper-seed" data-id="wnd">Vložit lety OK-WND z papíru (10.–13. 11.)</button></div>
    <p class="muted" style="font-size:.86rem">Provozní záznamy = lety, OFP, závady, CRS, prohlídky, olej, uzemnění, security, přihlášení (letadla, uživatelé a nastavení zůstanou). „Od nuly“ smaže i je.</p>`
    :`<p class="muted">Vypnuto. Po zapnutí jde mazat jednotlivé záznamy i začít s čistou databází; na všech zařízeních pak svítí pruh TESTOVACÍ REŽIM.</p>`}</div>`;
}

/* --- oil added on the ground: shown to the next flight's crew pre-filled, written to that flight in the ATL --- */
// records not yet attached to a flight, made before `before` (ISO) – i.e. before that flight was opened
function oilPending(acId,before){
  const used=new Set();for(const l of Object.values(S.legs))if(l.acId===acId&&!l.void&&Array.isArray(l.oilSvc))l.oilSvc.forEach(x=>used.add(x));
  const cut=before?String(before).slice(0,16):null;
  const list=Object.values(S.oilAdds).filter(x=>x.acId===acId&&!used.has(x.svcId)&&(!cut||(x.date+'T'+x.time)<=cut)).sort((a,b)=>a.at<b.at?-1:1);
  if(!list.length)return null;const L=list.reduce((a,x)=>a+(+x.l||0),0),R=list.reduce((a,x)=>a+(+x.r||0),0);
  return {l:L,r:R,ids:list.map(x=>x.svcId),list,txt:`${L} / ${R}`,who:list.map(x=>`${x.who.name} ${fmtDate(x.date)} ${esc(x.time)}Z`).join(', ')};
}
function ofpOilPending(o){if(o.closed||o.void||(o.leg&&o.leg.state==='closed'))return null;return oilPending(o.acId,o.leg?o.leg.opened.at:null)}
function openOilForm(){
  const ac=S.ac[UI.acId||BIND];if(!ac)return;const now=new Date();
  openSheet('Doplnění oleje – '+ac.reg,`<p class="muted">Zapisuje se olej doplněný na zemi (po posledním letu, před dalším). Posádce dalšího letu se předvyplní a do ATL se zapíše u toho letu.</p>
    <div class="fgrid">${F.date('f-date','Datum',todayISO())}${F.time('f-time','Čas (UTC)',nowHM())}</div>
    <div class="fgrid">${F.text('f-ol','Motor L (litry)','',{attrs:'inputmode="decimal"'})}${F.text('f-or','Motor P (litry)','',{attrs:'inputmode="decimal"'})}</div>
    ${F.area('f-onote','Poznámka (nepovinné)','','')}<p class="oil-target" id="f-otarget"></p>`,{submit:'Podepsat doplnění oleje',sign:true,live:()=>oilTargetLive(ac),onSubmit:async()=>{
      const date=parseDate(v('f-date'));if(!date)fail('Datum musí být ve tvaru dd/mm/rrrr.');const time=normHM(v('f-time'));if(parseHM(time)==null)fail('Čas zadejte jako 4 číslice, např. 1840.');
      const q=x=>{const t=String(x||'0').replace(',','.').trim();if(!/^\d+(\.\d+)?$/.test(t))fail('Množství oleje zadejte v litrech, např. 0,5.');return +t};
      const L=q(v('f-ol')),R=q(v('f-or'));if(!L&&!R)fail('Zadejte množství doplněného oleje alespoň u jednoho motoru.');if(L>10||R>10)fail('Tolik oleje se nedoplňuje – zkontrolujte hodnotu (zadává se v litrech).');
      const tg=oilTargetIn(S,ac.acId,date,time);
      await checkPin();emit([['oil.add',{svcId:rid('oil'),acId:ac.acId,date,time,l:L,r:R,note:v('f-onote')}]]);closeSheet();toast(tg&&tg.state==='closed'?`Doplnění oleje zapsáno k letu ${tg.from}–${tg.to} ${fmtDate(tg.date)}`:'Doplnění oleje zapsáno – předvyplní se dalšímu letu');
  }});
  oilTargetLive(ac);
}
// which flight the top-up goes to, shown before signing (a date in the past: the time must be typed, not left at "now")
function oilTargetLive(ac){
  const el=document.getElementById('f-otarget');if(!el)return;const dEl=document.getElementById('f-date'),tEl=document.getElementById('f-time');
  const date=parseDate(v('f-date'));
  if(dEl&&tEl&&date&&date!==todayISO()&&tEl.dataset.auto!=='0'&&dEl.dataset.last!==date){tEl.value='';tEl.dataset.auto='0';tEl.placeholder='čas doplnění';}
  if(dEl)dEl.dataset.last=date||'';
  const time=normHM(v('f-time'));
  if(!date||parseHM(time)==null){el.innerHTML='<span class="muted">Zadejte datum a čas doplnění (UTC) – podle nich se olej přiřadí k letu.</span>';return}
  const tg=oilTargetIn(S,ac.acId,date,time);
  el.innerHTML=!tg?'Zapíše se k <b>dalšímu letu</b> (předvyplní se posádce).':tg.state==='closed'?`Zapíše se k letu <b class="mono">${esc(tg.from)}–${esc(tg.to)} ${fmtDate(tg.date)} ${esc(normHM(tg.out||tg.off))}Z</b> – ten už je podepsaný, olej se do jeho záznamu doplní dodatečně (s vaším jménem v historii).`:`Zapíše se k letu <b class="mono">${esc(tg.from)}–${esc(tg.to)} ${fmtDate(tg.date)}</b> (předvyplní se při jeho uzavření).`;
}
function oilPendingNote(acId){const pd=oilPending(acId,null);if(!pd)return '';
  return `<div class="warnline info" style="margin:0"><b>Doplněno před dalším letem:</b> olej L ${pd.l} l · P ${pd.r} l <span class="muted">(${pd.who})</span></div>`}

/* --- oil consumption per engine --- */
function parseOil(x){const n=String(x||'').replace(/,/g,'.').match(/\d+(?:\.\d+)?/g);if(!n||n.length<2)return null;const l=+n[0],r=+n[1];return (l||r)?{l,r}:null}
// every oil top-up of the aircraft, placed at the flight hours (TTAF) when it was added:
// written with a flight = TTAF before that flight; added on the ground and still waiting for the next flight = TTAF now.
// (an inspection's oil is also an oil.add, attached to a flight – counted once)
function oilEvents(ac){
  const ev=[];
  for(const l of ac.legs){if(l.void||l.state==='open')continue;const o=parseOil(l.oil);if(!o)continue;
    const ids=(l.oilSvc||[]).filter(x=>S.oilAdds[x]);const who=ids.length?[...new Set(ids.map(x=>S.oilAdds[x].who.name))].join(', '):((S.users[l.pic]||{}).name||'posádka');
    ev.push({date:l.date,fh:(l.ttaf-l.air)/60,l:o.l,r:o.r,who,src:ids.length?'ground':'crew',leg:`${l.from}–${l.to}`})}
  const pd=oilPending(ac.acId,null);if(pd)for(const x of pd.list)ev.push({date:x.date,time:x.time,fh:ac.air/60,l:+x.l||0,r:+x.r||0,who:x.who.name,src:'ground',pending:true});
  return ev.sort((a,b)=>a.fh-b.fh||(a.date<b.date?-1:1));
}
function niceMax(v){const steps=[0.02,0.05,0.1,0.2,0.25,0.5,1,2,5,10,20,50];return steps.find(s=>s>=v)||Math.ceil(v)}
const r3=x=>x==null?'–':x.toFixed(3);
// litres added per engine over the last N flight hours → l/FH and "1 l per X FH"
function oilRates(ac,ev){
  const end=ac.air/60;let first=null;for(const l of ac.legs){if(l.void||l.state==='open')continue;const st=(l.ttaf-l.air)/60;if(first==null||st<first)first=st}
  if(first==null)return [];const hist=end-first;
  const win=[25,50,100,200].filter(n=>n<hist).concat([hist]).filter((n,i,a)=>n>0&&a.indexOf(n)===i);
  return win.map(n=>{const st=end-n;const ins=ev.filter(e=>e.fh>st-1e-9);const L=ins.reduce((a,e)=>a+e.l,0),R=ins.reduce((a,e)=>a+e.r,0);return {n,all:n===hist,L,R,ql:L/n,qr:R/n,cnt:ins.length}});
}
function oilChart(ev,from,to){
  const W=680,H=250,pl=46,pr=14,pt=24,pb=32,iw=W-pl-pr,ih=H-pt-pb;
  const inw=ev.filter(e=>e.fh>=from-1e-9);
  let cl=0,cr=0;const pts=inw.map(e=>({fh:e.fh,cl:(cl+=e.l),cr:(cr+=e.r),e}));
  const mx=niceMax(Math.max(0.1,cl,cr));const span=Math.max(1,to-from);
  const X=fh=>pl+(fh-from)/span*iw,Y=v=>pt+ih-(v/mx)*ih;
  const step=(key)=>{let d=`M${X(from).toFixed(1)},${Y(0).toFixed(1)}`;let prev=0;for(const p of pts){d+=`H${X(p.fh).toFixed(1)}V${Y(p[key]).toFixed(1)}`;prev=p[key]}d+=`H${X(to).toFixed(1)}`;return d};
  const yt=[0,mx/2,mx];const xs=[from,from+span/2,to];
  const dot=(p,key,c,side)=>`<circle cx="${X(p.fh).toFixed(1)}" cy="${Y(p[key]).toFixed(1)}" r="3.5" fill="${c}"><title>${fmtDate(p.e.date)} · TTAF ${p.fh.toFixed(1)} FH · ${side} +${side==='L'?p.e.l:p.e.r} l · ${esc(p.e.who)}${p.e.pending?' (čeká na další let)':''}</title></circle>`;
  return `<div class="chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Doplněný olej v litrech, součet od začátku období, podle letových hodin – levý a pravý motor">
    ${yt.map(t=>`<line x1="${pl}" x2="${W-pr}" y1="${Y(t)}" y2="${Y(t)}" stroke="var(--line)" stroke-width="1"/><text x="${pl-6}" y="${Y(t)+4}" text-anchor="end" font-size="11" fill="var(--muted)" font-family="IBM Plex Mono, monospace">${t%1?t.toFixed(1):t}</text>`).join('')}<text x="2" y="${pt-12}" text-anchor="start" font-size="10.5" fill="var(--muted)">litry</text>
    ${xs.map((t,i)=>`<text x="${X(t)}" y="${H-10}" text-anchor="${i===0?'start':i===2?'end':'middle'}" font-size="11" fill="var(--muted)" font-family="IBM Plex Mono, monospace">${Math.round(t)} FH</text>`).join('')}
    <path d="${step('cl')}" fill="none" stroke="var(--s1)" stroke-width="2.2"/><path d="${step('cr')}" fill="none" stroke="var(--s2)" stroke-width="2.2" stroke-dasharray="6 3"/>
    ${pts.map(p=>(p.e.l?dot(p,'cl','var(--s1)','L'):'')+(p.e.r?dot(p,'cr','var(--s2)','P'):'')).join('')}
  </svg></div>`;
}
function viewOil(ac){
  const ev=oilEvents(ac);
  const head=`<div class="panel-head"><div><p class="label">Spotřeba oleje</p><h2>${esc(ac.reg)} · doplněný olej podle letových hodin</h2></div></div>`;
  if(!ev.length)return `<div class="panel">${head}<p class="muted">Zatím žádné doplnění oleje. Zapisuje se při uzavření letu, při prohlídce nebo tlačítkem Doplnění oleje.</p></div>`;
  const rates=oilRates(ac,ev);const end=ac.air/60;
  const per=x=>x>0?`1 litr za ${Math.round(1/x)} FH`:'–';
  const sel=rates.find(r=>r.n===100)||rates[rates.length-1]||{n:end,all:true};const from=Math.max(0,end-sel.n);
  const rt=rates.length?`<div class="scroll-x"><table class="plain"><thead><tr><th>Období</th><th class="r">Doplněno L / P (l)</th><th class="r">L l/FH</th><th class="r">P l/FH</th><th>Odpovídá</th></tr></thead><tbody>${rates.map(r=>`<tr><td>${r.all?`vše v e-deníku (${r.n.toFixed(1)} FH)`:`posledních ${r.n} FH`}</td><td class="r mono">${Math.round(r.L*10)/10} / ${Math.round(r.R*10)/10}</td><td class="r mono">${r3(r.ql)}</td><td class="r mono">${r3(r.qr)}</td><td>L: ${per(r.ql)} · P: ${per(r.qr)}</td></tr>`).join('')}</tbody></table></div>`:'';
  const list=[...ev].reverse().slice(0,15);
  return `<div class="panel">${head}
    <div class="legend"><span><i style="background:var(--s1)"></i>Levý motor</span><span><i style="background:var(--s2)"></i>Pravý motor (čárkovaně)</span><span class="muted">součet doplněného oleje za ${sel.all?'celé období':'posledních '+sel.n+' FH'} · strmější čára = vyšší spotřeba</span></div>
    ${oilChart(ev,from,end)}
    ${rt}
    <p class="label" style="margin-top:12px">Doplnění${ev.length>15?` – posledních 15 z ${ev.length}`:''}</p>
    <div class="scroll-x"><table class="plain"><thead><tr><th>Datum</th><th class="r">TTAF (FH)</th><th class="r">L (l)</th><th class="r">P (l)</th><th>Kdo</th><th>Let</th></tr></thead><tbody>${list.map(e=>`<tr><td class="mono">${fmtDate(e.date)}${e.time?' '+esc(e.time)+'Z':''}</td><td class="r mono">${e.fh.toFixed(1)}</td><td class="r mono">${e.l||'–'}</td><td class="r mono">${e.r||'–'}</td><td>${esc(e.who)}</td><td>${e.pending?'<span class="ann info">čeká na další let</span>':esc(e.leg||'')}</td></tr>`).join('')}</tbody></table></div>
    <p class="muted">Spotřeba = doplněný olej ÷ nalétané hodiny v období. Rostoucí spotřeba na jednom motoru bývá časný signál problému; limity jsou v EMM motoru.</p></div>`;
}

/* --- inspections before / after flight: overview for CAMO (list, wear trends, oil) --- */
// cycles of the aircraft at a moment: after the last signed flight that ended before it
function cycAt(ac,iso){let c=null;for(const l of ac.legs){if(l.void||l.state==='open')continue;const t=legStartISO(l);if(t&&t<=iso)c=l.tcyc}return c}
function inspList(ac){return Object.values(S.svc).filter(r=>r.acId===ac.acId).sort((a,b)=>(a.date+(a.time||''))<(b.date+(b.time||''))?1:-1)}
// one chart per group: tyres (nose, L, R), brakes (L, R), oxygen – value by date, one line per measurement
function wearChart(list,keys,title,unit){
  const pts=keys.map(([k,lb],i)=>({k,lb,c:`var(--s${i+1})`,p:list.filter(r=>r.meas&&r.meas[k]!=null&&r.meas[k]!=='').map(r=>({d:r.date,t:Date.parse(r.date+'T'+(r.time||'12:00')+':00Z'),v:+r.meas[k]})).filter(x=>!isNaN(x.v)).sort((a,b)=>a.t-b.t)}));
  const all=pts.flatMap(s=>s.p);if(!all.length)return '';
  const W=640,H=190,pl=42,pr=10,pt=12,pb=26,iw=W-pl-pr,ih=H-pt-pb;
  const t0=Math.min(...all.map(x=>x.t)),t1=Math.max(...all.map(x=>x.t)),span=Math.max(1,t1-t0);
  let lo=Math.min(...all.map(x=>x.v)),hi=Math.max(...all.map(x=>x.v));if(hi-lo<1){lo-=0.5;hi+=0.5}const pad=(hi-lo)*0.1;lo=Math.max(0,lo-pad);hi+=pad;
  const X=t=>pl+(all.length===1?iw/2:(t-t0)/span*iw),Y=v=>pt+ih-(v-lo)/(hi-lo)*ih;
  const ticks=[lo,(lo+hi)/2,hi];const days=[...new Set(all.map(x=>x.d))].sort();const lab=[days[0],days[days.length-1]].filter((x,i,a)=>a.indexOf(x)===i);
  const sum=pts.filter(s=>s.p.length).map(s=>{const a=s.p[0],b=s.p[s.p.length-1];const dv=b.v-a.v;return `${esc(s.lb)} <b class="mono">${b.v}</b> ${unit}${s.p.length>1?` <span class="mono">(${dv>0?'+':''}${Math.round(dv*10)/10} od ${fmtDate(a.d)})</span>`:''}`}).join(' · ');
  return `<div class="wear-card"><h3>${esc(title)}</h3><div class="legend">${pts.filter(s=>s.p.length).map(s=>`<span><i style="background:${s.c}"></i>${esc(s.lb)}</span>`).join('')}</div>
    <div class="chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(title)} – vývoj podle data prohlídky">
    ${ticks.map(t=>`<line x1="${pl}" x2="${W-pr}" y1="${Y(t)}" y2="${Y(t)}" stroke="var(--line)" stroke-width="1"/><text x="${pl-6}" y="${Y(t)+4}" text-anchor="end" font-size="11" fill="var(--muted)" font-family="IBM Plex Mono, monospace">${Math.round(t*10)/10}</text>`).join('')}
    ${lab.map((d,i)=>`<text x="${X(Date.parse(d+'T12:00:00Z'))}" y="${H-8}" text-anchor="${lab.length===1?'middle':i?'end':'start'}" font-size="11" fill="var(--muted)" font-family="IBM Plex Mono, monospace">${fmtDate(d).slice(0,5)}</text>`).join('')}
    ${pts.map(s=>s.p.length?`<polyline fill="none" stroke="${s.c}" stroke-width="2" points="${s.p.map(x=>X(x.t).toFixed(1)+','+Y(x.v).toFixed(1)).join(' ')}"/>${s.p.map(x=>`<circle cx="${X(x.t).toFixed(1)}" cy="${Y(x.v).toFixed(1)}" r="3.2" fill="${s.c}"><title>${esc(s.lb)} ${fmtDate(x.d)}: ${x.v} ${unit}</title></circle>`).join('')}`:'').join('')}
    </svg></div><p class="wear-sum">${sum}</p></div>`;
}
function viewInspections(ac){
  const all=inspList(ac);const per=UI.inspPer||'90';const cut=per==='all'?'':addDays(todayISO(),-(+per));
  const list=all.filter(r=>!cut||r.date>=cut);
  const segs=[['30','30 dní'],['90','90 dní'],['365','Rok'],['all','Vše']].map(([k,t])=>`<button type="button" class="${per===k?'on':''}" data-act="insp-per" data-id="${k}">${t}</button>`).join('');
  const mcell=(r,k)=>{const v=r.meas&&r.meas[k];return v==null||v===''?'<span class="muted">–</span>':esc(v)};
  const rows=list.map(r=>{const it=Object.values(r.items||{});const nf=svcOpenFlags(r).length;const fl=it.filter(x=>x.flag).length;const cyc=cycAt(ac,r.date+'T'+(r.time||'23:59'));
    return `<tr class="tap" data-act="svc-detail" data-id="${esc(r.insId)}"><td class="mono">${fmtDate(r.date)} ${esc(r.time||'')}</td><td><span class="ann ${nf?'caution':'ok'}">${r.kind==='SVC_PRE'?'Před letem':'Po letu'}</span></td><td>${esc(r.name)}</td><td class="r mono">${cyc??'–'}</td><td class="r mono">${it.filter(x=>x.done).length}/${it.length}</td><td class="r mono">${fl?`${fl}${nf?` <span class="ann caution">${nf} otevř.</span>`:''}`:'–'}</td><td class="r mono">${r.oil?esc(r.oil):'–'}</td>${SVC_MEAS.map(m=>`<td class="r mono">${mcell(r,m[0])}</td>`).join('')}</tr>`}).join('');
  const head=`<div class="panel-head"><div><p class="label">Prohlídky před a po letu</p><h2>${esc(ac.reg)} · ${list.length} ${list.length===1?'prohlídka':list.length<5&&list.length?'prohlídky':'prohlídek'}</h2></div><div class="chips"><div class="seg">${segs}</div><button class="btn sm" data-act="export-insp">Export CSV</button></div></div>`;
  const table=list.length?`<div class="scroll-x"><table class="plain insp-tab"><thead><tr><th>Datum / UTC</th><th>Druh</th><th>Technik</th><th class="r">Cykly</th><th class="r">Provedeno</th><th class="r">Nedostatky</th><th class="r">Olej L / P (l)</th>${SVC_MEAS.map(m=>`<th class="r">${esc(m[1])}<br><small>${m[2]}</small></th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div><p class="muted">Klepnutím na řádek se otevře celý záznam prohlídky. Cykly = stav letadla v době prohlídky.</p>`:`<div class="empty"><p>V tomto období žádná prohlídka.</p></div>`;
  const m=k=>SVC_MEAS.find(x=>x[0]===k);
  const charts=[wearChart(list,[['tn',m('tn')[1]],['tl',m('tl')[1]],['tr',m('tr')[1]]],'Pneumatiky – hloubka dezénu','mm'),wearChart(list,[['bl',m('bl')[1]],['br',m('br')[1]]],'Brzdy – indikátor opotřebení','mm'),wearChart(list,[['o2',m('o2')[1]]],'Kyslík – tlak láhve','psi')].filter(Boolean).join('');
  return `<div class="panel">${head}${table}</div>
    <div class="panel"><div class="panel-head"><div><p class="label">Opotřebení</p><h2>${esc(ac.reg)} · vývoj měření z prohlídek</h2></div></div>
    ${charts?`<div class="wear-grid">${charts}</div><p class="muted">Hodnoty zapsané technikem při prohlídce. Limity jsou v AMM.</p>`:'<p class="muted">Zatím žádná měření – zapisují se při prohlídce (pneumatiky, brzdy, kyslík).</p>'}</div>
    ${viewOil(ac)}`;
}
function exportInsp(){
  const ac=S.ac[UI.acId];if(!ac)return;const rows=[['datum','cas_utc','druh','technik','cykly','provedeno','celkem_bodu','nedostatky','olej_L_P'].concat(SVC_MEAS.map(m=>m[0]+'_'+m[2])).concat(['poznamka'])];
  for(const r of inspList(ac)){const it=Object.values(r.items||{});rows.push([r.date,r.time||'',r.kind==='SVC_PRE'?'pred_letem':'po_letu',r.name,cycAt(ac,r.date+'T'+(r.time||'23:59'))??'',it.filter(x=>x.done).length,it.length,Object.entries(r.items||{}).filter(([,x])=>x.flag).map(([k,x])=>svcItemTitle(k,r.kind)+(x.note?': '+x.note:'')).join('; '),r.oil||''].concat(SVC_MEAS.map(m=>r.meas&&r.meas[m[0]]!=null?r.meas[m[0]]:'')).concat([r.notes||'']))}
  saveFile(`ATL_${ac.reg}_prohlidky_${todayISO()}.csv`,'﻿'+csv(rows));
}

/* --- search across the log --- */
const fold=x=>String(x==null?'':x).normalize('NFD').replace(/[̀-ͯ]/g,'').toLowerCase();
function hl(txt,q){const t=String(txt==null?'':txt);const i=fold(t).indexOf(q);if(!q||i<0)return esc(t);return esc(t.slice(0,i))+'<mark>'+esc(t.slice(i,i+q.length))+'</mark>'+esc(t.slice(i+q.length))}
function searchResults(ac){
  const q=fold(String(UI.q||'').trim());
  if(q.length<2)return '<p class="muted">Napište aspoň 2 znaky – letiště, text závady, číslo WO, datum (06/11), číslo stránky nebo jméno.</p>';
  const acs=UI.qAll?Object.values(S.ac):[ac];const nm=id=>(S.users[id]||{}).name||'';
  const legs=[],defs=[],crs=[];
  for(const a of acs){
    for(const l of a.legs){const hay=[a.reg,l.from,l.to,fmtDate(l.date),l.page,l.fno,l.app,nm(l.pic),nm(l.sic),legBy(l).name,l.rem].map(fold).join(' | ');if(hay.includes(q))legs.push({a,l})}
    for(const d of a.defects){const hay=[a.reg,d.no,d.text,fmtDate(d.date),d.ata,d.deferral&&d.deferral.melItem,d.rect&&d.rect.action,d.rect&&d.rect.wo,d.reported.name].map(fold).join(' | ');if(hay.includes(q))defs.push({a,d})}
  }
  for(const c of S.crs){const a=S.ac[c.acId];if(!a||!acs.includes(a))continue;const hay=[a.reg,c.wo,c.scope,c.name,c.licence,fmtTs(c.at)].map(fold).join(' | ');if(hay.includes(q))crs.push({a,c})}
  const sec=(t,arr,f)=>arr.length?`<div style="display:grid;gap:6px"><p class="label">${t} (${arr.length})</p><div class="sres">${arr.slice(-50).reverse().map(f).join('')}</div></div>`:'';
  const out=sec('Lety',legs,({a,l})=>`<button type="button" data-act="leg-detail" data-id="${esc(l.legId)}"><span class="k">${hl(a.reg,q)}</span><span>${hl(l.from,q)} → ${hl(l.to,q)} · ${hl(fmtDate(l.date),q)} · str. ${hl(l.page,q)}${l.state==='open'?' · <b>neukončený</b>':''}${l.void?' · zneplatněno':''}</span><span class="d">${l.state==='open'?'':'Off '+esc(l.out)+' – On '+esc(l.in)+' · '}PIC ${hl(nm(l.pic),q)}${l.app?' · '+hl(l.app,q):''}</span></button>`)
    +sec('Závady',defs,({a,d})=>`<button type="button" data-act="defect-detail" data-id="${esc(d.defId)}"><span class="k">${hl(d.no,q)}</span><span>${hl(d.text,q)}</span><span class="d">${hl(fmtDate(d.date),q)} · ${d.status==='open'?'otevřená':d.status==='deferred'?'odložená MEL '+hl(d.deferral.melItem,q):'uzavřená'}${d.rect&&d.rect.wo?' · WO '+hl(d.rect.wo,q):''}</span></button>`)
    +sec('Uvolnění (CRS)',crs,({a,c})=>`<button type="button" ${c.legId?`data-act="leg-detail" data-id="${esc(c.legId)}"`:''}><span class="k">${hl(a.reg,q)}</span><span>${hl(crsTitle(c),q)}${c.wo?' · WO '+hl(c.wo,q):''}</span><span class="d">${hl(c.name,q)} · ${hl(fmtTs(c.at),q)}</span></button>`);
  return out||'<p class="muted">Nic nenalezeno.</p>';
}
function viewSearch(ac){
  return `<div class="panel" data-keep><div class="panel-head"><h2>Hledat v deníku</h2><label class="check"><input type="checkbox" id="q-all" ${UI.qAll?'checked':''}><span>Celá flotila</span></label></div>
    <input type="text" id="q" value="${esc(UI.q||'')}" placeholder="Letiště (LSGG), závada, WO, datum 06/11, stránka, jméno…" autocomplete="off" aria-label="Hledat">
    <div id="q-res" style="display:grid;gap:14px">${searchResults(ac)}</div></div>`;
}

/* ================= electronic OFP ================= */
const PDFJS_V='3.11.174';
let pdfLib=null;
function loadScript(src){return new Promise((res,rej)=>{const s=document.createElement('script');s.src=src;s.onload=res;s.onerror=()=>rej(new Error('Čtečku PDF se nepodařilo načíst. Otevřete aplikaci jednou se signálem, aby se uložila do zařízení.'));document.head.appendChild(s)})}
function loadPdfJs(){
  if(!pdfLib)pdfLib=(async()=>{if(!window.pdfjsLib)await loadScript('vendor/pdf.min.js');
    const lib=window.pdfjsLib;if(!lib)throw new Error('Čtečka PDF se nenačetla.');lib.GlobalWorkerOptions.workerSrc='vendor/pdf.worker.min.js';return lib})().catch(e=>{pdfLib=null;throw e});
  return pdfLib;
}
// shared: turn pdf.js text items into fixed-width text lines
function itemsToLines(items){
  const rows=new Map();
  for(const it of items){if(!it.str)continue;const x=it.transform[4],y=Math.round(it.transform[5]*2)/2;const fs=Math.abs(it.transform[0])||9;
    let r=rows.get(y);if(!r){r=[];rows.set(y,r)}r.push({x,s:it.str,cw:fs*0.6})}
  const ys=[...rows.keys()].sort((a,b)=>b-a);
  return ys.map(y=>{const r=rows.get(y).sort((a,b)=>a.x-b.x);let line='';for(const it of r){const col=Math.max(0,Math.round((it.x-26)/it.cw));if(line.length<col)line+=' '.repeat(col-line.length);else if(line.length>col&&line.length&&line[line.length-1]!==' '&&it.s[0]!==' ')line+=' ';line+=it.s}return line});
}
// parse NAVsystem OFP text lines (array of pages, each an array of lines) into flight plans
function ofpParse(pages){
  const HDR=/^(\S+):\s*([A-Z]{4})-([A-Z]{4}),\s*STD\s+(\d{2})\/(\d{2})\/(\d{2})\s+(\d{2}:\d{2}),\s*OFP ID:\s*([\w\/]+)/;
  const groups=new Map();
  for(const lines of pages){
    const h=lines.map(l=>l.trim().match(HDR)).find(Boolean);if(!h)continue;
    const id=h[8];if(!groups.has(id))groups.set(id,{id,hdr:h,lines:[]});groups.get(id).lines.push(...lines);
  }
  const num=x=>x==null||x===''?null:parseInt(x,10);
  const out=[];
  for(const g of groups.values()){
    const L=g.lines;const T=L.join('\n');const m=re=>{const r=T.match(re);return r};
    const segs=l=>l.split('│');
    const o={ofpId:g.id,flt:g.hdr[1],dep:g.hdr[2],des:g.hdr[3],std:g.hdr[7],date:'20'+g.hdr[4]+'-'+g.hdr[5]+'-'+g.hdr[6]};
    let r;
    if((r=m(/DOF:\s*(\d{2})\/(\d{2})\D?(\d{4})/)))o.date=r[3]+'-'+r[2]+'-'+r[1];
    if((r=m(/ACFT:\s*(\S+)\s+(\S+)/))){o.reg=r[1];o.type=r[2]}
    if((r=m(/DEP:\s*([A-Z]{4})\s+(.*?)\s+-?\d+\s*ft\s+STD\s+(\d{2}:\d{2})/))){o.dep=r[1];o.depName=r[2].trim();o.std=r[3]}
    if((r=m(/DES:\s*([A-Z]{4})\s+(.*?)\s+-?\d+\s*ft\s+STA\s+(\d{2}:\d{2})/))){o.des=r[1];o.desName=r[2].trim();o.sta=r[3]}
    if((r=m(/ALTN:\s*([A-Z]{4})\s+(.*?)\s+([-\u00ad\u2212]?\d+)\s*ft(?:\s+ETA\s+(\d{2}:\d{2}))?/))){o.altn=r[1];o.altnName=r[2].trim();o.altnElev=num(r[3].replace(/[\u00ad\u2212]/,'-'));if(r[4])o.altnEta=r[4]}
    if((r=m(/ALTN2:\s*([A-Z]{4})\s+(.*?)\s+([-\u00ad\u2212]?\d+)\s*ft(?:\s+ETA\s+(\d{2}:\d{2}))?/))){o.altn2=r[1];o.altn2Name=r[2].trim();o.altn2Elev=num(r[3].replace(/[\u00ad\u2212]/,'-'));if(r[4])o.altn2Eta=r[4]}
    if((r=m(/TOF:\s*([A-Z]{4})\s+(.*?)\s+[-\u00ad\u2212]?\d+\s*ft/))){o.tof=r[1];o.tofName=r[2].trim()}
    if((r=m(/ERA:\s*([A-Z]{4})\s+(.*?)\s+[-\u00ad\u2212]?\d+\s*ft/))){o.era=r[1];o.eraName=r[2].trim()}
    if((r=m(/DISTANCE:\s*(\d+)\s*NM/)))o.dist=num(r[1]);
    if((r=m(/MAX FL:\s*(\d+)/)))o.maxFl=num(r[1]);
    if((r=m(/WIND COMP:\s*(\d+)\s*KTS\s*(TAIL|HEAD)/)))o.wind=(r[2]==='HEAD'?'-':'+')+r[1]+' kt';
    if((r=m(/TYPE OF OPS:\s*([A-Z ]+?)\s*│/)))o.ops=r[1].trim();
    if((r=m(/WEIGHT UNITS:\s*(\w+)/)))o.units=r[1];
    if((r=m(/CMD_*([A-Z][A-Z .\-]*?)\s*│/)))o.cmd=r[1].trim();
    if((r=m(/F\/O_*([A-Z][A-Z .\-]*?)\s*│/)))o.fo=r[1].trim();
    if((r=m(/(\d+)\/\s*(\d+)\/\s*(\d+)\/\s*(\d+)\s*│/)))o.pax={m:num(r[1]),f:num(r[2]),c:num(r[3]),i:num(r[4])};
    if((r=m(/TOT PAX:\s*(\d+)/)))o.totPax=num(r[1]);
    if((r=m(/POB:\s*(\d+)/)))o.pob=num(r[1]);
    if((r=m(/CARGO:\s*(\d+)/)))o.cargo=num(r[1]);
    // ATC route (first line + indented continuation lines)
    const ri=L.findIndex(l=>/ATC ROUTE:/.test(l));
    if(ri>=0){let s=segs(L[ri])[1].replace(/^\s*ATC ROUTE:\s*/,'').trim();for(let i=ri+1;i<L.length;i++){const t=(segs(L[i])[1]||'').trim();if(!t||/^[├└]/.test(L[i].trim()))break;s+=' '+t}o.route=s.replace(/\s+/g,' ')}
    // fuel block
    const fuel={};const F=(k,re)=>{const x=m(re);if(x){fuel[k]={time:x[1]||null,fuel:num(x[2])}}};
    F('trip',/│TRIP\s+(\d{2}:\d{2})\s+(\d+)/);F('altn',/│ALTN\s+(\d{2}:\d{2})\s+(\d+)/);F('cont',/│CONT[^│\d]*\d*%?\s+(\d{2}:\d{2})\s+(\d+)/);
    F('final',/│FINAL RSRV\s+(\d{2}:\d{2})\s+(\d+)/);F('taxi',/│TAXI\s+(\d{2}:\d{2})\s+(\d+)/);F('add',/│\s*ADD\s+(\d{2}:\d{2})\s+(\d+)/);
    F('extra',/│EXTRA EST\s+(\d{2}:\d{2})\s+(\d+)/);F('discr',/│DISCR\.\s+(\d{2}:\d{2})\s+(\d+)/);
    if((r=m(/RAMP MREQ\s+(\d+)/)))fuel.rampMreq=num(r[1]);
    if((r=m(/RAMP EST\/ACT\s+(\d+)/)))fuel.rampEst=num(r[1]);
    if((r=m(/USED CALC\/ACT\s+(\d+)/)))fuel.usedCalc=num(r[1]);
    if((r=m(/│TRIP\s+\d{2}:\d{2}\s+\d+\s+\d+\s*\/\s*\d+\s+\d+\s+\S+\s+\d+\s+\S+\s+(\d+)/)))fuel.fmcRes=num(r[1]);
    o.fuel=fuel;
    // weights box
    const w={};for(const l of L)for(const sg of segs(l)){const x=sg.trim().match(/^(BOM|PLD|ZFM|FUEL|TOM|TRIP|ELM)\s+(?:(\d+)\s+)?(\d+)$/);if(x&&!w[x[1]])w[x[1]]={max:num(x[2]),est:num(x[3])}}
    o.weights=w;
    // waypoint log (trip and route to alternate)
    o.wpts=[];o.altRoutes=[];let tgt=null,last=null;
    for(const l of L){
      const t=l.trim();
      if(/^TRIP:\s*$/.test(t)){tgt=o.wpts;continue}
      if(/ROUTE TO ALTERNATE/.test(t)){tgt=[];o.altRoutes.push(tgt);continue}
      if(!tgt)continue;
      if(/Departure\s+Correction/.test(t)){tgt=null;continue}
      if(/RVSM:\s*ALT DIFF/.test(t)){tgt.push({rvsm:true});continue}
      const s=segs(l);if(s.length<10)continue;
      const tm=(s[6]||'').trim().match(/(\S+)\s+(\S+)\s+(\d+)\s+(\d{2}:\d{2})$/);
      const fu=(s[9]||'').trim();
      if(tm&&/^\d+$/.test(fu)){
        const tk=s[1].trim().split(/\s+/);const isFl=x=>/^(\d{2,3}|CLB|DSC)$/.test(x);
        let awy='',fl='',wpt='',freq='';
        if(tk.length>=3&&isFl(tk[1])){[awy,fl,wpt,freq]=[tk[0],tk[1],tk[2],tk[3]||'']}else if(isFl(tk[0])){[fl,wpt,freq]=[tk[0],tk[1]||'',tk[2]||'']}
        const d=(s[3]||'').trim().split(/\s+/);const wd=(s[4]||'').trim();
        last={awy,fl,wpt,freq,name:(s[2]||'').trim(),mora:num(d[0]),mt:num(d[1]),distInt:num(d[d.length-2]),distAcc:num(d[d.length-1]),wind:wd.replace(/\s+\S+$/,'').replace(/\s+/g,''),tas:tm[1],gs:tm[2],tInt:num(tm[3]),tAcc:tm[4],mreq:num(fu)};
        tgt.push(last);
      }else if(last&&/[NS]\d{4}\.\d/.test(s[2]||'')){last.pos=s[2].trim().replace(/\s+/g,' ');const fir=(s[1]||'').trim();if(fir)last.fir=fir}
    }
    o.altRoutes=o.altRoutes.filter(r=>r.some(p=>!p.rvsm));o.altWpts=o.altRoutes[0]||[];
    // alternates list
    // N. FROM-ICAO rank  MORA  TC  DIST  FL  CRZ  W/C  TIME  FUEL, next line = the route in short.
    // W/C is not kept: its minus sign is a soft hyphen that the PDF reader drops, so a head wind would read as tail wind.
    o.alternates=[];L.forEach((l,li)=>{const x=l.match(/│\s*\d\.\s+([A-Z]{4})\W?([A-Z]{4})\s+(\w+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\d{2}:\d{2})\s+(\d+)/);if(!x)return;
      const via=((L[li+1]||'').match(/^\s*│\s+([A-Z0-9][A-Z0-9 ]*?)\s*│\s*$/)||[])[1]||'';
      o.alternates.push({icao:x[2],rank:x[3],mora:num(x[4]),tc:x[5],dist:num(x[6]),fl:num(x[7]),crz:num(x[8]),time:x[10],fuel:num(x[11]),via})});
    // full route to each alternate ("ROUTE TO ALTERNATE: LEBL-LEGE 1st" + "Route: LEBL MAMUK1J MAMUK MAMUK1C LEGE")
    L.forEach((l,li)=>{const x=l.match(/ROUTE TO ALTERNATE:\s*[A-Z]{4}\W?([A-Z]{4})/);if(!x)return;for(let k=li+1;k<li+4&&k<L.length;k++){const y=L[k].match(/Route:\s*(.+?)\s*$/);if(y){const a=o.alternates.find(a=>a.icao===x[1]&&!a.route);if(a)a.route=y[1].replace(/\s+/g,' ');break}}});
    // sunrise / sunset at the alternates ("ALTNs:  LEGE/GRO GIRONA  05:53 06:22 16:41 17:11" = morning twilight, sunrise, sunset, evening twilight)
    {let on=false;for(const l of L){if(/ALTNs:/.test(l))on=true;if(!on)continue;const x=l.match(/([A-Z]{4})\/[A-Z0-9]{3}\s+(.*?)\s+(\d{2}:\d{2})\s+(\d{2}:\d{2})\s+(\d{2}:\d{2})\s+(\d{2}:\d{2})/);if(x){const a=o.alternates.find(a=>a.icao===x[1]);if(a){a.sun=[x[3],x[4],x[5],x[6]];a.name=x[2].trim()}}else if(/[└╘]/.test(l))on=false}}
    out.push(o);
  }
  return out;
}
async function readOfpPdf(file){
  const lib=await loadPdfJs();const data=new Uint8Array(await file.arrayBuffer());
  const doc=await lib.getDocument({data,isEvalSupported:false,disableFontFace:true,useSystemFonts:false}).promise;
  const pages=[];for(let i=1;i<=doc.numPages;i++){const p=await doc.getPage(i);const tc=await p.getTextContent();pages.push(itemsToLines(tc.items))}
  return ofpParse(pages);
}
function regKey(r){return String(r||'').toUpperCase().replace(/[^A-Z0-9]/g,'')}
async function importOfp(file){
  toast('Čtu OFP…');
  let list;try{list=await readOfpPdf(file)}catch(e){openSheet('OFP se nepodařilo načíst',`<div class="warnline warn">${esc(e&&e.message||'Soubor se nepodařilo přečíst.')}</div>`,{focus:false});return}
  if(!list.length){openSheet('V souboru není OFP',`<div class="warnline warn">V PDF jsem nenašel žádný OFP ve formátu NAVsystem. Je to opravdu letový plán?</div>`,{focus:false});return}
  const acOpts=S.acList.map(a=>[a.acId,a.reg]);
  const rows=list.map((o,i)=>{const m=S.acList.find(a=>regKey(a.reg)===regKey(o.reg));const dup=S.ofps[o.ofpId];
    return `<div class="def-row"><label class="check"><input type="checkbox" id="oi-${i}" ${dup?'':'checked'}><span><b class="mono">${esc(o.flt)} · ${esc(o.dep)} → ${esc(o.des)}</b> · ${fmtDate(o.date)} · STD ${esc(o.std)}Z · MREQ ${fmtN(o.fuel.rampMreq)} lbs${dup?' · <span class="ann mute">už nahráno</span>':''}</span></label>
      ${m?`<p class="muted">Letadlo ${esc(m.reg)} (v OFP ${esc(o.reg)})</p><input type="hidden" id="oa-${i}" value="${esc(m.acId)}">`:`<div class="warnline caution">OFP je pro ${esc(o.reg)}, takové letadlo v deníku není. Přiřadit k:</div>${F.sel('oa-'+i,'Letadlo',acOpts,BIND||UI.acId)}`}</div>`}).join('');
  UI.ofpImport=list;
  openSheet(`Nahrát OFP (${list.length})`,`<p class="muted">Z ${esc(file.name)}. Zkontrolujte lety a nahrajte je do deníku.</p>${rows}`,{submit:'Nahrát vybrané',onSubmit:async()=>{
    const items=[];UI.ofpImport.forEach((o,i)=>{if(!chk('oi-'+i))return;const acId=v('oa-'+i);if(!acId)return;const ac2=S.ac[acId];const dd=ofpDefsNow({acId,type:o.type});items.push(['ofp.import',{ofpId:o.ofpId,acId,file:file.name,data:o,defs:dd}])});
    if(!items.length)fail('Nevybrali jste žádný OFP.');
    emit(items);closeSheet();toast(`Nahráno OFP: ${items.length}`);
    // started from "Začít let" / "Přidat let": open the OFP just uploaded for this aircraft (earliest first) – also an older one written up afterwards
    if(UI.ofpAfter){UI.ofpAfter=false;const ac=S.ac[UI.acId];const up=items.map(x=>x[1]).filter(x=>x.acId===UI.acId).map(x=>ofpOf(x.ofpId)).filter(o=>o&&!o.void&&!o.closed&&!ac.legs.some(l=>l.ofpId===o.ofpId)).sort((a,b)=>(a.date+a.std)<(b.date+b.std)?-1:1);const nx=up[0]||(ac&&plannedOfps(ac).sort((a,b)=>(a.date+a.std)<(b.date+b.std)?-1:1)[0]);if(mode()==='crew')UI.crewView='ofp';else UI.tab='ofp';UI.ofpId=nx?nx.ofpId:null;render();window.scrollTo(0,0)}
  }});
}
function ofpOf(id){return S.ofps[id]||null}
// departure ATO = takeoff, destination ATO = landing – typed in one place, shown in the other (a typed value always wins)
/* --- nav log notes: quick entries for level, frequency, heading, or free text --- */
const NOTE_SEP=' · ';
function noteParts(t){return String(t||'').split(NOTE_SEP).map(x=>x.trim()).filter(Boolean)}
function atcLast(o){const d=UI.ofpDirty&&UI.ofpDirty.id===o.ofpId?UI.ofpDirty.data:{};const base=parseHM(ofpVal(o,'w0_ato'))??parseHM(ofpVal(o,'x_off'))??0;let best=null;
  for(const k of new Set(Object.keys(o.fill||{}).concat(Object.keys(d)).filter(k=>/_note$/.test(k))))noteParts(ofpVal(o,k)).forEach((x,i)=>{const m=/^(\d{2}:\d{2}) /.exec(x);if(!m)return;const t=(parseHM(m[1])-base+1440)%1440;if(!best||t>=best.t)best={k,i,t}});
  return best}
function noteBtn(o,key,wpt,LK){const t=ofpVal(o,key);const L=t?atcLast(o):null;const fa=fnList(o).filter(n=>n.to===key);
  return `<button type="button"${self.ETL_ATIS&&ETL_ATIS.nbId?` id="${ETL_ATIS.nbId(o.ofpId,key)}"`:''} class="ofp-notebtn${t||fa.length?'':' empty'}" data-act="ofp-note" data-id="${esc(o.ofpId)}|${esc(key)}|${esc(wpt)}" aria-label="Poznámka ${esc(wpt)}" ${LK?'disabled':''}>${t||fa.length?noteParts(t).map((x,i)=>{const m=/^(\d{2}:\d{2}) (.+)$/.exec(x);return `<span${L&&L.k===key&&L.i===i?' class="last"':''}>${m?`<i>${m[1]}</i>${esc(m[2])}`:esc(x)}</span>`}).join('')+fa.map(n=>`<span class="fn"><i>✎ ${esc(n.t)}</i>${esc(n.x)}</span>`).join(''):'+ pozn.'}</button>`}
/* --- flight notes (fnote): written in the notes window (rail → Poznámka), each with the UTC time and where it belongs –
   the flight ('' by default), a point of the log (its note key: w12_note, u…_note, divert rows) or ATIS / clearance /
   taxi (atisDep, clr…). Kept once, in fnote (JSON); an assigned note is also shown at its place and printed there. --- */
function fnList(o){const v=ofpVal(o,'fnote');if(!v)return [];
  if(v[0]==='['){try{const a=JSON.parse(v);return Array.isArray(a)?a.filter(n=>n&&n.id&&n.x):[]}catch(e){return []}}
  return noteParts(v).map((x,i)=>{const m=/^(\d\d:\d\d) ?(.*)$/.exec(x);return {id:'l'+i,t:m?m[1]:'',x:m?m[2]:x,to:''}})}
const fnTxt=n=>(n.t?n.t+' ':'')+n.x;
const fnAt=(o,key)=>fnList(o).filter(n=>n.to===key).map(fnTxt);
function fnPut(oid,a,label){const o=ofpOf(oid);if(!o||o.closed||o.void)return;RAIL.undo={oid,t:Date.now(),set:[['fnote',ofpVal(o,'fnote')||'']],label};ofpSet(oid,'fnote',a.length?JSON.stringify(a):'')}
// where a note can go, in the order of the page
function fnTargets(o){const T=[{k:'',l:'Let (obecná)',g:''},{k:'atisDep',l:'ATIS DEP',g:'Odlet'},{k:'clr',l:'Clearance',g:'Odlet'},{k:'taxiDep',l:'Taxi DEP',g:'Odlet'}];
  const W=o.wpts||[],XP=ofpXpts(o);W.forEach((p,i)=>{if(p.rvsm)return;T.push({k:'w'+i+'_note',l:p.wpt,g:'Trať'});for(const x of XP.filter(q=>+q.after===i))T.push({k:'u'+x.id+'_note',l:x.wpt+' (ATC)',g:'Trať'})});
  if(ofpVal(o,'dv'))for(const e of document.querySelectorAll(`[data-ofp="${CSS.escape(o.ofpId)}"] .divert .ofp-notebtn[data-act="ofp-note"]`)){const [,k,...w]=e.dataset.id.split('|');T.push({k,l:w.join('|')||'bod',g:'Divert'})}
  T.push({k:'atisArr',l:'ATIS ARR',g:'Přílet'});if(ofpVal(o,'dv'))T.push({k:'atisDiv',l:'ATIS DIV',g:'Přílet'});T.push({k:'clrArr',l:'Příletová clearance',g:'Přílet'},{k:'taxiArr',l:'Taxi ARR',g:'Přílet'});return T}
const fnTag=(o,n,T)=>{if(!n.to)return '';const t=(T||fnTargets(o)).find(x=>x.k===n.to);return t?t.l:(/^w(\d+)_note$/.test(n.to)?((o.wpts||[])[+n.to.slice(1,-5)]||{}).wpt||'':'')};
function fnSelect(o,n,T){const g={};T.forEach(t=>{(g[t.g]=g[t.g]||[]).push(t)});const cur=T.some(t=>t.k===n.to)?n.to:'';
  return `<select data-fn-to="${esc(o.ofpId)}|${esc(n.id)}" aria-label="Kam poznámka patří">${Object.entries(g).map(([gl,a])=>{const op=a.map(t=>`<option value="${esc(t.k)}"${t.k===cur?' selected':''}>${esc(t.l)}</option>`).join('');return gl?`<optgroup label="${esc(gl)}">${op}</optgroup>`:op}).join('')}</select>`}
function fnRowsHTML(o){const a=fnList(o).slice().reverse(),T=fnTargets(o);if(!a.length)return '<p class="muted">Zatím žádné poznámky.</p>';
  return a.map(n=>`<div class="fn-row"><span class="mono fn-t">${esc(n.t)}</span><span class="fn-x">${esc(n.x)}</span>${fnSelect(o,n,T)}<button type="button" class="btn sm fn-del" data-act="fn-del" data-id="${esc(o.ofpId)}|${esc(n.id)}" aria-label="Smazat poznámku">×</button></div>`).join('')}
// the notes window: a new note on the iPad keyboard (with the UTC time, belongs to the flight), the list newest first,
// where each one belongs (the flight, a point, ATIS, clearance, taxi) and ×
function openNotes(oid){const o=ofpOf(oid);if(!o||o.closed||o.void)return;
  openSheet('Poznámky letu',`<div class="fn-new"><input type="text" id="fn-in" data-fn-o="${esc(oid)}" placeholder="Nová poznámka" autocomplete="off" spellcheck="false" enterkeyhint="done" aria-label="Nová poznámka"><button type="button" class="btn primary" data-act="fn-add" data-id="${esc(oid)}">Přidat</button></div>
    <p class="muted" style="font-size:.86rem;margin:6px 0 12px">Zapíše se s časem UTC k letu. V nabídce u poznámky ji jde přiřadit k bodu trati, ATIS, clearance nebo taxi – pak je vidět i tam a v PDF.</p>
    <div id="fn-list" data-fn-o="${esc(oid)}">${fnRowsHTML(o)}</div>`);
  const i=document.getElementById('fn-in');if(i)setTimeout(()=>i.focus(),60)}
function fnRefresh(oid){const o=ofpOf(oid),l=document.getElementById('fn-list');if(o&&l&&l.dataset.fnO===oid)l.innerHTML=fnRowsHTML(o);render()}
function fnAdd(oid){const o=ofpOf(oid),i=document.getElementById('fn-in');if(!o||!i)return;const x=i.value.trim();if(!x){i.focus();return}
  const n={id:Date.now().toString(36)+Math.random().toString(36).slice(2,5),t:nowHM(),x,to:''};fnPut(oid,fnList(o).concat(n),fnTxt(n));i.value='';i.focus();fnRefresh(oid)}
function fnDel(id){const k=id.lastIndexOf('|'),oid=id.slice(0,k),nid=id.slice(k+1),o=ofpOf(oid);if(!o)return;const a=fnList(o),n=a.find(x=>x.id===nid);if(!n)return;
  fnPut(oid,a.filter(x=>x.id!==nid),'smazáno: '+fnTxt(n));fnRefresh(oid)}
function fnTo(id,to){const k=id.lastIndexOf('|'),oid=id.slice(0,k),nid=id.slice(k+1),o=ofpOf(oid);if(!o)return;const a=fnList(o),n=a.find(x=>x.id===nid);if(!n)return;
  n.to=to;const tg=fnTag(o,n);fnPut(oid,a,fnTxt(n)+(tg?' → '+tg:' → let'));fnRefresh(oid)}
// the overview at the bottom of the OFP page (every phase): the notes in time order with where they belong
function fnOverview(o,LK){const a=fnList(o),T=a.length?fnTargets(o):[];
  if(!a.length)return LK?'<p class="muted">Bez poznámek.</p>':`<button type="button" class="btn" data-act="fn-open" data-id="${esc(o.ofpId)}">+ Poznámka</button>`;
  const rows=a.map(n=>{const tg=fnTag(o,n,T);return `<span class="fn-ov-r"><i class="mono">${esc(n.t)}</i>${esc(n.x)}${tg?` <em>→ ${esc(tg)}</em>`:''}</span>`}).join('');
  return LK?`<div class="fn-ov">${rows}</div>`:`<button type="button" class="fn-ov" data-act="fn-open" data-id="${esc(o.ofpId)}">${rows}<span class="fn-ov-e">Upravit poznámky ›</span></button>`}
// ATC instructions in flight: the row "TEĎ" sits after the point flown last (by ATO, or by ETO when ATO is missing);
// what is written there goes to that point's note with the UTC time
/* --- side rail of the flight phase: one place for what is written in flight – ATC, over a point now, fuel, a note.
   Only a shortcut: every field stays on the page and works as before. Its targets come from the page itself – the TEĎ
   row (main log or divert) and the ATO fields – so it writes exactly where the table would. Right or left by the pilot's
   own account setting (user.prefs.rail); on a narrow screen it is a bar at the bottom. --- */
const RAIL={undo:null};
function railSide(){const u=me();return u&&u.prefs&&u.prefs.rail==='left'?'L':'R'}
function railWrap(o,html,LK){if(LK)return html;const oid=esc(o.ofpId);
  return `<div class="rail-wrap rail-${railSide()}"><div class="rail-main">${html}</div><aside class="orail" data-rail="${oid}" aria-label="Zápis za letu">
    <div class="r-clk mono">${nowHM()}<small>Z</small></div>
    <div class="r-nx"><span class="label">Další bod</span><b class="mono">–</b><span class="mono muted r-eto"></span></div>
    <button type="button" class="btn primary r-b r-atc" data-act="rail-atc" data-id="${oid}">ATC<small></small></button>
    <button type="button" class="btn r-b r-ato" data-act="rail-ato" data-id="${oid}" hidden><span>✓ <span class="r-w">Nad </span><b class="mono"></b><span class="r-w"> teď</span></span></button>
    <button type="button" class="btn r-b r-fuel" data-act="rail-fuel" data-id="${oid}" hidden>Palivo<small></small></button>
    <button type="button" class="btn r-b r-note" data-act="rail-note" data-id="${oid}">Poznámka<small></small></button>
    <div class="r-go"><span class="label">Přejít</span><div class="r-gl"></div></div>
    <div class="r-last"></div>
  </aside></div>`}
const railBox=o=>{const c=document.querySelector(`[data-ofp="${CSS.escape(o.ofpId)}"]`);return c&&c.querySelector(ofpVal(o,'dv')?'.divert':'#ofps-route')};
// where ATC and a note go: the point of the TEĎ row; without it (landed, no TEĎ yet) the last point flown, after landing the last one
function railAt(o){const c=document.querySelector(`[data-ofp="${CSS.escape(o.ofpId)}"]`);if(!c)return null;
  const b=c.querySelector('.nowrow [data-act="ofp-atc"]');
  if(b){let [,key,wp,...lb]=b.dataset.id.split('|');let lbl=lb.join('|');const m=/^w(\d+)_note$/.exec(key);
    if(m){const i=ofpNowIdx(o);if(i>=0&&+m[1]!==i){key='w'+i+'_note';wp=o.wpts[i].wpt;lbl=ofpNowLbl(o,i)}}return {key,wp,lbl}}
  const box=railBox(o);const nb=box?[...box.querySelectorAll('.ofp-notebtn[data-act="ofp-note"]')]:[];if(!nb.length)return null;
  const landed=ofpLanded(o);let pick=nb[landed?nb.length-1:0];
  if(!landed)nb.forEach(e=>{const tr=e.closest('tr'),a=tr&&tr.querySelector('input[data-of$="_ato"]');if(a&&a.value.trim())pick=e});
  const [,key,...w]=pick.dataset.id.split('|');const wp=w.join('|');return {key,wp,lbl:wp}}
// the next point to fly (first empty ATO after the last one written) and the point for fuel (the one before it – flown or abeam)
function railNext(o){const box=railBox(o);if(!box)return {};const ins=[...box.querySelectorAll('tr input[data-of$="_ato"]')];
  // the departure counts as flown (as for the TEĎ row): the first point offered is the one after it
  let lf=-1;ins.forEach((e,i)=>{if(e.value.trim())lf=i});if(lf<0&&!ofpVal(o,'dv')&&ins.length&&ins[0].dataset.of==='w0_ato')lf=0;let ni=-1;for(let i=lf+1;i<ins.length;i++)if(!ins[i].disabled){ni=i;break}
  // the same point as the magenta row of the log (it goes by the time when an ATO was not written)
  {const m=box.querySelector('tr.nexttgt input[data-of$="_ato"]');const k=m?ins.indexOf(m):-1;if(k>=0&&!m.disabled&&!m.value.trim())ni=k}
  const info=i=>{const e=ins[i],tr=e.closest('tr'),b=tr.querySelector('b.mono'),w=tr.querySelector('input[data-of$="_wpt"]'),f=tr.querySelector('input[data-of$="_fuel"]');
    return {el:e,of:e.dataset.of,wpt:(b&&b.textContent.trim())||(w&&w.value.trim())||'bod',eto:e.dataset.eto||'',fuel:f&&!f.disabled?f.dataset.of:null,abeam:e.disabled}};
  const next=ni>=0?info(ni):null,fi=ni>=0?ni-1:lf,fuel=fi>=0?info(fi):null;return {next,fuel:fuel&&fuel.fuel?fuel:null}}
const railGoList=o=>{const n=fnList(o).length;return [['atisDep','ATIS DEP'],['clr','Clearance'],['taxiDep','Taxi DEP'],['route','Trať'],['atisArr','ATIS ARR'],...(ofpVal(o,'dv')?[['atisDiv','ATIS DIV']]:[]),['clrArr','Clr ARR'],['taxiArr','Taxi ARR'],['land','Přistání'],['notes',n?`Poznámky (${n})`:'Poznámky']]};
function railDone(o,k){if(k==='notes')return false;if(k==='route')return ofpLanded(o);if(k==='land')return !!(o.leg&&o.leg.state==='closed')||!!(ofpVal(o,'x_on')&&ofpVal(o,'x_in'));return !!ofpVal(o,k)}
function railWp(o,key){if(key==='fnote')return '';const m=/^w(\d+)_note$/.exec(key);if(m)return (o.wpts[+m[1]]||{}).wpt||'';const e=self.ETL_ATIS&&ETL_ATIS.nbId?document.getElementById(ETL_ATIS.nbId(o.ofpId,key)):null;return e?e.dataset.id.split('|').slice(2).join('|'):''}
const railUndoOn=o=>RAIL.undo&&RAIL.undo.oid===o.ofpId&&Date.now()-RAIL.undo.t<120000?RAIL.undo:null;
function railSync(){const r=document.querySelector('.orail');if(!r||!r.isConnected)return;const o=ofpOf(r.dataset.rail);if(!o||o.closed||o.void)return;
  const q=x=>r.querySelector(x);q('.r-clk').innerHTML=nowHM()+'<small>Z</small>';
  const at=railAt(o),{next,fuel}=railNext(o),landed=ofpLanded(o);
  q('.r-nx b').textContent=next&&!landed?next.wpt:landed?'přistáno':'–';q('.r-eto').textContent=next&&!landed&&next.eto?'ETO '+next.eto:'';
  const fc=fnList(o).length;q('.r-atc small').textContent=at?'k '+at.wp:'do poznámek';q('.r-note small').textContent=fc?`přehled · ${fc}`:'přehled';
  const ab=q('.r-ato');ab.hidden=!next||landed;if(next)ab.querySelector('b').textContent=next.wpt;
  q('.r-fuel').hidden=!fuel;q('.r-fuel small').textContent=fuel?fuel.wpt+(fuel.abeam?' abeam':''):'';
  q('.r-gl').innerHTML=railGoList(o).map(([k,t])=>{const d=railDone(o,k);return `<button type="button" class="r-g${d?' ok':''}" data-act="rail-go" data-id="${esc(o.ofpId)}|${k}">${d?'✓ ':''}${t}</button>`}).join('');
  const u=railUndoOn(o);let last='';
  if(u)last=`<span class="muted">Naposledy</span><span>${esc(u.label)}</span><button type="button" class="linkbtn" data-act="rail-undo" data-id="${esc(o.ofpId)}">Zpět</button>`;
  else{const L=atcLast(o);if(L){const x=noteParts(ofpVal(o,L.k))[L.i]||'',w=railWp(o,L.k);last=`<span class="muted">Poslední</span><span>${esc(x)}${w?' · '+esc(w):''}</span>`}}
  q('.r-last').innerHTML=last}
// ✓ over the point now: its ATO = the time now, then its fuel on the keypad (can stay empty)
function railAto(oid){const o=ofpOf(oid);if(!o||o.closed||o.void)return;const {next}=railNext(o);if(!next)return;
  const el=next.el,prev=el.value,v=nowHM();el.value=v;el.dispatchEvent(new Event('input',{bubbles:true}));t4Commit(el);
  RAIL.undo={oid,t:Date.now(),set:[[next.of,prev]],label:'ATO '+next.wpt+' '+v};render();
  if(next.fuel)railFocus(oid,next.fuel)}
function railFocus(oid,of){const f=document.querySelector(`[data-ofp="${CSS.escape(oid)}"] input[data-of="${CSS.escape(of)}"]`);if(!f)return;
  f.scrollIntoView({block:'center'});f.focus();if(self.ETL_ATIS&&ETL_ATIS.openNum&&f.matches('input.npad'))ETL_ATIS.openNum(f)}
function railFuel(oid){const o=ofpOf(oid);if(!o)return;const {fuel}=railNext(o);if(fuel)railFocus(oid,fuel.fuel)}
function railGo(id){const i=id.lastIndexOf('|'),oid=id.slice(0,i),k=id.slice(i+1);const o=ofpOf(oid);if(!o)return;const c=document.querySelector(`[data-ofp="${CSS.escape(oid)}"]`);if(!c)return;
  if(self.ETL_ATIS&&ETL_ATIS.FIELDS&&ETL_ATIS.FIELDS[k]){const e=document.getElementById(ETL_ATIS.domId(o,k));if(!e)return;
    if(!railDone(o,k))ETL_ATIS.openField(oid,k);else e.scrollIntoView({block:'center'});return}
  const e=k==='route'?(c.querySelector('#ofps-route tr.nexttgt')||c.querySelector('#ofps-route')):k==='land'?c.querySelector('#ofps-land'):null;if(k==='notes'){openNotes(oid);return}if(e)e.scrollIntoView({block:k==='route'?'center':'start'})}
function railUndo(oid){const u=RAIL.undo;if(!u||u.oid!==oid)return;u.set.forEach(([k,v])=>ofpSet(oid,k,v));RAIL.undo=null;render();toast('Vráceno: '+u.label)}
function railAtc(oid,note){if(note){openNotes(oid);return}const o=ofpOf(oid);if(!o||o.closed||o.void)return;const t=railAt(o);
  if(!t){const n=document.querySelector(`[data-ofp="${CSS.escape(oid)}"] [data-of="notes"]`);if(n){n.scrollIntoView({block:'center'});n.focus()}return}
  const cur=document.querySelector(`[data-ofp="${CSS.escape(oid)}"] .nowrow [data-act="ofp-atc"]`);if(cur&&cur.dataset.id.split('|')[1]!==t.key&&/^w\d+_note$/.test(t.key))render();
  if(self.ETL_ATIS&&ETL_ATIS.openAtc)ETL_ATIS.openAtc(oid,t.key,t.lbl,atcPts(o,t.key),t.wp,note);else openNoteEditor(oid,t.key,t.wp)}
function nowRow(o,key,wpt,label,cols){return `<tr class="nowrow"><td colspan="${cols}"><div class="nowin"><span class="nowtag">▶ TEĎ</span><span class="mono">${esc(label)}</span><button type="button" class="btn sm primary" data-act="ofp-atc" data-id="${esc(o.ofpId)}|${esc(key)}|${esc(wpt)}|${esc(label)}">+ ATC instrukce</button><span class="muted">zapíše se k ${esc(wpt)} s časem UTC</span></div></td></tr>`}
// ATO typed as minutes only, like on paper ("40"): the hour comes from the ETO of that point – the time with those
// minutes nearest to it (ETO 11:01, typed 59 → 10:59; ETO 12:58, typed 01 → 13:01). Without an ETO: the first such
// time after the previous ATO (or the takeoff), and with nothing to go by the one nearest to now.
function atoFromMin(o,key,mm,el){
  if(!o||!(mm>=0&&mm<=59))return null;const fmt=t=>{t=((t%1440)+1440)%1440;return pad(Math.floor(t/60))+':'+pad(t%60)};
  const near=ref=>{let best=null;for(const h of [-1,0,1]){const t=(Math.floor(ref/60)+h)*60+mm;if(best==null||Math.abs(t-ref)<Math.abs(best-ref))best=t}return fmt(best)};
  const after=ref=>{let t=Math.floor(ref/60)*60+mm;if(t<ref)t+=60;return fmt(t)};
  const m=/^w(\d+)_ato$/.exec(key);
  if(m){const {W,etoAdj,atd}=ofpCalc(o);const i=+m[1];const eto=W[i]?parseHM(etoAdj(W[i].tAcc,i)):null;if(eto!=null)return near(eto);
    let prev=atd;for(let k=0;k<i;k++){const a=parseHM(ofpVal(o,'w'+k+'_ato'));if(a!=null&&W[k]&&!W[k].rvsm)prev=a}if(prev!=null)return after(prev)}
  else if(el){const tb=el.closest('tbody');const ins=tb?[...tb.querySelectorAll('input[data-of$="_ato"]')]:[];let prev=null;for(const x of ins){if(x===el)break;const a=parseHM(x.value);if(a!=null)prev=a}
    if(prev==null)prev=parseHM(ofpVal(o,'dv_start'));if(prev!=null)return after(prev)}
  return near(parseHM(nowHM()))}
function ofpLanded(o){const l=o.leg;return !!(l&&l.state==='closed')||parseHM(ofpVal(o,'x_on'))!=null}
// points ahead of a note, offered after DCT on the keypad
function atcPts(o,key){if(!o)return [];let m=/^w(\d+)_note$/.exec(key);const ok=p=>p&&p.wpt&&!p.rvsm&&!/^TO[CD]$/.test(p.wpt);
  if(m){const {S,skip,xskip}=dctState(o);const a=S.findIndex(q=>q.k==='w'&&q.i===+m[1]);return S.filter((q,n)=>n>a&&!(q.k==='w'?skip.has(q.i):xskip.has(q.id))&&ok(q)).map(q=>q.wpt).slice(0,12)}
  m=/^(a|b\d+_)(\d+)_note$/.exec(key);if(m){const r=divRoute(o);return r?r.wpts.map((p,j)=>j>+m[2]&&ok(p)?p.wpt:null).filter(Boolean).slice(0,12):[]}
  return []}
// "DCT BISBA" written on the keypad shortens the route like the DCT button, when BISBA is a point ahead
function atcDone(oid,key,t){const o=ofpOf(oid);if(o){const ps=noteParts(ofpVal(o,key));RAIL.undo={oid,t:Date.now(),set:[[key,ps.slice(0,-1).join(NOTE_SEP)]],label:(ps[ps.length-1]||t)+(railWp(o,key)?' · '+railWp(o,key):'')}}
  // a direct changes the log (skipped points, ETO): drawn again at once
  if(atcDct(oid,key,t))render();else railSync()}
// DCT RAPET (THEN ARPEG …): a direct to each point in turn, each from the one before – the points between are skipped
function atcDct(oid,key,t){const m=/(?:^| )DCT ([A-Z0-9]{2,7})(?= |$)/.exec(t);const k=/^w(\d+)_note$/.exec(key);if(!m||!k)return;
  const o=ofpOf(oid);if(!o||o.closed||o.void||ofpVal(o,'dv'))return;
  const chain=[m[1]],re=/ THEN (?:DCT )?([A-Z0-9]{2,7})(?= |$)/y;let pos=m.index+m[0].length,r;
  for(;;){re.lastIndex=pos;r=re.exec(t);if(!r)break;chain.push(r[1]);pos=re.lastIndex}
  const at=+k[1];let org=null,done=false;
  for(const w of chain){const {S,skip,xskip}=dctState(o),lp=ofpCalc(o).lastPassed;
    const base=org?seqAt(S,org):S.findIndex(q=>q.k==='w'&&q.i===Math.max(lp,at));
    const tg=S.find((q,n)=>n>base&&!(q.k==='w'?skip.has(q.i):xskip.has(q.id))&&q.wpt===w);if(!tg)break;const pre=seqKey(tg);
    if(!ofpVal(o,pre+'_dct')){if(RAIL.undo&&RAIL.undo.oid===oid)RAIL.undo.set.push(...DCT_SF.map(sf=>[pre+sf,ofpVal(o,pre+sf)||'']));dctSet(oid,tg,org||dctOrigin(o,tg,at));done=true}
    org=tg}
  return done}
// direct from the last point with an ATO – or from the leg the instruction was written at, when that is further on
// where a direct to t starts: the last point written (ATO) before it – or the point of the TEĎ row (at), if that is later
function dctOrigin(o,t,at){const {S,skip,xskip}=dctState(o);const st=seqAt(S,t);if(st<=0)return null;let so=0;
  S.forEach((q,k)=>{if(k<st&&!(q.k==='w'?skip.has(q.i):xskip.has(q.id))&&parseHM(ofpVal(o,seqKey(q)+'_ato'))!=null)so=k});
  // the TEĎ point may be one left out by a direct being flown: the new direct then starts where that one does
  if(at!=null&&at>=0){let a=S.findIndex(q=>q.k==='w'&&q.i===at);while(a>0&&(S[a].k==='w'?skip.has(S[a].i):xskip.has(S[a].id)))a--;if(a>so&&a<st)so=a}
  return S[so]}
const DCT_SF=['_dct','_dctFrom','_dctFromX'];
function dctSet(oid,t,org){if(!org||!t)return;const pre=seqKey(t);
  ofpSet(oid,pre+'_dct','1');ofpSet(oid,pre+'_dctFrom',String(org.k==='w'?org.i:org.after));ofpSet(oid,pre+'_dctFromX',org.k==='x'?org.id:'');
  toast(`Direct to ${t.wpt} z ${org.wpt}`)}
function ofpDct(oid,i,at){const o=ofpOf(oid);if(!o)return;const t={k:'w',i,wpt:o.wpts[i].wpt};dctSet(oid,t,dctOrigin(o,t,at))}
// the DCT button of a point: direct now (from where the aircraft is), a new routing from a later point, or leave out just this point
function openDct(oid,spec){const o=ofpOf(oid);if(!o||o.closed||o.void)return;const {S,skip,xskip}=dctState(o);const t=seqOf(S,spec);if(!t)return;
  const st=seqAt(S,t),sk=q=>q.k==='w'?skip.has(q.i):xskip.has(q.id);const def=dctOrigin(o,t,ofpNowIdx(o));if(!def)return;const so=seqAt(S,def);
  const mid=S.slice(so+1,st).filter(q=>!sk(q)&&!/^TO[CD]$/.test(q.wpt));
  const prev=S.slice(0,st).reverse().find(q=>!sk(q)),nx=S.slice(st+1).find(q=>!sk(q)&&!/^TO[CD]$/.test(q.wpt));
  const go=(tg,org,lab,sub,cls)=>`<button type="button" class="${cls||'btn'} dct-opt" data-act="dct-go" data-id="${esc(oid)}|${seqSpec(tg)}|${seqSpec(org)}">${lab}${sub?`<small>${sub}</small>`:''}</button>`;
  openSheet('Direct na '+t.wpt,`<div class="dct-sheet">
    ${go(t,def,'Direct na <b class="mono">'+esc(t.wpt)+'</b> teď','z '+esc(def.wpt),'btn primary')}
    ${mid.length?`<p class="label">Nová trať: direct na ${esc(t.wpt)} až od bodu</p><div class="chips">${mid.map(q=>go(t,q,'<b class="mono">'+esc(q.wpt)+'</b>','','btn sm')).join('')}</div>
      <p class="muted" style="font-size:.86rem">Vybraný bod zůstane, body mezi ním a ${esc(t.wpt)} se vynechají.</p>`:''}
    ${t.k==='w'&&prev&&nx?`<p class="label">Nová trať bez bodu ${esc(t.wpt)}</p>${go(nx,prev,'Vynechat jen <b class="mono">'+esc(t.wpt)+'</b>',esc(prev.wpt)+' → '+esc(nx.wpt))}`:''}
  </div>`)}
// 133355 → 133,355 · 13335 → 133,35 · also accepts 133.355 / 133,355
// the leading 1 may be left out (33355 → 133,355; 230 → 123,00), like on the keypad
function fmtFreq(x){let t=String(x||'').trim().replace(/\s/g,'');if(/^[23]/.test(t)||/^1[89]/.test(t))t='1'+t;const m=t.match(/^(\d{3})[.,]?(\d{0,3})$/);if(!m)return null;const mhz=+m[1];if(mhz<108||mhz>137)return null;return m[1]+','+m[2].padEnd(2,'0')}
function fmtLevel(x,fl){const t=String(x||'').replace(/\s/g,'');if(!/^\d+$/.test(t))return null;const n=+t;
  if(fl){if(n<10||n>600)return null;return 'FL'+String(n).padStart(3,'0')}
  if(n<100||n>60000)return null;return String(n)}
function fmtHdg(x){const t=String(x||'').trim();if(!/^\d{1,3}$/.test(t))return null;const n=+t;if(n>360)return null;return 'HDG '+String(n===0?360:n).padStart(3,'0')}
function openNoteEditor(ofpId,key,wpt){
  const o=ofpOf(ofpId);if(!o||o.closed||o.void)return;UI.noteEd={ofpId,key,wpt,fl:false,tab:'alt'};
  const tabs=[['alt','FL / ALT'],['freq','FREQ'],['hdg','HDG'],['txt','Text']];
  openSheet('Poznámka – '+wpt,`<div id="note-cur"></div>
    <div class="ntabs" role="tablist">${tabs.map(([k,l])=>`<button type="button" class="ntab${k==='alt'?' on':''}" data-act="note-tab" data-id="${k}">${l}</button>`).join('')}</div>
    <div class="note-pane" data-pane="alt"><div class="note-in"><button type="button" class="nfl" id="n-flbtn" data-act="note-fl" aria-pressed="false">FL</button><input type="text" id="n-alt" inputmode="numeric" maxlength="5" autocomplete="off" placeholder="výška ft, např. 4000"></div>
      <div class="note-acts"><button type="button" class="btn big" data-act="note-add" data-id="alt|up">CLB ↑</button><button type="button" class="btn big" data-act="note-add" data-id="alt|down">DESC ↓</button></div></div>
    <div class="note-pane" data-pane="freq" hidden><div class="note-in"><input type="text" id="n-freq" inputmode="numeric" maxlength="7" autocomplete="off" placeholder="např. 33355 → 133,355"></div>
      <div class="note-acts"><button type="button" class="btn big" data-act="note-add" data-id="freq|">Přidat frekvenci</button></div></div>
    <div class="note-pane" data-pane="hdg" hidden><div class="note-in"><span class="nfl static">HDG</span><input type="text" id="n-hdg" inputmode="numeric" maxlength="3" autocomplete="off" placeholder="0–360"></div>
      <div class="note-acts three"><button type="button" class="btn big" data-act="note-add" data-id="hdg|left">← vlevo</button><button type="button" class="btn big" data-act="note-add" data-id="hdg|">Přidat</button><button type="button" class="btn big" data-act="note-add" data-id="hdg|right">vpravo →</button></div></div>
    <div class="note-pane" data-pane="txt" hidden><div class="note-in"><input type="text" id="n-txt" maxlength="60" autocomplete="off" placeholder="libovolná poznámka"></div>
      <div class="note-acts"><button type="button" class="btn big" data-act="note-add" data-id="txt|">Přidat poznámku</button></div></div>
    <p class="form-err" id="n-err" hidden></p>`,{submit:'Hotovo',focus:false,onSubmit:async()=>{UI.noteEd=null;closeSheet();render()}});
  noteCur();setTimeout(()=>{const i=document.getElementById('n-alt');if(i)i.focus()},50);
}
function noteCur(){const e=UI.noteEd;if(!e)return;const o=ofpOf(e.ofpId);const parts=noteParts(ofpVal(o,e.key));const el=document.getElementById('note-cur');if(!el)return;
  el.innerHTML=parts.length?`<p class="label">Zapsáno u ${esc(e.wpt)}</p><div class="note-chips">${parts.map((x,i)=>`<span class="note-chip">${esc(x)}<button type="button" data-act="note-del" data-id="${i}" aria-label="Smazat ${esc(x)}">×</button></span>`).join('')}</div>`:'<p class="muted" style="margin:0">Zatím bez poznámky.</p>'}
function noteSave(parts){const e=UI.noteEd;ofpSet(e.ofpId,e.key,parts.join(NOTE_SEP));noteCur()}
function noteAction(act,id){const e=UI.noteEd;if(!e)return;const o=ofpOf(e.ofpId);const err=document.getElementById('n-err');const bad=m=>{if(err){err.textContent=m;err.hidden=false}};if(err)err.hidden=true;
  if(act==='note-tab'){document.querySelectorAll('#sheet .ntabs .ntab').forEach(b=>b.classList.toggle('on',b.dataset.id===id));document.querySelectorAll('#sheet .note-pane').forEach(p=>p.hidden=p.dataset.pane!==id);e.tab=id;
    const inp=document.querySelector(`#sheet .note-pane[data-pane="${id}"] input`);if(inp)inp.focus();return}
  if(act==='note-fl'){e.fl=!e.fl;const b=document.getElementById('n-flbtn');b.classList.toggle('on',e.fl);b.setAttribute('aria-pressed',String(e.fl));const i=document.getElementById('n-alt');i.placeholder=e.fl?'hladina, např. 240':'výška ft, např. 4000';i.maxLength=e.fl?3:5;i.focus();return}
  const parts=noteParts(ofpVal(o,e.key));
  if(act==='note-del'){parts.splice(+id,1);noteSave(parts);return}
  const [kind,dir]=id.split('|');let t=null;
  if(kind==='alt'){t=fmtLevel(v('n-alt'),e.fl);if(!t)return bad(e.fl?'Hladinu zadejte číslem, např. 240.':'Výšku zadejte ve stopách, např. 4000 (pro hladinu stiskněte FL).');t+=dir==='up'?' ↑':' ↓';document.getElementById('n-alt').value=''}
  if(kind==='freq'){t=fmtFreq(v('n-freq'));if(!t)return bad('Frekvenci zadejte číslicemi, např. 33355 (= 133,355).');document.getElementById('n-freq').value=''}
  if(kind==='hdg'){t=fmtHdg(v('n-hdg'));if(!t)return bad('Kurz zadejte jako 0–360.');if(dir==='left')t+=' ←';if(dir==='right')t+=' →';document.getElementById('n-hdg').value=''}
  if(kind==='txt'){t=v('n-txt').replace(/\s*·\s*/g,' ');if(!t)return bad('Napište poznámku.');document.getElementById('n-txt').value=''}
  parts.push(t);noteSave(parts);toast('Přidáno: '+t)}
function ofpTimeLink(o,k,d){
  if(!o.wpts||!o.wpts.length||!/^(w\d+_ato|[ab]\d*_?\d+_ato|x_off|x_on)$/.test(k))return '';
  const raw=x=>{const v=x in d?d[x]:o.fill[x];return v!=null&&parseHM(v)!=null?normHM(v):''};
  const lastIdx=A=>{let r=-1;A.forEach((p,i)=>{if(!p.rvsm)r=i});return r};
  const dv=!!raw('dv')||!!(d.dv!=null?d.dv:o.fill.dv);
  const destKey=()=>{if(!dv)return 'w'+lastIdx(o.wpts)+'_ato';const r=divRoute(o);if(!r)return '';const pre=r.i>0?'b'+r.i+'_':'a';return pre+lastIdx(r.wpts)+'_ato'};
  const l=o.leg;
  if(k==='w0_ato')return raw('x_off')||raw('atd')||(l&&parseHM(l.off)!=null?normHM(l.off):'');
  if(k==='x_off')return raw('w0_ato');
  if(k==='x_on'){const dk=destKey();return dk?raw(dk):''}
  if(k===destKey())return raw('x_on')||(l&&l.state==='closed'&&parseHM(l.on)!=null?normHM(l.on):'');
  return ''}
function ofpDateTxt(o){const l=o.leg;if(l&&l.date&&l.date!==o.date)return `${fmtDate(l.date)} <span class="muted" style="font-size:.85em">(plán ${fmtDate(o.date)})</span>`;return fmtDate(o.date)}
function parsePos(p){const m=String(p||'').match(/([NS])(\d{2})(\d{2}\.\d)\s+([EW])(\d{3})(\d{2}\.\d)/);if(!m)return null;const la=(+m[2]+ +m[3]/60)*(m[1]==='S'?-1:1),lo=(+m[5]+ +m[6]/60)*(m[4]==='W'?-1:1);return {la,lo}}
function gcNm(a,b){const r=x=>x*Math.PI/180;const dla=r(b.la-a.la),dlo=r(b.lo-a.lo);const h=Math.sin(dla/2)**2+Math.cos(r(a.la))*Math.cos(r(b.la))*Math.sin(dlo/2)**2;return 2*3440.065*Math.asin(Math.sqrt(h))}
function ofpRules(type){const out={};const rs=(S.cfg.ofpRules||[]).filter(r=>r&&OFP_FL[r.k]);
  for(const r of rs.filter(r=>!r.type))out[r.k]={def:r.def||'',max:r.max||''};
  for(const r of rs.filter(r=>r.type&&r.type===type)){const o=out[r.k]||(out[r.k]={def:'',max:''});if(r.def)o.def=r.def;if(r.max)o.max=r.max}
  return out}
function ofpType(o){const a=S.ac[o.acId];return (a&&a.type)||o.type||''}
function ofpDefsNow(o){const r=ofpRules(ofpType(o));const d={};for(const k in r)if(r[k].def!=='')d[k]=r[k].def;return d}
function ofpDefs(o){return o.defs||(o.closed||o.void?{}:ofpDefsNow(o))}
const OFP_LEGFUEL={f_up:'fuelUp',f_blk:'fuelBlk',f_min:'fuelMin'};
function ofpVal(o,k){const d=UI.ofpDirty&&UI.ofpDirty.id===o.ofpId?UI.ofpDirty.data:{};if(k in d)return d[k];if(o.fill[k]!=null)return o.fill[k];
  {const t=ofpTimeLink(o,k,d);if(t)return t}
  if(k==='o_oilL'||k==='o_oilR'){const pd=ofpOilPending(o);if(pd)return String(k==='o_oilL'?pd.l:pd.r);const lo=o.leg&&parseOil(o.leg.oil);if(lo)return String(k==='o_oilL'?lo.l:lo.r);const xo=parseOil(o.fill.x_oil);if(xo)return String(k==='o_oilL'?xo.l:xo.r)}
  if(OFP_LEGFUEL[k]&&o.leg&&o.leg[OFP_LEGFUEL[k]]!=null)return String(o.leg[OFP_LEGFUEL[k]]);
  const df=ofpDefs(o)[k];return df==null?'':df}
// limit for a field: from settings, and the OFP's own max weights
function ofpMax(o,k){const w=o.weights||{};const lim=[];const r=ofpRules(ofpType(o))[k];if(r&&num(r.max)!=null)lim.push(num(r.max));
  if(k==='to_w'&&w.TOM&&w.TOM.max)lim.push(w.TOM.max);if(k==='ld_w'&&w.ELM&&w.ELM.max)lim.push(w.ELM.max);return lim.length?Math.min(...lim):null}
function ofpOver(o){const out=[];for(const [k,lb,n] of OFP_FIELDS){if(!n)continue;const mx=ofpMax(o,k),v=num(ofpVal(o,k));if(mx!=null&&v!=null&&v>mx)out.push(`${lb} ${fmtN(v)} > max ${fmtN(mx)}`)}return out}
function ofpFlush(){
  const d=UI.ofpDirty;clearTimeout(ofpFlush.t);if(!d||!Object.keys(d.data).length)return;UI.ofpDirty=null;
  SEQ++;const u=me();const ev={id:rid('ev'),type:'ofp.fill',p:{ofpId:d.id,data:d.data},at:new Date().toISOString(),n:0,by:u?u.id:'system',bn:u?u.name:'Systém',dev:DEV,seq:SEQ};
  addEv(ev);OUT.push(ev.id);persist();
  // the newest record, on an OFP that is here: applied directly instead of replaying the whole log
  const o=S.ofps[d.id];if(ORD&&ORD[ORD.length-1]===ev&&o){Object.assign(o.fill,d.data);S.list.push(ev);S.out.add(ev.id)}else rebuild();
  softRender();flush();
}
function ofpSet(id,k,val){const oo=ofpOf(id);if(oo&&(oo.closed||oo.void))return;if(!UI.ofpDirty||UI.ofpDirty.id!==id){ofpFlush();UI.ofpDirty={id,data:{}}}UI.ofpDirty.data[k]=val;clearTimeout(ofpFlush.t);ofpFlush.t=setTimeout(ofpFlush,2500)}
window.addEventListener('pagehide',()=>{try{ofpFlush()}catch(e){}try{if(inspInput.t){clearTimeout(inspInput.t);inspSave()}}catch(e){}});
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden'){try{ofpFlush()}catch(e){}try{if(inspInput.t){clearTimeout(inspInput.t);inspSave()}}catch(e){}}});

function ofpStatus(o){if(o.void)return ['mute','zrušeno'];if(o.closed)return ['ok','uzavřeno'];if(o.leg&&o.leg.state==='closed')return ['ok','let uzavřen'];if(o.leg)return ['info','let probíhá'];return ['caution','plánováno']}
function viewOfpList(ac){
  // the newest 40; older ones on request (the list grows by hundreds a year)
  const allO=[...(ac.ofps||[])].reverse();const list=UI.ofpAll?allO:allO.slice(0,40);const more=allO.length-list.length;
  return `<div class="panel"><div class="panel-head"><div><p class="label">Elektronické OFP</p><h2>${esc(ac.reg)}</h2></div><div class="chips"><button class="btn primary" data-act="ofp-pick">${ICON.plus}Nahrát OFP (PDF)</button></div></div>
    <input type="file" id="ofp-file" accept="application/pdf,.pdf" hidden>
    ${list.length?`<div class="sres">${list.map(o=>{const [c,t]=ofpStatus(o);return `<button type="button" data-act="ofp-open" data-id="${esc(o.ofpId)}"><span class="k">${esc(o.flt)}</span><span>${esc(o.dep)} → ${esc(o.des)} · ${ofpDateTxt(o)} · STD ${esc(o.std)}Z <span class="ann ${c}" style="font-size:.66rem">${t}</span>${o.signed?' <span class="ann ok" style="font-size:.66rem">podepsáno</span>':''}</span><span class="d">OFP ${esc(o.ofpId)} · MREQ ${fmtN(o.fuel.rampMreq)} lbs · trip ${fmtN(o.fuel.trip&&o.fuel.trip.fuel)} lbs · ${esc(o.cmd||'')}</span></button>`}).join('')}</div>`
    :'<div class="empty"><p>Zatím žádné OFP. Nahrajte PDF z NAVsystemu – jeden soubor může obsahovat všechny lety dne.</p></div>'}
    ${more>0?`<div class="chips" style="margin-top:10px"><button type="button" class="btn" data-act="ofp-all">Zobrazit i starší (${more})</button></div>`:''}</div>`;
}
function plannedOfps(ac){const lim=addDays(todayISO(),-7);return (ac.ofps||[]).filter(o=>!o.void&&!o.leg&&o.date>=lim)}
// performance fields get the eTechLog keypad with digits only (power and MA gradient keep the iPad keyboard)
// fields that almost never change (flaps): moving on with Další / Enter jumps over them once they hold a value
// navigation log times and fuel at points: eTechLog digits keypad (ATO minutes only: 40 → 10:40)
const NPI=()=>self.ETL_ATIS&&ETL_ATIS.openNum?' npad':'';const NPM=()=>NPI()?'none':'numeric';
const SKIP_FILLED=new Set(['to_flaps','vfs']);
// eTechLog digits keypad with a decimal point (Power N1 %, missed approach gradient)
const NPAD_DEC=new Set(['to_pwr','magrad']);
// altimeter checks: digits with + / − (differences like +10)
const NPAD_SIGN=new Set(['rg_lh','rg_sb','rg_rh','re_lh','re_sb','re_rh']);
const NPAD=new Set(['rg_lh','rg_sb','rg_rh','re_lh','re_sb','re_rh','to_w','to_dist','to_pwr','magrad','to_flaps','v1','vr','v2','vfto','emr_vref','emr_vapp','ld_w','ld_dist','vref','vapp','vfs','ld167']);
// nothing uplifted → departure fuel = landing fuel of the previous flight (same aircraft, it landed where this one departs)
const FUEL_AUTO={};
function prevLandFuel(o){const ac=S.ac[o.acId];if(!ac)return null;const legs=(ac.legs||[]).filter(l=>!l.void&&l.state!=='open');
  let p;if(o.leg){const i=legs.indexOf(o.leg);p=i>0?legs[i-1]:i<0?legs[legs.length-1]:null}else p=legs[legs.length-1];
  if(!p||p.fuelRem==null||p.fuelRem===''||(o.dep&&p.to&&p.to!==o.dep))return null;return p}
function fuelFromPrev(ofpC,up){const oid=ofpC.dataset.ofp;const o=ofpOf(oid);const blk=ofpC.querySelector('[data-of="f_blk"]');if(!o||!blk||blk.disabled)return;
  if(String(up).trim()!==''&&num(up)===0){const p=prevLandFuel(o);if(p&&String(blk.value).trim()===''){blk.value=String(p.fuelRem);ofpSet(oid,'f_blk',blk.value);FUEL_AUTO[oid]=blk.value;toast('Na odlet = palivo po přistání předchozího letu ('+fmtN(p.fuelRem)+' lbs)')}}
  else if(FUEL_AUTO[oid]!=null&&blk.value===FUEL_AUTO[oid]){blk.value='';ofpSet(oid,'f_blk','');delete FUEL_AUTO[oid]}}
// departure fuel below minimum required – live, also when the value was taken over from the previous landing
function fuelLowCheck(ofpC){const w=ofpC.querySelector('.low-fuel');if(!w)return;const g=k=>{const e=ofpC.querySelector(`[data-of="${k}"]`);return e?num(e.value):null};
  const b=g('f_blk'),m=g('f_min');w.hidden=!(b!=null&&m!=null&&b<m)}
function ofpIn(o,k,label,opt){opt=opt||{};const val=ofpVal(o,k);if(o.closed||o.void)opt.ro=true;
  const pad=NPAD.has(k)&&!opt.area&&!!(self.ETL_ATIS&&ETL_ATIS.openNum);if(pad){opt.cls=((opt.cls||'')+' npad').trim();opt.num=opt.num||k==='to_flaps'}
  const mx=opt.num?ofpMax(o,k):null;const over=mx!=null&&num(val)!=null&&num(val)>mx;
  if(mx!=null)opt.cls=((opt.cls||'')+'" data-max="'+mx).trim();
  return `<label class="fld ${opt.full?'full':''} ${over?'over':''}"><span>${label}${mx!=null?` <small class="lim">max ${fmtN(mx)}</small>`:''}</span>${opt.area?`<textarea data-of="${esc(k)}" ${opt.ro?'readonly':''}>${esc(val)}</textarea>`:`<input type="text" data-of="${esc(k)}" value="${esc(val)}" ${opt.ro?'readonly':''} ${pad?'inputmode="none"':opt.num?'inputmode="numeric"':opt.dec?'inputmode="decimal"':''} ${opt.ph?`placeholder="${esc(opt.ph)}"`:''} ${opt.cls?`class="${opt.cls}"`:''}${SKIP_FILLED.has(k)?' data-skipfilled="1"':''}${pad&&NPAD_DEC.has(k)?' data-dec="1"':''}${pad&&NPAD_SIGN.has(k)?' data-sign="1"':''}>`}</label>`}
// the directs in force: one whose target a later direct leaves out is replaced by it
// (DCT LANUX, then DCT VLM past LANUX: only LOWW → VLM counts, the saving is not added twice)
// the main log in page order: OFP points (not the RVSM rows) and the points added by ATC (after their point, in list order)
function ofpSeq(o){const W=o.wpts||[],XP=ofpXpts(o),S=[];W.forEach((p,i)=>{if(p.rvsm)return;S.push({k:'w',i,wpt:p.wpt});for(const x of XP.filter(q=>+q.after===i))S.push({k:'x',id:x.id,wpt:x.wpt,after:i})});return S}
const seqKey=t=>t.k==='w'?'w'+t.i:'u'+t.id;
const seqAt=(S,t)=>S.findIndex(q=>q.k===t.k&&(t.k==='w'?q.i===+t.i:q.id===String(t.id)));
const seqSpec=t=>t.k+':'+(t.k==='w'?t.i:t.id);
const seqOf=(S,spec)=>{const m=/^([wx]):(.+)$/.exec(spec||'');return m?S[seqAt(S,{k:m[1],i:+m[2],id:m[2]})]:null};
// directs: each target (an OFP or an ATC point) keeps its origin – an OFP point (dctFrom) or an ATC point (dctFromX);
// whatever lies between them in the log is skipped. A direct inside a later, longer one is covered by it.
function dctState(o){const S=ofpSeq(o),all=[];
  S.forEach((t,st)=>{const pre=seqKey(t);if(!ofpVal(o,pre+'_dct'))return;const fx=ofpVal(o,pre+'_dctFromX'),fa=num(ofpVal(o,pre+'_dctFrom'));
    const so=fx?S.findIndex(q=>q.k==='x'&&q.id===fx):fa!=null?S.findIndex(q=>q.k==='w'&&q.i===fa):-1;if(so>=0&&so<st)all.push({so,st,t,o:S[so]})});
  const live=all.filter(d=>!all.some(e=>e!==d&&e.so<d.st&&d.st<e.st));
  const skip=new Set(),xskip=new Set();live.forEach(d=>{for(let k=d.so+1;k<d.st;k++){const q=S[k];if(q.k==='w')skip.add(q.i);else xskip.add(q.id)}});
  return {S,live,skip,xskip}}
function dctPairs(o){return dctState(o).live.filter(d=>d.t.k==='w'&&d.o.k==='w').map(d=>({from:d.o.i,to:d.t.i}))}
function ofpCalc(o){
  const l=o.leg;
  const atd=l&&parseHM(l.off)!=null?parseHM(l.off):parseHM(ofpVal(o,'x_off')||ofpVal(o,'atd'));
  const nonR=!!ofpVal(o,'nonRvsm');
  // DIRECT TO: points between the DCT origin and target are skipped; ETO downstream shortened by saved time
  // (an ATC point has no position: a direct from or to one shortens nothing in the plan)
  const W=o.wpts||[];const dcts=[],xdcts=[];const {live,skip,xskip}=dctState(o);
  live.forEach(d=>{const a=d.o.k==='w'?d.o.i:d.o.after,fromLbl=d.o.wpt;
    if(d.t.k==='x'){xdcts.push({from:a,fromLbl,xid:d.t.id,wpt:d.t.wpt,after:d.t.after});return}
    const i=d.t.i,p=W[i];let saved=0,gs=null;
    if(d.o.k==='w'){const route=(p.distAcc||0)-(W[a].distAcc||0);const pa=parsePos(W[a].pos),pb=parsePos(p.pos);const direct=pa&&pb?gcNm(pa,pb):route;
      saved=Math.max(0,route-direct);gs=num(p.gs)||num(W[a].gs)||(()=>{const tm=(parseHM(p.tAcc)||0)-(parseHM(W[a].tAcc)||0);return tm>0?route/tm*60:null})()}
    dcts.push({from:a,fromLbl,to:i,saved:Math.round(saved),min:gs?Math.round(saved/gs*60):0})});
  const savedBefore=i=>dcts.filter(d=>d.to<=i).reduce((x,d)=>x+d.min,0);
  const lastPassed=(()=>{let r=0;W.forEach((p,i)=>{if(!p.rvsm&&!skip.has(i)&&parseHM(ofpVal(o,'w'+i+'_ato'))!=null)r=i});
    for(const x of ofpXpts(o))if(!xskip.has(x.id)&&+x.after>r&&parseHM(ofpVal(o,'u'+x.id+'_ato'))!=null)r=+x.after;return r})();
  // ETO as on paper: written for every point from the departure time – ATD + planned time (ETE) – and not
  // recalculated by the points flown or by a direct.
  const fmtT=t=>{t=((t%1440)+1440)%1440;return pad(Math.floor(t/60))+':'+pad(t%60)};
  const etoAdj=(acc,i)=>{const a=parseHM(acc);if(a==null||atd==null)return '';return fmtT(atd+a)};
  // Only for the row TEĎ: where the aircraft most likely is – from the last ATO before the point (else ATD)
  // + planned time from there − DCT savings. Never shown as ETO.
  const atoAt=i=>parseHM(ofpVal(o,'w'+i+'_ato'));const prevPassed=[];
  {let r=-1;W.forEach((p,i)=>{prevPassed[i]=r;if(i>0&&!p.rvsm&&!skip.has(i)&&atoAt(i)!=null)r=i})}
  const estAt=i=>{const a=parseHM(W[i]&&W[i].tAcc);if(a==null)return null;let t;const k=prevPassed[i]==null?-1:prevPassed[i];
    if(k>0){const b=parseHM(W[k].tAcc)||0;t=atoAt(k)+(a-b)-dcts.filter(d=>d.to>k&&d.to<=i).reduce((x,d)=>x+d.min,0)}
    else{if(atd==null)return null;t=atd+a-savedBefore(i)}
    return ((t%1440)+1440)%1440};
  return {atd,nonR,W,dcts,xdcts,skip,xskip,lastPassed,etoAdj,estAt};
}
// Row TEĎ: after the last point flown – by ATO, or once the estimated time over it has passed (from the last ATO,
// with DCT savings – not the paper ETO). On a direct it stands right above the point flown to: the points left out are
// behind it, and what is written goes to the last of them (the row just above the bar).
function ofpNowIdx(o){
  const W=o.wpts||[];if(o.closed||o.void||ofpVal(o,'dv')||ofpLanded(o)||!W.length)return -1;
  const {atd,skip,xskip,lastPassed,estAt}=ofpCalc(o);let r=lastPassed;
  if(atd!=null){const n=parseHM(nowHM());W.forEach((p,i)=>{if(i<=r||p.rvsm||skip.has(i))return;const e=estAt(i);if(e!=null&&((n-e+1440)%1440)<360)r=i})}
  const r0=r,nx=W.findIndex((p,j)=>j>r&&!p.rvsm&&!skip.has(j));
  if(nx>0)for(let j=nx-1;j>r;j--)if(!W[j].rvsm&&skip.has(j)){r=j;break}
  // an ATC point ahead (not left out, not flown) before that point is flown first: TEĎ stays at the point it follows
  for(const x of ofpXpts(o)){const a=+x.after;if(a>=r0&&a<r&&(nx<0||a<nx)&&!xskip.has(x.id)&&parseHM(ofpVal(o,'u'+x.id+'_ato'))==null)r=a}
  return r}
// on a direct the label is the direct itself: LHBP → TOD
function ofpNowLbl(o,i){const W=o.wpts||[];const {skip,dcts}=ofpCalc(o);
  if(skip.has(i)){const d=dcts.find(x=>x.from<i&&i<x.to);if(d)return d.fromLbl+' → '+W[d.to].wpt+' (DCT)';const x=ofpCalc(o).xdcts.find(q=>q.from<i&&i<=q.after);if(x)return x.fromLbl+' → '+x.wpt+' (DCT)'}
  const nx=W.findIndex((p,j)=>j>i&&!p.rvsm&&!skip.has(j));return nx<0?'po '+W[i].wpt:W[i].wpt+' → '+W[nx].wpt}
// The OFP is split by phase of flight; the crew sees what is current. Opens on the current phase and stays there
// (viewOfp pins it) – typing on-block or V2 must not switch the page; the crew moves on with the tabs or Pokračovat.
function ofpPhase(o){
  if(UI.ofpPh&&UI.ofpPh.id===o.ofpId)return UI.ofpPh.ph;
  const l=o.leg;if(o.closed||(l&&l.state==='closed'))return 'close';
  if(ofpVal(o,'x_in')&&(ofpVal(o,'x_fuelRem')||ofpVal(o,'x_fuelBurn')))return 'close';
  if(ofpVal(o,'x_on')||ofpVal(o,'x_in'))return 'flight';
  if(l&&(parseHM(l.off)!=null||ofpVal(o,'x_out')||ofpVal(o,'x_off')||(ofpVal(o,'to_w')&&ofpVal(o,'v1')&&ofpVal(o,'v2'))))return 'flight';
  return 'pre';
}
function ofpPhaseTabs(o){const l=o.leg;const ph=ofpPhase(o);
  const done={pre:!!(l&&(ofpVal(o,'f_blk')||l.fuelBlk!=null)&&ofpVal(o,'to_w')&&ofpVal(o,'v1')&&ofpVal(o,'v2')),flight:!!((ofpVal(o,'x_on')&&ofpVal(o,'x_in'))||(l&&l.state==='closed')),close:!!o.closed};
  return `<div class="phase-tabs" role="tablist">${[['pre','Před letem'],['flight','Let'],['close','Shrnutí a uzavření']].map(([k,t],i)=>`<button type="button" role="tab" aria-selected="${ph===k}" class="ph ${ph===k?'on':''} ${done[k]?'done':''}" data-act="ofp-ph" data-id="${esc(o.ofpId)}|${k}"><span class="ph-n">${i+1}</span>${t}${done[k]?'<small>hotovo</small>':''}</button>`).join('')}</div>`}
// Security search – the one thing signed and sent before departure. Signing it opens the flight in the ATL;
// afterwards it is one line and the crew works only in the OFP.
function ofpSecPanel(o,u){
  if(o.void)return '';const l=o.leg;
  if(l){const s2=l.sec;return `<div class="sec-line ${s2&&s2.result==='FOUND'?'found':''}"><span class="label">Security search</span><span>${s2?`${esc(s2.time)}Z · ${s2.result==='FOUND'?'<b>NÁLEZ</b> – '+esc(s2.notes):s2.result==='NA'?'nebylo nutné, letadlo pod dohledem':'provedena, bez nálezu'} · ${esc(s2.byName||'')}`:'–'}</span>${S.out.has(l.openEv)?'<span class="sync-s wait">čeká na signál</span>':'<span class="sync-s ok">odesláno</span>'}</div>`}
  if(o.closed||!can.leg(u))return '';
  if(mode()!=='crew')return `<div class="panel sec-card"><p class="label">Před odletem</p><div class="chips"><button class="btn primary" data-act="ofp-start" data-id="${esc(o.ofpId)}">Security search a zahájení letu</button></div></div>`;
  const ac=S.ac[o.acId];
  if(ac.openLeg)return `<div class="warnline warn">Na ${esc(ac.reg)} probíhá jiný let ${esc(ac.openLeg.from)} → ${esc(ac.openLeg.to)} – nejdřív ho uzavřete.${ac.openLeg.ofpId?` <button type="button" class="btn sm" data-act="ofp-open" data-id="${esc(ac.openLeg.ofpId)}">Otevřít jeho OFP</button>`:''}</div>`;
  if(UI.draft.ofpId!==o.ofpId){UI.draft={ofpId:o.ofpId};saveDraft()}
  const d=UI.draft;const pre=hasPreToday(ac);const last=ac.lastLeg&&ac.lastLeg.to;
  return `<section class="panel sec-card" data-keep>
    <div class="panel-head"><div><p class="label">Před odletem podepsat a odeslat</p><h2>Security search – ${esc(o.dep)}</h2></div><span class="muted">provádí ${esc((me()||{}).name||'')}</span></div>
    ${ac.status==='warn'?`<div class="warnline warn" style="margin:0"><b>${esc(ac.reg)} není uvolněné do provozu.</b> Bez CRS letadlo nesmí odletět.</div>`:''}
    ${last&&last!==o.dep?`<div class="warnline caution" style="margin:0">Minulé přistání bylo v <b class="mono">${esc(last)}</b>, OFP začíná v <b class="mono">${esc(o.dep)}</b>.</div>`:''}
    ${oilPendingNote(o.acId)}${splitNote(S.ac[o.acId])}
    ${secTiles('c-secres',d.secRes,true)}
    ${d.secRes==='FOUND'?`<label class="fld"><span>Co a kde jste našli, komu nahlášeno</span><textarea data-k="secNote">${esc(d.secNote||'')}</textarea></label>`:''}
    ${secTimeIn(d,o)}
    ${pre?'':`<label class="check"><input type="checkbox" data-k="pre" ${d.pre!==false?'checked':''}><span>Předletová prohlídka provedena – podepíše se zároveň</span></label>`}
    <p class="form-err" id="c-err" hidden></p>
    <button type="button" class="btn big primary" data-act="ofp-sec" data-id="${esc(o.ofpId)}">Podepsat a odeslat security search</button>
    <p class="muted" style="font-size:.86rem;margin:0">Potvrzení security search se zaznamená na server a let se založí v ATL.</p>
  </section>`;
}
function ofpSecSign(id){
  const o=ofpOf(id);if(!o)return;const ac=S.ac[o.acId];const d=UI.draft;
  try{
    if(o.leg)fail('Security search tohoto letu už je podepsaná.');
    if(ac.openLeg)fail('Na letadle probíhá jiný let – nejdřív ho uzavřete.');
    if(!d.secRes)fail('Vyberte výsledek security search.');
    if(d.secRes==='FOUND'&&String(d.secNote||'').trim().length<3)fail('Popište, co jste našli a komu jste to nahlásili.');
    const today=todayISO();const date=o.date&&Math.abs(daysBetween(o.date,today))<=1?o.date:today;
    const who=crewUser();const c=ofpCrew(o);const legId=rid('leg');crewBusyFail(ac.acId,[c.pic,c.sic,c.ca]);const secT=secTimeOf(d);
    const items=[['leg.open',{legId,acId:ac.acId,date,kind:'CAT',fno:String(o.flt||'').toUpperCase(),from:o.dep,to:o.des,std:o.std||'',pic:c.pic||who,sic:c.sic||'',sicTxt:c.sicTxt||'',ofpId:o.ofpId,fuelUp:null,fuelBlk:null,fuelMin:null,
      sec:{time:secT,place:o.dep,result:d.secRes,notes:d.secRes==='FOUND'?String(d.secNote).trim():d.secRes==='NA'?'Letadlo pod dohledem posádky':'',byName:(S.users[who]||{}).name||''}}]];
    if(!hasPreToday(ac)&&d.pre!==false)items.push(['daily.sign',{acId:ac.acId,date,kind:'PRE',time:secT,legId,tyres:'',oil:'',brakes:false,notes:''}]);
    UI.draft={};saveDraft();emit(items,who);window.scrollTo({top:0,behavior:'smooth'});
    toast(online()?'Security search odeslána – let je založený v ATL':'Security search podepsána – odešle se, až bude signál');
  }catch(x){crewErr(x)}
}
// crew mode: preparing and starting the flight happens inside the OFP
function ofpStartPanel(o,u){
  if(mode()!=='crew'||o.leg||o.void||o.closed||!can.leg(u))return '';
  const ac=S.ac[o.acId];
  if(ac.openLeg)return `<div class="warnline warn">Na ${esc(ac.reg)} probíhá jiný let ${esc(ac.openLeg.from)} → ${esc(ac.openLeg.to)} – nejdřív ho uzavřete.${ac.openLeg.ofpId?` <button type="button" class="btn sm" data-act="ofp-open" data-id="${esc(ac.openLeg.ofpId)}">Otevřít jeho OFP</button>`:''}</div>`;
  if(UI.draft.ofpId!==o.ofpId){
    UI.draft={ofpId:o.ofpId,fno:o.flt,to:o.des,fuelMin:o.fuel.rampMreq!=null?String(o.fuel.rampMreq):''};
    const cur=curFrom(ac);if(o.dep&&o.dep!==cur){UI.draft.from=o.dep;UI.draft.fromEdit=true}
    if(o.date!==todayISO()){UI.draft.date=fmtDate(o.date);UI.draft.dateEdit=true}
    saveDraft();
  }
  return cardStart(ac,curFrom(ac),true);
}
/* --- points given by ATC that are not in the flight plan: added into the nav log after a chosen point.
   Kept beside the OFP's own points (field "xpts"), so the plan's numbering and its values never move. No ETO is computed;
   it can be typed. Each one has ATO (with NOW), fuel and its note / ATC instructions like any other point. --- */
function ofpXpts(o){try{const a=JSON.parse(ofpVal(o,'xpts')||'[]');return Array.isArray(a)?a.filter(x=>x&&x.id&&x.wpt):[]}catch(e){return []}}
function xptRow(o,x,LK,C){const k='u'+x.id;const eto=ofpVal(o,k+'_eto');C=C||{xskip:new Set(),xdcts:[],lastPassed:0};
  const sk=C.xskip.has(x.id),d=C.xdcts.find(q=>q.xid===x.id),passed=parseHM(ofpVal(o,k+'_ato'))!=null,oid=esc(o.ofpId),xid=esc(x.id);
  const del=LK?'':`<button type="button" class="linkbtn" data-act="ofp-xpt-del" data-id="${oid}|${xid}" aria-label="Odebrat bod ${esc(x.wpt)}">odebrat</button>`;
  const dct=LK?'':sk?'<span class="muted" style="font-size:.78rem">vynecháno</span>':d?(passed?`<span class="dct-done"><span class="muted" style="font-size:.78rem">DCT přeletěno</span><button type="button" class="linkbtn" data-act="ofp-xdct-undo" data-id="${oid}|${xid}">zrušit</button></span>`:`<button type="button" class="btn sm" data-act="ofp-xdct-undo" data-id="${oid}|${xid}">Zrušit DCT</button>`)
    :!passed&&+x.after>=C.lastPassed?`<button type="button" class="btn sm" data-act="ofp-xdct" data-id="${oid}|${xid}" title="ATC: direct to ${esc(x.wpt)}">DCT</button>`:'';
  return `<tr class="xptrow${sk?' skip':''}${C.nextX===x.id?' nexttgt':''}"><td><div class="xpt-acts">${dct}${del}</div></td>
    <td><b class="mono">${esc(x.wpt)}</b> <span class="ann caution" style="font-size:.62rem;padding:0 4px">ATC</span>${d?' <span class="ann info" style="font-size:.62rem;padding:0 4px">DCT</span>':''}<br><span class="muted" style="font-size:.78rem">${d?'z '+esc(d.fromLbl):'mimo plán'}</span><div class="wnote">${noteBtn(o,k+'_note',x.wpt,LK)}</div></td>
    <td></td><td></td><td></td>
    <td class="r"><input type="text" class="t4 ofp-t xeto${NPI()}" data-of="${k}_eto" value="${esc(eto)}" inputmode="${NPM()}" maxlength="5" placeholder="ETO" aria-label="ETO ${esc(x.wpt)}" ${LK?'disabled':''}></td>
    <td><input type="text" class="t4 ofp-t${NPI()}" data-of="${k}_ato" data-now="1"${eto&&parseHM(eto)!=null?` data-eto="${esc(normHM(eto))}"`:''} value="${esc(sk?'':ofpVal(o,k+'_ato'))}" inputmode="${NPM()}" maxlength="5" placeholder="––:––" aria-label="ATO ${esc(x.wpt)}" ${sk||LK?'disabled':''}></td>
    <td class="r mono muted">–</td><td><input type="text" class="ofp-n${NPI()}" data-of="${k}_fuel" value="${esc(ofpVal(o,k+'_fuel'))}" inputmode="${NPM()}" aria-label="Palivo ${esc(x.wpt)}"${sk?' placeholder="abeam"':''} ${LK?'disabled':''}></td></tr>`}
function openXptAdd(oid){
  const o=ofpOf(oid);if(!o||o.closed||o.void)return;const {lastPassed}=ofpCalc(o);const S=ofpSeq(o),W=o.wpts||[];
  // the default: the last point flown (an ATC point after it, if that one has an ATO)
  let def='w:'+Math.max(0,lastPassed);S.forEach(q=>{if(q.k==='x'&&q.after===lastPassed&&parseHM(ofpVal(o,'u'+q.id+'_ato'))!=null)def=seqSpec(q)});
  openSheet('Bod od ATC',`<p class="muted">Řídící přidělil bod, který v OFP není. Vloží se do navigačního logu za zvolený bod; ETO se nepočítá (můžete ho dopsat), ATO, palivo a poznámky jako u ostatních bodů.</p>
    <div class="fgrid"><label class="fld"><span>Bod</span><input type="text" id="f-xwpt" class="big-in mono" data-caps="1" maxlength="12" autocapitalize="characters" autocomplete="off" placeholder="např. BALTU"></label>
      <label class="fld"><span>Za bodem</span><select id="f-xafter">${S.map(q=>`<option value="${seqSpec(q)}" ${seqSpec(q)===def?'selected':''}>${esc(q.wpt)}${q.k==='x'?' (ATC)':W[q.i].name?' · '+esc(W[q.i].name):''}</option>`).join('')}</select></label></div>`,
    {submit:'Přidat bod',onSubmit:async()=>{
      const wpt=String(v('f-xwpt')||'').toUpperCase().replace(/[^A-Z0-9/]/g,'');if(!wpt)fail('Napište název bodu.');
      const sel=String(v('f-xafter')||'w:0'),list=ofpXpts(o);const id=String(list.reduce((a,x)=>Math.max(a,+x.id||0),0)+1);let after,at;
      // right behind the chosen point: after an ATC point it goes behind that one, after an OFP point before the ATC points already there
      if(sel[0]==='x'){const r=list.findIndex(x=>x.id===sel.slice(2));after=r<0?0:+list[r].after;at=r+1}else{after=+sel.slice(2);const f=list.findIndex(x=>+x.after===after);at=f<0?list.length:f}
      list.splice(at,0,{id,wpt,after});ofpSet(oid,'xpts',JSON.stringify(list));ofpFlush();closeSheet();render();toast('Přidán bod '+wpt)}});
  setTimeout(()=>{const i=document.getElementById('f-xwpt');if(i)i.focus()},50);
}
function viewOfp(o,u){
  const f=o.fuel||{},w=o.weights||{},l=o.leg;const ro=!!o.void;
  const {atd,nonR,W,dcts,xdcts,skip,xskip,lastPassed,etoAdj}=ofpCalc(o);
  const eto=acc=>{const a=parseHM(acc);return atd==null||a==null?'':(()=>{const t=(atd+a)%1440;return pad(Math.floor(t/60))+':'+pad(t%60)})()};
  const fr=(k,lab)=>f[k]?`<tr><td>${lab}</td><td class="r mono">${esc(f[k].time||'')}</td><td class="r mono">${fmtN(f[k].fuel)}</td></tr>`:'';
  const [sc,st]=ofpStatus(o);
  const LK=!!(o.closed||o.void);
  const nowI=LK?-1:ofpNowIdx(o);let nextI=nowI<0?-1:W.findIndex((p,j)=>j>nowI&&!p.rvsm&&!skip.has(j)),nextX=null;
  // an ATC point not flown yet between the TEĎ point and that one is the next target
  if(nowI>=0){const S=ofpSeq(o),a=S.findIndex(q=>q.k==='w'&&q.i===nowI);const q=S.find((q,n)=>n>a&&q.k==='x'&&!xskip.has(q.id)&&parseHM(ofpVal(o,'u'+q.id+'_ato'))==null);if(q&&(nextI<0||q.after<nextI)){nextX=q.id;nextI=-1}}
  const XC={xskip,xdcts,lastPassed,nextX};
  const nowLbl=i=>ofpNowLbl(o,i);
  const XP=ofpXpts(o);
  const wrows=W.map((p,i)=>{
    if(p.rvsm)return `<tr class="rvsmrow rvsm-only" ${nonR?'hidden':''}><td colspan="3"><b>RVSM</b> ALT DIFF (ft)</td><td colspan="6"><span class="inline" style="gap:6px;max-width:360px">${['lh','sb','rh'].map(x=>`<input type="text" data-of="r${i}_${x}" value="${esc(ofpVal(o,'r'+i+'_'+x))}" ${self.ETL_ATIS&&ETL_ATIS.openNum?'inputmode="none" class="npad" data-sign="1" data-ok="1"':'inputmode="numeric"'} placeholder="${x.toUpperCase()}" aria-label="RVSM ${x.toUpperCase()}" ${LK?'disabled':''}>`).join('')}</span></td></tr>`;
    const sk=skip.has(i);const d=dcts.find(x=>x.to===i);const isDct=!!d;
    const act=num(ofpVal(o,'w'+i+'_fuel'));const diff=act!=null&&p.mreq!=null?act-p.mreq:null;
    const passed=parseHM(ofpVal(o,'w'+i+'_ato'))!=null;
    // a direct already flown (target has an ATO) is history: to correct it, clear that ATO first
    // a point left out by a direct keeps its fuel field – fuel is often checked abeam
    const dctBtn=sk?'<span class="muted" style="font-size:.78rem">vynecháno</span>':LK?(isDct?'<span class="ann info" style="font-size:.62rem">DCT</span>':''):isDct?(passed?`<span class="dct-done"><span class="muted" style="font-size:.78rem">DCT přeletěno</span><button type="button" class="linkbtn" data-act="ofp-dct-undo" data-id="${esc(o.ofpId)}|${i}">zrušit</button></span>`:`<button type="button" class="btn sm" data-act="ofp-dct-undo" data-id="${esc(o.ofpId)}|${i}">Zrušit DCT</button>`):(i>0&&i<lastPassed&&!passed)?'<span class="muted" style="font-size:.78rem">bez ATO</span>':(i>lastPassed&&i>0&&!o.void?`<button type="button" class="btn sm" data-act="ofp-dct" data-id="${esc(o.ofpId)}|${i}" title="ATC: direct to ${esc(p.wpt)}">DCT</button>`:'');
    return `<tr class="${sk?'skip':''}${i===nextI?' nexttgt':''}"><td>${dctBtn}</td><td><b class="mono">${esc(p.wpt)}</b>${isDct?' <span class="ann info" style="font-size:.62rem;padding:0 4px">DCT</span>':''}${p.name?`<br><span class="muted" style="font-size:.78rem">${esc(p.name)}</span>`:''}${d?`<br><span style="font-size:.78rem;color:var(--ok)">z ${esc(d.fromLbl)}${d.saved?` −${d.saved} NM · −${d.min} min`:''}</span>`:''}<div class="wnote">${noteBtn(o,'w'+i+'_note',p.wpt,LK)}</div></td><td class="mono" style="font-size:.84rem">${esc(p.awy)}<br>${esc(p.fl)}</td><td class="r mono">${p.distInt??''}<br><span class="muted">${p.distAcc??''}</span></td><td class="r mono">${esc(p.tAcc)}</td><td class="r mono">${(()=>{const e=sk?'':etoAdj(p.tAcc,i);return !e?'–':!LK&&!ofpVal(o,'w'+i+'_ato')?`<button type="button" class="eto-tap" data-act="ofp-ontime" data-id="${esc(o.ofpId)}|${i}" title="ATO = ETO (on time)">${esc(e)}</button>`:esc(e)})()}</td>
      <td><input type="text" class="t4 ofp-t${NPI()}" data-of="w${i}_ato" data-now="1" data-eto="${esc(sk?'':(etoAdj(p.tAcc,i)||''))}" value="${esc(sk?'':ofpVal(o,'w'+i+'_ato'))}" inputmode="${NPM()}" maxlength="5" placeholder="––:––" aria-label="ATO ${esc(p.wpt)}" ${sk||LK?'disabled':''}></td>
      <td class="r mono">${fmtN(p.mreq)}</td><td><input type="text" class="ofp-n${NPI()}" data-of="w${i}_fuel" value="${esc(ofpVal(o,'w'+i+'_fuel'))}" inputmode="${NPM()}" aria-label="Palivo ${esc(p.wpt)}"${sk?' placeholder="abeam"':''} ${LK?'disabled':''}><span class="wdiff mono" id="wd-${i}" style="color:${diff==null?'inherit':diff<0?'var(--warn)':'var(--ok)'}">${diff==null?'':(diff>0?'+':'')+fmtN(diff)}</span></td></tr>`}).map((h,i)=>{const xa=XP.filter(x=>+x.after===i),done=x=>parseHM(ofpVal(o,'u'+x.id+'_ato'))!=null,row=x=>xptRow(o,x,LK,XC);
    if(i!==nowI)return h+xa.map(row).join('');
    // the TEĎ row goes after the ATC points already flown and before those still ahead
    const n=xa.findIndex(x=>!done(x)&&!xskip.has(x.id)),cut=n<0?xa.length:n;return h+xa.slice(0,cut).map(row).join('')+nowRow(o,'w'+i+'_note',W[i].wpt,nowLbl(i),9)+xa.slice(cut).map(row).join('')}).join('');
  const dctSum=dcts.length||xdcts.length?`<div class="warnline info">${dcts.map(d=>`DCT <b class="mono">${esc(d.fromLbl)} → ${esc(W[d.to].wpt)}</b>${d.saved?`: zkráceno o ${d.saved} NM, ~${d.min} min`:''}`).concat(xdcts.map(d=>`DCT <b class="mono">${esc(d.fromLbl)} → ${esc(d.wpt)}</b> (bod od ATC)`)).join('<br>')}. ETO i plánované palivo (MREQ) zůstávají podle plánu.</div>`:'';
  const atl=l?`<dl class="kvgrid"><dt>Ramp ACT (palivo na odlet)</dt><dd class="mono">${fmtN(l.fuelBlk)} lbs <span class="muted">plán ${fmtN(f.rampEst)} · MREQ ${fmtN(f.rampMreq)}</span></dd>
      <dt>Used ACT (spáleno)</dt><dd class="mono">${l.state==='closed'?fmtN(l.fuelBurn)+' lbs':'–'} <span class="muted">plán ${fmtN(f.usedCalc)}</span>${l.state==='closed'&&l.fuelBurn!=null&&f.usedCalc?` <b style="color:${l.fuelBurn>f.usedCalc?'var(--caution)':'var(--ok)'}">${l.fuelBurn>f.usedCalc?'+':''}${fmtN(l.fuelBurn-f.usedCalc)}</b>`:''}</dd>
      <dt>Landing (po přistání)</dt><dd class="mono">${l.state==='closed'?fmtN(l.fuelRem)+' lbs':'–'} <span class="muted">plán ${fmtN(f.fmcRes)}</span></dd>
      <dt>DEP ${esc(l.from)}</dt><dd class="mono">${l.state==='closed'?`block ${esc(l.out)} · flight ${esc(l.off)}`:'–'}</dd>
      <dt>ARR ${esc(l.to)}</dt><dd class="mono">${l.state==='closed'?`block ${esc(l.in)} · flight ${esc(l.on)}`:'–'}</dd>
      <dt>Celkem</dt><dd class="mono">${l.state==='closed'?`block ${hm(l.block)} · flight ${hm(l.air)}`:'–'} <span class="muted">plán trip ${esc(f.trip&&f.trip.time||'')}</span></dd></dl>`
    :'';
  // one page, top to bottom in the order of the flight: crew and OFP check → fuel and security at the aircraft →
  // performance → before departure → departure and route → arrival → landing and closing
  const val2=k=>ofpVal(o,k);const cr=ofpCrew(o);
  const done={crew:!!(cr.pic&&o.signed),land:!!(val2('x_on')&&val2('x_in')),fuel:!!(val2('f_blk')||(l&&l.fuelBlk!=null)),perf:!!(val2('to_w')&&val2('v1')&&val2('v2')),dep:!!(val2('atisDep')&&val2('clr')&&val2('rg_lh')&&val2('rg_rh')&&(val2('nonRvsm')||(val2('re_lh')&&val2('re_rh')))),
    // the route is done when the flight is down: landing time, ATO at destination, or closed in the ATL
    route:!!(((l&&parseHM(l.off)!=null)||val2('x_off'))&&(val2('x_on')||(o.wpts&&o.wpts.length&&parseHM(val2('w'+(o.wpts.length-1)+'_ato'))!=null)||(l&&l.state==='closed'))),arr:!!((val2('ld_w')||val2('vref'))&&val2('x_on')&&val2('x_in')),close:!!o.closed};
  let n=0;const stepH=(key,title,sub,extra)=>{n++;return `<div class="ostep-h"><span class="ostep-n">${n}</span><div style="flex:1"><h2>${title}</h2>${sub?`<p class="muted">${sub}</p>`:''}</div>${extra||''}${done[key]?'<span class="ann ok">hotovo</span>':''}</div>`};
  const ph=ofpPhase(o);if(!UI.ofpPh||UI.ofpPh.id!==o.ofpId)UI.ofpPh={id:o.ofpId,ph};const sec=(k,html)=>`<div class="ophase" data-ph="${k}" ${ph===k?'':'hidden'}>${html}</div>`;
  const fUp=val2('f_up'),fBlk=val2('f_blk'),fMin=val2('f_min')||(f.rampMreq!=null?String(f.rampMreq):'');
  const lowF=num(fBlk)!=null&&num(fMin)!=null&&num(fBlk)<num(fMin);
  const fuelStep=`<div class="fgrid">${ofpIn(o,'f_up','Natankováno (L)',{num:true})}${ofpIn(o,'f_blk','Na odlet (lbs)',{num:true})}<label class="fld"><span>Min. required (lbs)</span><input type="text" data-of="f_min" value="${esc(fMin)}" inputmode="numeric" ${LK?'disabled':''}></label></div>
      <div class="warnline warn low-fuel" style="margin:0" ${lowF?'':'hidden'}>Palivo na odlet je pod minimem required.</div>
      <p class="muted" style="font-size:.86rem">Plán: ramp EST ${fmtN(f.rampEst)} lbs · MREQ ${fmtN(f.rampMreq)} lbs. Údaje jde upravit až do uzavření letu, do ATL se zapíšou při uzavření.</p>
      ${ofpOilFields(o,LK)}`;
  return `<div class="ofp" data-keep data-ofp="${esc(o.ofpId)}">
  <div class="panel"><div class="panel-head"><div><p class="label">OFP ${esc(o.ofpId)} · ${esc(o.reg)} ${esc(o.type||'')}</p><h2 class="mono">${esc(o.flt)} · ${esc(o.dep)} → ${esc(o.des)}</h2><p class="muted">${ofpDateTxt(o)} · STD ${esc(o.std)}Z · STA ${esc(o.sta||'')}Z · ALTN ${esc(o.altn||'–')}${o.altn2?' / '+esc(o.altn2):''}${ofpTof(o)?' · T/O ALTN '+esc(ofpTof(o)):''}${o.era?' · ERA '+esc(o.era):''} · CMD ${esc(o.cmd||'–')}</p></div>
    <div class="chips"><span class="ann ${sc}">${st}</span>${o.signed?`<span class="ann ok">OFP podepsal ${esc(o.signed.name)} ${hmOfIso(o.signed.at)}Z</span>`:''}<button type="button" class="btn sm" data-act="ofp-pdf" data-id="${esc(o.ofpId)}">PDF / tisk</button></div></div>
  </div>
  ${ofpSecPanel(o,u)}
  ${ofpPhaseTabs(o)}
  ${sec('pre',`<section class="panel ostep ${done.crew?'done':''}" id="ofps-crew">${stepH('crew','Posádka a kontrola OFP','Vyplňte posádku, zkontrolujte platnost OFP, trať a palivo.')}
    ${ofpCrewPanel(o,LK)}
    <div class="ofp-basics">
    <p class="label">Základní údaje z OFP</p>
    <div class="ob-tiles">
      <div class="ob-t"><span>Max FL</span><b class="mono">${esc(o.maxFl||'–')}</b></div>
      <div class="ob-t"><span>Vítr</span><b class="mono">${esc(o.wind||'–')}</b></div>
      <div class="ob-t key"><span>Trip fuel</span><b class="mono">${f.trip?fmtN(f.trip.fuel):'–'}<small> lbs</small></b>${f.trip&&f.trip.time?`<em class="mono">${esc(f.trip.time)}</em>`:''}</div>
      <div class="ob-t key"><span>Ramp MREQ</span><b class="mono">${fmtN(f.rampMreq)}<small> lbs</small></b></div>
      <div class="ob-t"><span>Vzdálenost</span><b class="mono">${fmtN(o.dist)}<small> NM</small></b></div>
      <div class="ob-t"><span>PAX / POB</span><b class="mono">${esc(o.totPax??'–')} / ${esc(o.pob??'–')}</b>${o.pax?`<em class="mono" title="muži / ženy / děti / kojenci">M ${o.pax.m} · F ${o.pax.f} · C ${o.pax.c} · I ${o.pax.i}</em>`:''}</div>
    </div>
    ${ofpAltnBlock(o,LK)}
    <div class="two">
      <div><p class="label">Plán letu</p><dl class="kvgrid"><dt>PAX M/F/C/I</dt><dd class="mono" title="muži / ženy / děti / kojenci">${o.pax?`${o.pax.m}/${o.pax.f}/${o.pax.c}/${o.pax.i} · ${esc(o.totPax??'')} PAX`:`${esc(o.totPax??'–')} PAX`}</dd><dt>POB</dt><dd class="mono">${esc(o.pob??'–')}</dd><dt>Cargo</dt><dd class="mono">${fmtN(o.cargo)} lb</dd><dt>Druh</dt><dd>${esc(o.ops||'')}</dd></dl>
        <p class="label" style="margin-top:6px">ATC route</p><p class="mono" style="font-size:.84rem;overflow-wrap:anywhere">${esc(o.route||'')}</p></div>
      <div><p class="label">Palivo (lbs)</p><table class="plain"><tbody>${fr('trip','Trip')}${fr('altn','Alternate')}${fr('cont','Contingency')}${fr('final','Final reserve')}${fr('taxi','Taxi')}${fr('add','Additional')}${fr('extra','Extra')}
        <tr><td><b>Ramp MREQ</b></td><td></td><td class="r mono"><b>${fmtN(f.rampMreq)}</b></td></tr><tr><td>Ramp EST</td><td></td><td class="r mono">${fmtN(f.rampEst)}</td></tr><tr><td>Used CALC</td><td></td><td class="r mono">${fmtN(f.usedCalc)}</td></tr>${fr('discr','Discretionary')}</tbody></table>
        <p class="label" style="margin-top:6px">Váhy (lb) max / est</p><p class="mono" style="font-size:.84rem">${['ZFM','TOM','ELM','PLD','FUEL'].filter(k=>w[k]).map(k=>`${k} ${w[k].max?fmtN(w[k].max)+' / ':''}${fmtN(w[k].est)}`).join(' · ')}</p></div>
    </div>
    </div>
    ${o.signed||o.void||o.closed?'':`<div class="chips">${can.leg(u)?`<button class="btn" data-act="ofp-sign" data-id="${esc(o.ofpId)}">${ICON.check}OFP zkontrolováno – podpis velitele</button>`:''}</div>`}
  </section>
  <section class="panel ostep ${done.fuel?'done':''}" id="ofps-fuel">${stepH('fuel','Palivo a olej před odletem')}
    ${fuelStep}
  </section>
  <section class="panel ostep ${done.perf?'done':''}" id="ofps-perf">${stepH('perf','Performance')}
    <div class="fgrid">${ofpIn(o,'to_w','TO weight',{num:true})}${ofpIn(o,'to_dist','TO dist',{num:true})}${ofpIn(o,'to_pwr','Power')}${ofpIn(o,'to_flaps','Flaps')}${ofpIn(o,'v1','V1',{num:true})}${ofpIn(o,'vr','VR',{num:true})}${ofpIn(o,'v2','V2',{num:true})}${ofpIn(o,'vfto','VFTO',{num:true})}</div>
    <div class="emr"><p class="label">Emergency return</p><div class="fgrid">${ofpIn(o,'emr_vref','EMR VREF',{num:true})}${ofpIn(o,'emr_vapp','EMR VAPP',{num:true})}</div></div>
  </section>
  ${!o.closed&&!o.void?`<div class="chips" style="justify-content:flex-end"><button type="button" class="btn primary" data-act="ofp-ph" data-id="${esc(o.ofpId)}|flight">Pokračovat: Let ›</button></div>`:''}`)}
  ${sec('flight',railWrap(o,`${!l&&mode()==='crew'&&!o.closed&&!o.void?`<div class="warnline caution">Let ještě není zahájený – palivo a security search jsou v části <button type="button" class="linkbtn" style="display:inline;min-height:0;padding:0" data-act="ofp-goto" data-id="pre|fuel">Před letem</button>.</div>`:''}
  <section class="panel ostep ${done.dep?'done':''}" id="ofps-dep">${stepH('dep','Před odletem','ATIS, clearance, taxi a kontrola výškoměrů.',`<button type="button" class="btn sm" data-act="deice" data-id="${esc(o.ofpId)}">DEICE</button>`)}
    <div><p class="label">Kontrola výškoměrů on ground (ft)</p><div class="fgrid">${ofpIn(o,'rg_lh','LH',{num:true})}${ofpIn(o,'rg_sb','SBY',{num:true})}${ofpIn(o,'rg_rh','RH',{num:true})}</div></div>
    ${self.ETL_ATIS?`<div class="atf-pair">${ETL_ATIS.field(o,'atisDep',LK)}${ETL_ATIS.field(o,'clr',LK)}${ETL_ATIS.field(o,'taxiDep',LK)}</div>`:`<div class="fgrid wide">${ofpIn(o,'atisDep','ATIS DEP',{area:true})}${ofpIn(o,'clr','ATC clearance',{area:true})}</div>`}
    <div><p class="label">Kontrola výškoměrů RVSM (ft)</p>
      <div class="fgrid rvsm-only" ${nonR?'hidden':''}>${ofpIn(o,'re_lh','Entry FL LH',{num:true})}${ofpIn(o,'re_sb','Entry FL SBY',{num:true})}${ofpIn(o,'re_rh','Entry FL RH',{num:true})}</div>
      <label class="check"><input type="checkbox" data-of="nonRvsm" ${nonR?'checked':''} ${LK?'disabled':''}><span>Let není prováděn v RVSM</span></label></div>
  </section>
  <section class="panel ostep ${done.route?'done':''}" id="ofps-route">${stepH('route','Odlet a trať','ETO = čas vzletu + plánovaný čas z OFP; po vyplnění ATO se další ETO počítají od skutečného času, direct je zkrátí.')}
    ${l&&parseHM(l.off)!=null?`<p class="mono">Off-block ${esc(l.out||'–')}Z · vzlet ${esc(l.off)}Z <span class="muted">z ATL</span></p>`:`<div class="t4grid" style="max-width:420px;grid-template-columns:repeat(2,minmax(0,1fr))">${[['x_out','Off-block',ofpVal(o,'x_out')],['x_off','Vzlet (ATD)',ofpVal(o,'x_off')||ofpVal(o,'atd')]].map(([k,lb,val])=>`<label class="fld"><span>${lb}</span><input type="text" class="t4 ofp-t${NPI()}" data-of="${k}" data-now="1" value="${esc(val)}" inputmode="${NPM()}" maxlength="5" placeholder="––:––" ${LK?'disabled':''}></label>`).join('')}</div>`}
    <div class="scroll-x"><table class="plain ofplog"><thead><tr><th>Direct</th><th>WPT · poznámka</th><th>AWY / FL</th><th class="r">Dist</th><th class="r">Čas</th><th class="r">ETO</th><th>ATO</th><th class="r">MREQ</th><th>Palivo ACT · ±</th></tr></thead><tbody>${wrows}</tbody></table></div>${dctSum}
    ${LK||!W.length?'':`<div class="chips"><button type="button" class="btn sm" data-act="ofp-xpt-add" data-id="${esc(o.ofpId)}">${ICON.plus}Bod od ATC (mimo plán)</button></div>`}
  </section>
  ${ofpDivertPanel(o,LK)}
  <section class="panel ostep ${done.arr?'done':''}" id="ofps-arr">${stepH('arr','Přílet a přistání'+(ofpVal(o,'dv')?' – DIVERT '+esc(divTo(o)):''))}
    ${self.ETL_ATIS?`<div class="atf-pair">${ETL_ATIS.field(o,'atisArr',LK)}${ofpVal(o,'dv')?ETL_ATIS.field(o,'atisDiv',LK):''}${ETL_ATIS.field(o,'clrArr',LK)}${ETL_ATIS.field(o,'taxiArr',LK)}</div>`:`<div class="fgrid wide">${ofpIn(o,'atisArr','ATIS ARR',{area:true})}</div>`}
    <div><p class="label">Přistávací data</p><div class="fgrid">${ofpIn(o,'ld_w','LD weight',{num:true})}${ofpIn(o,'ld_dist','LD dist',{num:true})}${ofpIn(o,'vref','VREF',{num:true})}${ofpIn(o,'vapp','VAPP',{num:true})}${ofpIn(o,'vfs','VFS',{num:true})}${ofpIn(o,'magrad','MA grad')}${ofpIn(o,'ld167','LD × 1,67',{num:true})}</div></div>
    <div id="ofps-land"><p class="label">Přistání</p>${ofpLandingStep(o)}</div>
  </section>
  ${!o.closed&&!o.void?`<div class="chips" style="justify-content:flex-end"><button type="button" class="btn primary" data-act="ofp-ph" data-id="${esc(o.ofpId)}|close">Pokračovat: Shrnutí letu ›</button></div>`:''}`,LK))}
  ${sec('close',`<section class="panel ostep ${done.close?'done':''}" id="ofps-close">${stepH('close','Shrnutí letu','Zkontrolujte a případně opravte časy a palivo, doplňte závady – pak kapitán podepíše záznam do ATL.')}
    ${ofpClosePanel(o,u,atl)}
  </section>`)}
  <div class="panel" id="ofps-notes"><p class="label">Poznámky letu</p>${fnOverview(o,LK)}
    ${ofpVal(o,'notes')?ofpIn(o,'notes','Další poznámky',{area:true,full:true}):''}<p class="muted" style="font-size:.86rem">Vyplněné údaje i každá změna se ukládají automaticky.</p>
    ${!o.void&&!l&&can.leg(u)?`<div class="links"><button type="button" class="linkbtn" data-act="ofp-void" data-id="${esc(o.ofpId)}">Zrušit tento OFP (špatný soubor, nahrazen novějším)</button></div>`:''}${delLink('ofp:'+o.ofpId,'Smazat tento OFP')}</div>
  </div>`;
}

/* --- OFP as PDF: print, archive, send. Built in the iPad, works without signal. --- */
let pdfKit=null;
function loadPdfKit(){
  if(!pdfKit)pdfKit=(async()=>{
    if(!window.PDFLib)await loadScript('vendor/pdf-lib.min.js');if(!window.fontkit)await loadScript('vendor/fontkit.min.js');
    const get=async f=>{const r=await fetch('fonts/pdf/'+f);if(!r.ok)throw new Error('Písmo pro PDF se nenačetlo.');return r.arrayBuffer()};
    const [b,bs,m,ms]=await Promise.all(['barlow-400.ttf','barlow-600.ttf','plexmono-400.ttf','plexmono-600.ttf'].map(get));
    return {lib:window.PDFLib,fk:window.fontkit,fonts:{b,bs,m,ms}};
  })().catch(e=>{pdfKit=null;throw e});
  return pdfKit;
}
async function ofpPdf(o){
  ofpFlush();
  const {lib,fk,fonts}=await loadPdfKit();const {PDFDocument,rgb}=lib;
  const doc=await PDFDocument.create();doc.registerFontkit(fk);
  const F={b:await doc.embedFont(fonts.b,{subset:true}),bs:await doc.embedFont(fonts.bs,{subset:true}),m:await doc.embedFont(fonts.m,{subset:true}),ms:await doc.embedFont(fonts.ms,{subset:true})};
  const C={ink:rgb(.08,.11,.15),mute:rgb(.42,.46,.52),line:rgb(.80,.83,.87),soft:rgb(.95,.96,.97),ok:rgb(.09,.47,.29),caut:rgb(.60,.36,.02),warn:rgb(.69,.16,.13)};
  const PW=595.28,PH=841.89,M=34,CW=PW-2*M,BOT=48;
  let page,y;const pages=[];
  const clean=(v,f)=>{let t=String(v==null?'':v).replace(/[   ]/g,' ').replace(/[^\S\n ]+/g,' ');if(f!=='m'&&f!=='ms')t=t.replace(/[→←]/g,'-').replace(/↑/g,'^').replace(/↓/g,'v');return t};
  const tw=(t,f,sz)=>F[f].widthOfTextAtSize(clean(TX(t),f),sz);
  const T=(t,x,yy,f='b',sz=9,c=C.ink)=>{t=clean(TX(t),f);if(t)page.drawText(t,{x,y:yy,size:sz,font:F[f],color:c})};
  const TR=(t,xr,yy,f='m',sz=8.5,c=C.ink)=>T(t,xr-tw(t,f,sz),yy,f,sz,c);
  const fit=(t,f,sz,w)=>{t=clean(t,f);if(tw(t,f,sz)<=w)return t;while(t.length>1&&tw(t+'…',f,sz)>w)t=t.slice(0,-1);return t+'…'};
  const wrap=(t,f,sz,w)=>{const out=[];for(const para of clean(TX(t),f).split('\n')){let line='';for(let word of para.split(' ')){
      while(tw(word,f,sz)>w){let k=word.length;while(k>1&&tw(word.slice(0,k),f,sz)>w)k--;if(line){out.push(line);line=''}out.push(word.slice(0,k));word=word.slice(k)}
      const cand=line?line+' '+word:word;if(tw(cand,f,sz)>w&&line){out.push(line);line=word}else line=cand}
    out.push(line)}return out};
  const HL=(yy,x1=M,x2=PW-M,c=C.line,th=.6)=>page.drawLine({start:{x:x1,y:yy},end:{x:x2,y:yy},thickness:th,color:c});
  const newPage=()=>{page=doc.addPage([PW,PH]);pages.push(page);y=PH-M};
  const need=h=>{if(y-h<BOT){newPage();return true}return false};
  const val=k=>ofpVal(o,k);const dash=v=>v==null||String(v).trim()===''?'–':String(v).trim();
  const l=o.leg;const f=o.fuel||{},w=o.weights||{};const cfg=S.cfg;
  const {atd,nonR,W,dcts,xdcts,skip,xskip,etoAdj}=ofpCalc(o);
  const section=t=>{need(34);y-=14;T(t.toUpperCase(),M,y,'bs',8,C.mute);y-=4;HL(y);y-=11};
  // label/value cells in columns
  const cells=(items,cols)=>{const cw=CW/cols;for(let i=0;i<items.length;i+=cols){const row=items.slice(i,i+cols);
      const lines=row.map(([,v,o2])=>wrap(dash(v),(o2&&o2.font)||'m',8.5,cw-8));const h=10+Math.max(...lines.map(x=>x.length))*10.5+4;need(h);
      row.forEach(([lab,,o2],j)=>{const x=M+j*cw;T(lab,x,y,'b',7,C.mute);lines[j].forEach((ln,k)=>T(ln,x,y-10.5-k*10.5,(o2&&o2.font)||'m',8.5,(o2&&o2.color)||C.ink))});
      y-=h}};
  newPage();
  // --- header ---
  const opn=[cfg.opName,cfg.aoc].filter(Boolean).join(' · ');
  T(opn||'eTechLog',M,y-2,'bs',9,C.mute);TR('OPERATIONAL FLIGHT PLAN',PW-M,y-2,'bs',9,C.mute);y-=24;
  T(`${o.flt||''}  ${o.dep||''} – ${o.des||''}`,M,y,'ms',17);
  const st=o.void?['ZRUŠENO',C.warn]:o.closed?['UZAVŘENO',C.ok]:l&&l.state==='closed'?['LET UZAVŘEN, OFP NEUZAVŘENO',C.caut]:['ROZPRACOVÁNO',C.caut];
  TR(st[0],PW-M,y+2,'bs',10,st[1]);y-=16;
  const dTxt=l&&l.date&&l.date!==o.date?`${fmtDate(l.date)} (plán ${fmtDate(o.date)})`:fmtDate(o.date);
  T(`${dTxt}  ·  STD ${o.std||'–'}Z  ·  STA ${o.sta||'–'}Z  ·  ${o.reg||''} ${o.type||''}  ·  ALTN ${o.altn||'–'}${o.altn2?' / '+o.altn2:''}${ofpTof(o)?'  ·  T/O ALTN '+ofpTof(o):''}${o.era?'  ·  ERA '+o.era:''}  ·  OFP ${o.ofpId}`,M,y,'m',8.5);y-=12;
  const cr=ofpCrew(o);
  T(`PIC ${cr.picN||'–'}  ·  SIC ${cr.sicN||'–'}  ·  Palubní průvodčí ${cr.caN||'–'}  ·  CMD v OFP ${o.cmd||'–'}`,M,y,'b',9);y-=8;HL(y,M,PW-M,C.ink,1);y-=4;
  // --- plan and fuel ---
  section('Plán letu');
  cells([['Vzdálenost',`${fmtN(o.dist)} NM`],['Max FL',o.maxFl],['Vítr',o.wind],['PAX M/F/C/I · POB',`${o.pax?`${o.pax.m}/${o.pax.f}/${o.pax.c}/${o.pax.i} (${o.totPax??'–'})`:(o.totPax??'–')+' PAX'} · POB ${o.pob??'–'}`],['Cargo',o.cargo!=null?fmtN(o.cargo)+' lb':''],['Druh',o.ops]],6);
  if(o.route){need(24);T('ATC route',M,y,'b',7,C.mute);y-=10.5;for(const ln of wrap(o.route,'m',8,CW)){need(10);T(ln,M,y,'m',8);y-=10}y-=2}
  section('Palivo (lbs)');
  const fk2=[['trip','Trip'],['altn','Alternate'],['cont','Contingency'],['final','Final reserve'],['taxi','Taxi'],['add','Additional'],['extra','Extra'],['discr','Discretionary']].filter(([k])=>f[k]);
  cells(fk2.map(([k,lb])=>[lb,`${fmtN(f[k].fuel)}${f[k].time?'  '+f[k].time:''}`]).concat([['Ramp MREQ',fmtN(f.rampMreq),{font:'ms'}],['Ramp EST',fmtN(f.rampEst)],['Used CALC',fmtN(f.usedCalc)]]),6);
  const wk=['ZFM','TOM','ELM','PLD','FUEL'].filter(k=>w[k]);if(wk.length)cells(wk.map(k=>[k+' max / est (lb)',`${w[k].max?fmtN(w[k].max)+' / ':''}${fmtN(w[k].est)}`]),5);
  // --- before departure ---
  section('Před odletem');
  const vn=k=>[val(k),...fnAt(o,k)].filter(Boolean).join(' · ');
  cells([['ATC clearance',vn('clr')],['ATIS DEP',vn('atisDep')]],2);
  if(vn('taxiDep'))cells([['Taxi '+(o.dep||''),vn('taxiDep')]],1);
  cells([['Výškoměry on ground LH',val('rg_lh')],['SBY',val('rg_sb')],['RH',val('rg_rh')]].concat(nonR?[['RVSM','let není prováděn v RVSM',{font:'b'}]]:[['RVSM entry FL LH',val('re_lh')],['SBY',val('re_sb')],['RH',val('re_rh')]]),6);
  cells([['TO weight',val('to_w')],['TO dist',val('to_dist')],['Power',val('to_pwr')],['Flaps',val('to_flaps')],['V1',val('v1')],['VR',val('vr')],['V2',val('v2')],['VFTO',val('vfto')],['EMR VREF',val('emr_vref')],['EMR VAPP',val('emr_vapp')]],6);
  const offb=l&&l.state==='closed'?l.out:val('x_out'),tko=l&&parseHM(l.off)!=null?l.off:(val('x_off')||val('atd'));
  cells([['Off-block (UTC)',offb,{font:'ms'}],['Vzlet / ATD (UTC)',tko,{font:'ms'}],['Podpis velitele',o.signed?`${o.signed.name} · ${fmtTs(o.signed.at)}`:'nepodepsáno',{font:'b',color:o.signed?C.ink:C.warn}]],3);
  // --- nav log ---
  section('Navigační log');const XPP=ofpXpts(o);
  const cols=[['WPT',70,'l'],['AWY / FL',62,'l'],['DIST',34,'r'],['ACC',34,'r'],['ČAS',34,'r'],['ETO',36,'r'],['ATO',36,'r'],['MREQ',44,'r'],['ACT',44,'r'],['±',38,'r']];
  const used=cols.reduce((a,c)=>a+c[1],0);cols.push(['Poznámka',CW-used,'l']);
  const head=()=>{page.drawRectangle({x:M,y:y-4,width:CW,height:14,color:C.soft});let x=M;for(const [h,wd,al] of cols){if(al==='r')TR(h,x+wd-3,y,'bs',7,C.mute);else T(h,x+3,y,'bs',7,C.mute);x+=wd}y-=16};
  need(40);head();
  W.forEach((p,i)=>{
    if(p.rvsm){if(nonR)return;if(need(14))head();
      T(`RVSM ALT DIFF (ft)   LH ${dash(val('r'+i+'_lh'))}   SBY ${dash(val('r'+i+'_sb'))}   RH ${dash(val('r'+i+'_rh'))}`,M+3,y,'m',8,C.ink);y-=6;HL(y);y-=9;return}
    const sk=skip.has(i);const d=dcts.find(x=>x.to===i);const isD=!!d;
    const note=[val('w'+i+'_note'),...fnAt(o,'w'+i+'_note')].filter(Boolean).join(NOTE_SEP);const noteL=note?wrap(note,'ms',7,cols[10][1]-6):[];
    const rh=Math.max(20,8+Math.max(2,noteL.length)*9);if(need(rh))head();
    const act=num(val('w'+i+'_fuel'));const diff=act!=null&&p.mreq!=null?act-p.mreq:null;
    const cc=sk?C.mute:C.ink;let x=M;
    T(fit(p.wpt+(isD?' DCT':''),'ms',8.5,cols[0][1]-4),x+3,y,'ms',8.5,cc);T(fit(sk?'vynecháno (DCT)':d?`z ${d.fromLbl}${d.min?` −${d.min} min`:''}`:(p.name||''),'b',6.8,cols[0][1]-4),x+3,y-9,'b',6.8,sk||d?C.caut:C.mute);x+=cols[0][1];
    T(fit(p.awy||'','m',7.5,cols[1][1]-4),x+3,y,'m',7.5,cc);T(fit(p.fl||'','m',7.5,cols[1][1]-4),x+3,y-9,'m',7.5,C.mute);x+=cols[1][1];
    const rv=[p.distInt??'',p.distAcc??'',p.tAcc||'',sk?'–':(etoAdj(p.tAcc,i)||'–'),sk?'–':dash(val('w'+i+'_ato')),fmtN(p.mreq),act!=null?fmtN(act):'–',diff==null?'':(diff>0?'+':'')+fmtN(diff)];
    rv.forEach((t,k)=>{const c=cols[k+2];const col=k===4&&t!=='–'?C.ink:k===7&&diff!=null?(diff<0?C.warn:C.ok):cc;TR(String(t),x+c[1]-3,y,k===4||k===6?'ms':'m',8,col);x+=c[1]});
    noteL.forEach((ln,k)=>T(ln,x+3,y-k*9,'ms',7));
    y-=rh-8;HL(y);y-=9;
    // points from ATC added after this one
    for(const xp of XPP.filter(q=>+q.after===i)){const k='u'+xp.id;const nt=[val(k+'_note'),...fnAt(o,k+'_note')].filter(Boolean).join(NOTE_SEP);const nL=nt?wrap(nt,'ms',7,cols[10][1]-6):[];
      const h2=Math.max(20,8+Math.max(2,nL.length)*9);if(need(h2))head();let x2=M;
      T(fit(xp.wpt,'ms',8.5,cols[0][1]-4),x2+3,y,'ms',8.5,C.ink);T(fit(xskip.has(xp.id)?'ATC, vynecháno':xdcts.some(d=>d.xid===xp.id)?'ATC, DCT':'ATC, mimo plán','b',6.8,cols[0][1]-4),x2+3,y-9,'b',6.8,C.caut);x2+=cols[0][1]+cols[1][1];
      const fa=num(val(k+'_fuel'));['','','',dash(val(k+'_eto')),dash(val(k+'_ato')),'–',fa!=null?fmtN(fa):'–',''].forEach((t2,kk)=>{const c=cols[kk+2];TR(String(t2),x2+c[1]-3,y,kk===4||kk===6?'ms':'m',8,C.ink);x2+=c[1]});
      nL.forEach((ln,kk)=>T(ln,x2+3,y-kk*9,'ms',7));y-=h2-8;HL(y);y-=9}
  });
  if(nonR){need(14);T('Let není prováděn v RVSM.',M+3,y,'b',8,C.mute);y-=12}
  if(dcts.length||xdcts.length){need(14);for(const d of dcts){need(11);T(`DCT ${d.fromLbl} - ${W[d.to].wpt}${d.saved?`: zkráceno o ${d.saved} NM, ~${d.min} min`:''}`,M+3,y,'b',8,C.caut);y-=11}
    for(const d of xdcts){need(11);T(`DCT ${d.fromLbl} - ${d.wpt} (bod od ATC)`,M+3,y,'b',8,C.caut);y-=11}}
  if(val('dv')){
    const dm=divMode(o);
    section((dm==='x'?'Divert – jiné letiště → ':'Divert – route to alternate → ')+divTo(o));
    cells([['Začátek divertu (UTC)',val('dv_start'),{font:'ms'}],['Letiště',divTo(o),{font:'ms'}]],4);
    if(dm==='x'){const rows=divManual(o).filter(r=>r.wpt||r.ato||r.fuel||r.note);
      if(rows.length){need(30);T('BOD',M+3,y,'bs',7,C.mute);T('ČAS PŘELETU',M+160,y,'bs',7,C.mute);T('PALIVO',M+280,y,'bs',7,C.mute);T('POZNÁMKA',M+380,y,'bs',7,C.mute);y-=12;
        for(const r of rows){const nl=r.note?wrap(r.note,'ms',7,CW-386):[];need(Math.max(14,6+nl.length*9));T(r.wpt||'–',M+3,y,'ms',8.5);T(r.ato||'–',M+160,y,'ms',8.5);T(r.fuel?fmtN(num(r.fuel)):'–',M+280,y,'m',8.5);nl.forEach((ln,k)=>T(ln,M+380,y-k*9,'ms',7));y-=Math.max(6,nl.length*9-3);HL(y);y-=9}}}
    else{const R=divRows(o).filter(r=>!r.rvsm);if(R.length){need(40);head();
      for(const {p,i,eto,act,diff,pre} of R){const note=[val(pre+i+'_note'),...fnAt(o,pre+i+'_note')].filter(Boolean).join(NOTE_SEP);const noteL=note?wrap(note,'ms',7,cols[10][1]-6):[];
        const rh=Math.max(20,8+Math.max(2,noteL.length)*9);if(need(rh))head();let x=M;
        T(fit(p.wpt,'ms',8.5,cols[0][1]-4),x+3,y,'ms',8.5);T(fit(p.name||'','b',6.8,cols[0][1]-4),x+3,y-9,'b',6.8,C.mute);x+=cols[0][1];
        T(fit(p.awy||'','m',7.5,cols[1][1]-4),x+3,y,'m',7.5);T(fit(p.fl||'','m',7.5,cols[1][1]-4),x+3,y-9,'m',7.5,C.mute);x+=cols[1][1];
        [p.distInt??'',p.distAcc??'',p.tAcc||'',eto||'–',dash(val(pre+i+'_ato')),fmtN(p.mreq),act!=null?fmtN(act):'–',diff==null?'':(diff>0?'+':'')+fmtN(diff)].forEach((t,k)=>{const c=cols[k+2];TR(String(t),x+c[1]-3,y,k===4||k===6?'ms':'m',8,k===7&&diff!=null?(diff<0?C.warn:C.ok):C.ink);x+=c[1]});
        noteL.forEach((ln,k)=>T(ln,x+3,y-k*9,'ms',7));y-=rh-8;HL(y);y-=9}}}
  }
  // --- arrival ---
  section('Přílet'+(val('dv')?' – divert '+divTo(o):''));
  {const ac=[['ATIS ARR '+(o.des||''),vn('atisArr')]];if(vn('atisDiv'))ac.push(['ATIS divert '+divTo(o),vn('atisDiv')]);if(vn('clrArr'))ac.push(['Příletová clearance',vn('clrArr')]);cells(ac,ac.length);
   if(vn('taxiArr'))cells([['Taxi '+(val('dv')?divTo(o):(o.des||'')),vn('taxiArr')]],1)}
  cells([['LD weight',val('ld_w')],['LD dist',val('ld_dist')],['VREF',val('vref')],['VAPP',val('vapp')],['VFS',val('vfs')],['MA grad',val('magrad')],['LD × 1,67',val('ld167')]],7);
  // --- ATL ---
  section('Technický deník (ATL)');
  if(l&&l.state==='closed'){
    const pf=l.pf&&S.users[l.pf];
    cells([['Off-block',l.out,{font:'ms'}],['Vzlet',l.off,{font:'ms'}],['Přistání',l.on,{font:'ms'}],['On-block',l.in,{font:'ms'}],['Block',hm(l.block),{font:'ms'}],['Flight',hm(l.air),{font:'ms'}],
      ['Palivo na odlet',l.fuelBlk!=null?fmtN(l.fuelBlk)+' lbs':''],['Spáleno',l.fuelBurn!=null?`${fmtN(l.fuelBurn)} lbs (plán ${fmtN(f.usedCalc)})`:''],['Po přistání',l.fuelRem!=null?fmtN(l.fuelRem)+' lbs':''],['Přiblížení',l.app],['Přistání (počet)',l.ldg],['Pilot flying',pf?pf.name:''],['Olej doplněn L / P',parseOil(l.oil)?l.oil+' l':'–',{font:'ms'}],
      ['Stránka ATL',l.page?l.page+'/'+l.idx:''],['Let podepsal',l.signed?`${l.signed.name} · ${fmtTs(l.signed.at)}`:'',{font:'b'}]],6);
  }else{
    cells([['Přistání',val('x_on'),{font:'ms'}],['On-block',val('x_in'),{font:'ms'}],['Po přistání (lbs)',val('x_fuelRem')],['Spáleno (lbs)',val('x_fuelBurn')],['Přiblížení',val('x_app')==='OTHER'?val('x_appOther'):val('x_app')],['Olej doplněn L / P',(val('o_oilL')||val('o_oilR'))?`${val('o_oilL')||0} / ${val('o_oilR')||0} l`:'–',{font:'ms'}],['Závada',val('x_defText')||'NIL',{font:'b'}]],6);
    need(12);T(l?'Let v ATL ještě není uzavřený – údaje jsou z rozpracovaného OFP.':'Podle tohoto OFP zatím nebyl zahájen let v ATL.',M,y,'b',8,C.caut);y-=12;
  }
  {const FT=fnTargets(o),fn=fnList(o).filter(n=>!n.to||!FT.some(t=>t.k===n.to)).map(fnTxt);if(fn.length){section('Poznámky letu');for(const x of fn)for(const ln of wrap(x,'b',9,CW)){need(12);T(ln,M,y,'b',9);y-=12}}}
  if(String(val('notes')).trim()){section('Poznámky');for(const ln of wrap(val('notes'),'b',9,CW)){need(12);T(ln,M,y,'b',9);y-=12}}
  // --- signatures ---
  section('Podpisy a záznam');
  const sig=[];
  sig.push(['OFP podepsal (velitel)',o.signed?`${o.signed.name} · ${fmtTs(o.signed.at)} · zařízení ${o.signed.dev||'–'}`:'nepodepsáno']);
  (o.reopened||[]).forEach(r=>sig.push(['Znovu otevřel',`${r.name} · ${fmtTs(r.at)} · důvod: ${r.reason||'–'}`]));
  if(o.closed)sig.push(['OFP uzavřel',`${o.closed.name} · ${fmtTs(o.closed.at)}${o.closed.dev?' · zařízení '+o.closed.dev:''}`]);
  if(o.closed&&o.missing&&o.missing.length)sig.push(['Při uzavření chybělo',o.missing.join(', ')]);
  if(o.void)sig.push(['Zrušil',`${o.void.name} · ${fmtTs(o.void.at)} · ${o.void.reason||''}`]);
  sig.push(['Importováno',`${o.imported?o.imported.name+' · '+fmtTs(o.imported.at):''}${o.file?' · '+o.file:''}`]);
  for(const [a,b] of sig){const ls=wrap(b,'b',8.5,CW-130);need(ls.length*11+2);T(a,M,y,'b',8,C.mute);ls.forEach((ln,k)=>T(ln,M+130,y-k*11,'b',8.5));y-=ls.length*11+2}
  need(26);y-=6;for(const ln of wrap(`Vytvořeno ${fmtTs(new Date().toISOString())} v zařízení ${DEV}, eTechLog ${window.ETL_VERSION||''}. Elektronický záznam: údaje a podpisy (PIN) jsou uložené jako neměnné záznamy s časem a autorem v auditu eTechLogu.`,'b',7.5,CW)){T(ln,M,y,'b',7.5,C.mute);y-=9.5}
  // --- footer on every page ---
  pages.forEach((pg,i)=>{page=pg;HL(30,M,PW-M,C.line,.5);T(`${o.flt||''} ${o.dep||''}-${o.des||''} · ${l&&l.date?fmtDate(l.date):fmtDate(o.date)} · OFP ${o.ofpId}`,M,19,'m',7,C.mute);TR(`${st[0]} · strana ${i+1}/${pages.length}`,PW-M,19,'b',7,C.mute)});
  doc.setTitle(`OFP ${o.flt||''} ${o.dep||''}-${o.des||''} ${o.ofpId}`);doc.setAuthor(opn||'eTechLog');doc.setCreator('eTechLog');doc.setProducer('eTechLog');
  const bytes=await doc.save();
  const dt=String((l&&l.date)||o.date||'').replace(/\D/g,'');
  return {bytes,name:`OFP-${clean(o.flt||'').replace(/[^A-Z0-9]/gi,'')}-${o.dep||''}-${o.des||''}-${dt}.pdf`};
}
let pdfOut=null;
async function openOfpPdf(id){
  const o=ofpOf(id);if(!o)return;
  openSheet('PDF – OFP '+(o.flt||''),`<p id="pdf-st">Vytvářím PDF…</p>`,{focus:false});
  try{
    const r=await ofpPdf(o);
    if(pdfOut)URL.revokeObjectURL(pdfOut.url);
    const blob=new Blob([r.bytes],{type:'application/pdf'});pdfOut={name:r.name,blob,url:URL.createObjectURL(blob)};
    const canShare=(()=>{try{return !!(navigator.canShare&&navigator.canShare({files:[new File([blob],r.name,{type:'application/pdf'})]}))}catch(e){return false}})();
    hoBody(`<p><b class="mono">${esc(r.name)}</b> · ${Math.max(1,Math.round(r.bytes.length/1024))} kB</p>
      <div class="chips">${canShare?`<button type="button" class="btn primary" data-act="pdf-share">Tisk / sdílet / uložit</button>`:''}<a class="btn ${canShare?'':'primary'}" id="pdf-open" href="${pdfOut.url}" download="${esc(r.name)}" target="_blank" rel="noopener">Otevřít PDF</a></div>
      <p class="muted" style="font-size:.86rem">${canShare?'V nabídce sdílení je Tisk (AirPrint), Uložit do Souborů, AirDrop a e-mail.':'PDF se otevře nebo stáhne – vytisknete ho z prohlížeče.'} ${o.closed?'':'OFP ještě není uzavřené – v PDF je označené jako rozpracované.'}</p>`);
  }catch(e){hoBody(`<p class="form-err">PDF se nepodařilo vytvořit: ${esc(e.message||String(e))}</p>`)}
}
function sharePdf(){if(!pdfOut)return;const file=new File([pdfOut.blob],pdfOut.name,{type:'application/pdf'});
  navigator.share({files:[file],title:pdfOut.name}).catch(e=>{if(e&&e.name!=='AbortError'){const a=document.getElementById('pdf-open');if(a)a.click()}})}

/* --- close OFP and transfer to ATL --- */
const XT=[['out','Off-block'],['off','Vzlet'],['on','Přistání'],['in','On-block']];
function xget(o){return k=>{
  if(k==='defOn')return !!String(ofpVal(o,'x_defText')||'').trim();
  if(k==='defText')return ofpVal(o,'x_defText');
  if(k==='off'){const v=ofpVal(o,'x_off');return v||ofpVal(o,'atd')}
  if(k==='ldg'){return ofpVal(o,'x_ldg')||'1'}
  if(k==='cto'){return ofpVal(o,'x_cto')||(ofpVal(o,'dv')?divTo(o):'')}
  if(k==='cdate')return ofpVal(o,'x_cdate')||'';
  if(k==='pic')return ofpCrew(o).pic;
  if(k==='sic')return ofpCrew(o).sic||'-';
  if(k==='sicTxt')return ofpCrew(o).sicTxt||'';
  if(k==='ca')return ofpCrew(o).ca||'';
  if(k==='caTxt')return ofpCrew(o).caTxt||'';
  if(k==='oil'){const L=ofpVal(o,'o_oilL'),R=ofpVal(o,'o_oilR');return (L!==''||R!=='')?`${L||0} / ${R||0}`:''}
  if(k==='oilSvc'){const pd=ofpOilPending(o);return pd?pd.ids:[]}
  if(k==='fuelUp')return ofpVal(o,'f_up');
  if(k==='fuelBlk')return ofpVal(o,'f_blk');
  if(k==='fuelMin')return ofpVal(o,'f_min')||(o.fuel&&o.fuel.rampMreq!=null?String(o.fuel.rampMreq):'');
  return ofpVal(o,'x_'+k)}}
// best guess of today's crew of an aircraft – only a pre-selection, always confirmed by the crew
function crewGuess(acId){
  const ac=S.ac[acId];const today=todayISO();const me2=mode()==='crew'?crewUser():null;
  const last=ac&&[...ac.legs].reverse().find(l=>!l.void&&l.date===today);
  if(last)return {pic:last.pic||'',sic:last.sic||'',sicTxt:last.sicTxt||'',src:'předchozí let'};
  const here=(S.logins[acId+'|'+today]||[]).filter(id=>S.users[id]&&has(S.users[id],'crew'));
  if(me2&&here.length>1)return {pic:me2,sic:here.find(id=>id!==me2)||'',sicTxt:'',src:'přihlášení na iPadech'};
  return {pic:me2||'',sic:'',sicTxt:'',src:me2?'přihlášený pilot':''};
}
// --- crew in the OFP: PIC, SIC, cabin attendant (optional). Goes to the ATL when the OFP is closed.
function cabinOpts(){return Object.values(S.users).filter(x=>x.active!==false&&has(x,'cabin')).sort((a,b)=>a.name.localeCompare(b.name)).map(x=>[x.userId,x.name])}
function ofpCrew(o){const l=o.leg;const g=!o.closed&&!l&&mode()==='crew'?crewGuess(o.acId):null;
  const pic=ofpVal(o,'c_pic')||(l&&l.pic)||(g&&g.pic)||'';
  const sv=ofpVal(o,'c_sic');
  let sic='',sicTxt='';
  if(sv==='?'){sicTxt=String(ofpVal(o,'c_sicTxt')||'').trim()}
  else if(sv&&sv!=='-'){sic=sv}
  else if(!sv){if(l){sic=l.sic||'';sicTxt=l.sicTxt||''}else if(g){sic=g.sic;sicTxt=g.sicTxt}}
  const cv=ofpVal(o,'c_ca');const ca=cv&&cv!=='-'&&cv!=='?'?cv:'';const caTxt=cv==='?'||!cv?String(ofpVal(o,'c_caTxt')||'').trim():'';
  const nm=id=>(S.users[id]||{}).name||'';
  return {pic,sic,sicTxt,ca,caTxt,picN:nm(pic),sicN:sic?nm(sic):(sicTxt?sicTxt+' (ověřit)':''),caN:ca?nm(ca):caTxt,guess:!ofpVal(o,'c_pic')&&!l&&g?g.src:''}}
// alternates from the OFP: header (ALTN / ALTN2: name, ETA; the elevation is not shown – a minus sign is lost in the PDF text) + list of alternates (distance, FL, time, fuel,
// MORA, track, route) + sunrise/sunset. An OFP uploaded before 0.7.13 has only ICAO, distance, FL, time and fuel.
// take-off alternate: what the crew wrote on the OFP (also "none" = empty), else the OFP's TOF line
function ofpTof(o){const d=UI.ofpDirty&&UI.ofpDirty.id===o.ofpId?UI.ofpDirty.data:{};if('tof' in d)return String(d.tof||'');if(o.fill&&o.fill.tof!=null)return String(o.fill.tof);return o.tof||''}
function ofpAltnBlock(o,LK){
  const hdr=[o.altn&&{icao:o.altn,name:o.altnName,elev:o.altnElev,eta:o.altnEta},o.altn2&&{icao:o.altn2,name:o.altn2Name,elev:o.altn2Elev,eta:o.altn2Eta}].filter(Boolean);
  const list=(o.alternates||[]).slice();for(const h of hdr)if(!list.some(a=>a.icao===h.icao))list.push({icao:h.icao});
  const card=(a,i)=>{const h=hdr.find(x=>x.icao===a.icao)||{};const n=i+1;
    const fact=(lb,v)=>v==null||v===''?'':`<span><small>${lb}</small><b class="mono">${v}</b></span>`;
    const facts=[fact('Vzdálenost',a.dist!=null?fmtN(a.dist)+' NM':null),fact('FL',a.fl!=null?String(a.fl).padStart(3,'0'):null),fact('Čas',a.time),fact('Palivo',a.fuel!=null?fmtN(a.fuel)+' lbs':null),fact('MORA',a.mora!=null?fmtN(a.mora)+' ft':null),fact('TC',a.tc?a.tc+'°':null)].join('');
    return `<div class="altn-card">
      <div class="altn-h"><span class="ann info">ALTN${n>1?' '+n:''}</span><b class="mono altn-icao">${esc(a.icao)}</b><span class="altn-name">${esc(a.name&&(!h.name||a.name.startsWith(h.name))?a.name:(h.name||a.name||''))}</span>${h.eta?`<span class="mono">ETA ${esc(h.eta)}Z</span>`:''}</div>
      ${facts?`<div class="altn-f">${facts}</div>`:''}
      ${a.route||a.via?`<p class="altn-r"><small>Trať</small> <span class="mono">${esc(a.route||a.via)}</span></p>`:''}
    </div>`};
  const tof=`<div class="toalt"><label class="fld"><span>Takeoff alternate</span><input type="text" class="icao" data-of="tof" value="${esc(ofpTof(o))}" maxlength="4" placeholder="není" autocapitalize="characters" ${LK?'disabled':''}></label>
    <p class="muted">${o.tof?`<span>Podle OFP:</span> <b class="mono">${esc(o.tof)}</b> ${esc(o.tofName||'')}<br>`:'<span>OFP ho neuvádí.</span> '}<span>Vyplňte, jen když se po vzletu nedá vrátit na odletové letiště (počasí pod minimy pro přistání, výkonnost).</span></p></div>`;
  const era=o.era?`<p class="era"><span class="ann info">ERA</span> <b class="mono">${esc(o.era)}</b> ${esc(o.eraName||'')}</p>`:'';
  return `<div class="ob-altn"><p class="label">Záložní letiště</p>${list.length?`<div class="altn-cards">${list.map(card).join('')}</div>`:''}${era}${tof}</div>`;
}
function ofpCrewPanel(o,LK){const c=ofpCrew(o);const l=o.leg;
  const opt=(list,cur)=>list.map(([v2,t])=>`<option value="${esc(v2)}" ${cur===v2?'selected':''}>${esc(t)}</option>`).join('');
  const sv=ofpVal(o,'c_sic');const sicCur=sv==='-'?'-':(sv==='?'||(!c.sic&&c.sicTxt))?'?':c.sic;
  const cv=ofpVal(o,'c_ca');const caCur=cv==='-'?'-':(cv==='?'||(!c.ca&&c.caTxt))?'?':c.ca;
  const changed=l&&l.state==='closed'&&(c.pic!==l.pic||(c.sic||'')!==(l.sic||''));
  return `${c.guess&&!LK?`<div class="warnline caution" style="margin:0">Posádka předvolena podle: ${esc(c.guess)}. Zkontrolujte, kdo je PIC.</div>`:''}
    <div class="fgrid crewgrid">
      <div class="fld"><span>Kapitán (PIC)</span><select data-of="c_pic" data-prev="${esc(c.pic||'')}" ${LK?'disabled':''}><option value="">–</option>${opt(crewOpts(false),c.pic)}</select>${ofpPfTog(o,'pic','crew')}</div>
      <div class="fld"><span>Druhý pilot (SIC)</span><select data-of="c_sic" ${LK?'disabled':''}><option value="">–</option>${opt(crewOpts(false).filter(x=>x[0]!==c.pic),sicCur)}<option value="-" ${sicCur==='-'?'selected':''}>bez druhého pilota</option><option value="?" ${sicCur==='?'?'selected':''}>Není v seznamu</option></select>${ofpPfTog(o,'sic','crew')}</div>
      <label class="fld"><span>Palubní průvodčí</span><select data-of="c_ca" ${LK?'disabled':''}><option value="">– nepovinné –</option><option value="-" ${caCur==='-'?'selected':''}>bez palubní průvodčí</option>${opt(cabinOpts(),caCur)}<option value="?" ${caCur==='?'?'selected':''}>Není v seznamu</option></select></label>
    </div>
    <div class="fgrid">
      <label class="fld sic-txt" ${sicCur==='?'?'':'hidden'}><span>SIC – jméno (ověří CAMO)</span><input type="text" data-of="c_sicTxt" value="${esc(ofpVal(o,'c_sicTxt')||(c.sicTxt||''))}" placeholder="Jméno a příjmení" ${LK?'disabled':''}></label>
      <label class="fld ca-txt" ${caCur==='?'?'':'hidden'}><span>Palubní průvodčí – jméno</span><input type="text" data-of="c_caTxt" value="${esc(ofpVal(o,'c_caTxt'))}" ${LK?'disabled':''}></label>
    </div>
    ${o.cmd||changed?`<p class="muted" style="font-size:.86rem">${o.cmd?`CMD v OFP: <b class="mono">${esc(o.cmd)}</b>. `:''}${changed?'<span style="color:var(--caution)">Posádka se liší od zápisu v ATL – opravu letu udělá PIC nebo CAMO v ATL.</span>':''}</p>`:''}`}
// --- divert: OFP "route to alternate" becomes the nav log from the decision point ---
// Divert: to one of the OFP alternates (its "route to alternate" becomes the nav log), or to another airport
// with a hand-written routing (point, time overhead, fuel).
function altRoutes(o){const rs=(o.altRoutes&&o.altRoutes.length?o.altRoutes:(o.altWpts&&o.altWpts.length?[o.altWpts]:[]));
  return rs.map((r,i)=>{const pts=r.filter(p=>!p.rvsm);const last=pts[pts.length-1]||{};const icao=(o.alternates||[]).map(a=>a.icao).find(a=>a===last.wpt)||(/^[A-Z]{4}$/.test(last.wpt||'')?last.wpt:(i===0?o.altn:o.altn2))||'';
    return {i,wpts:r,icao,info:(o.alternates||[]).find(a=>a.icao===icao)||null}})}
function divMode(o){const r=ofpVal(o,'dv_r');if(r!=null&&r!=='')return r;const t=String(ofpVal(o,'dv_to')||'').toUpperCase().trim();const rs=altRoutes(o);
  if(t&&(!rs[0]||t!==rs[0].icao))return 'x';return '0'}
function divRoute(o){const m=divMode(o);if(m==='x')return null;return altRoutes(o)[+m]||null}
function divTo(o){const m=divMode(o);if(m==='x')return String(ofpVal(o,'dv_to')||'').toUpperCase().trim();const r=divRoute(o);return r?r.icao:(o.altn||'')}
function divRows(o){
  const r=divRoute(o);const A=r?r.wpts:[];const start=parseHM(ofpVal(o,'dv_start'));const pre=r&&r.i>0?'b'+r.i+'_':'a';
  let lastI=-1,lastT=null;A.forEach((p,i)=>{const t=parseHM(ofpVal(o,pre+i+'_ato'));if(t!=null){lastI=i;lastT=t}});
  return A.map((p,i)=>{if(p.rvsm)return {p,i,rvsm:true,pre};const acc=parseHM(p.tAcc);let eto='';
    if(acc!=null){let t=null;if(lastT!=null&&i>lastI)t=lastT+acc-(parseHM(A[lastI].tAcc)||0);else if(start!=null)t=start+acc;
      if(t!=null){t=((t%1440)+1440)%1440;eto=pad(Math.floor(t/60))+':'+pad(t%60)}}
    const act=num(ofpVal(o,pre+i+'_fuel'));return {p,i,eto,act,pre,diff:act!=null&&p.mreq!=null?act-p.mreq:null}})}
function divManual(o){const n=Math.max(3,+ofpVal(o,'m_n')||0);const out=[];for(let i=0;i<n;i++)out.push({i,wpt:ofpVal(o,'m'+i+'_wpt'),ato:ofpVal(o,'m'+i+'_ato'),fuel:ofpVal(o,'m'+i+'_fuel'),note:ofpVal(o,'m'+i+'_note')});return out}
function ofpDivertPanel(o,LK){
  const on=!!ofpVal(o,'dv');const rs=altRoutes(o);const oid=esc(o.ofpId);
  if(!on){if(LK)return '';
    return `<div class="panel"><p class="label">Divert</p>
      <div class="chips">${rs.map(r=>`<button type="button" class="btn danger" data-act="ofp-divert" data-id="${oid}|${r.i}">DIVERT ${esc(r.icao)}${r.info?` <small class="muted" style="font-weight:500">· ${fmtN(r.info.dist)} NM · ${esc(r.info.time)}</small>`:''}</button>`).join('')}
        ${(()=>{const t=ofpTof(o);return /^[A-Z]{4}$/.test(t)&&!rs.some(r=>r.icao===t)?`<button type="button" class="btn danger" data-act="ofp-divert" data-id="${oid}|x|${esc(t)}">DIVERT ${esc(t)} <small class="muted" style="font-weight:500">· T/O ALTN</small></button>`:''})()}
        <button type="button" class="btn" data-act="ofp-divert" data-id="${oid}|x">DIVERT – jiné letiště</button></div>
      ${rs.length?'':'<p class="muted" style="font-size:.86rem">OFP neobsahuje trať k alternate.</p>'}</div>`}
  const m=divMode(o);const to=divTo(o);
  const head=`<div class="panel-head"><div><p class="label">Divert${m==='x'?' – jiné letiště':' – route to alternate'}</p><h2 class="mono">→ ${esc(to||'????')}</h2></div>${LK?'':`<button type="button" class="btn sm" data-act="ofp-divert-undo" data-id="${oid}">Zrušit divert</button>`}</div>`;
  const startF=`<label class="fld"><span>Začátek divertu (UTC)</span><input type="text" class="t4 ofp-t${NPI()}" data-of="dv_start" data-now="1" value="${esc(ofpVal(o,'dv_start'))}" inputmode="${NPM()}" maxlength="5" placeholder="––:––" ${LK?'disabled':''}></label>`;
  const live=!LK&&!ofpLanded(o);
  if(m==='x'){
    const rows=divManual(o);let li=0;rows.forEach(r=>{if(parseHM(r.ato)!=null)li=r.i});
    const nxt=rows.find(r=>r.i>li&&r.wpt);const lbM=r=>r.wpt||('bod '+(r.i+1));
    return `<div class="panel divert">${head}
      <div class="t4grid" style="max-width:520px;grid-template-columns:repeat(2,minmax(0,1fr))">${startF}<label class="fld"><span>Letiště (ICAO)</span><input type="text" class="icao" data-of="dv_to" value="${esc(ofpVal(o,'dv_to'))}" maxlength="4" placeholder="____" autocapitalize="characters" ${LK?'disabled':''}></label></div>
      
      <div class="scroll-x"><table class="plain ofplog manual"><thead><tr><th>#</th><th>Bod · poznámka</th><th>Čas přeletu</th><th>Palivo (lbs)</th></tr></thead><tbody>
      ${rows.map(r=>`<tr><td class="muted mono">${r.i+1}</td><td><input type="text" data-of="m${r.i}_wpt" value="${esc(r.wpt)}" autocapitalize="characters" placeholder="BOD" style="max-width:160px" ${LK?'disabled':''}><div class="wnote">${noteBtn(o,'m'+r.i+'_note',r.wpt||('bod '+(r.i+1)),LK)}</div></td>
        <td><input type="text" class="t4 ofp-t${NPI()}" data-of="m${r.i}_ato" data-now="1" value="${esc(r.ato)}" inputmode="${NPM()}" maxlength="5" placeholder="––:––" aria-label="ATO ${esc(r.wpt||'')}" ${LK?'disabled':''}></td>
        <td><input type="text" class="ofp-n${NPI()}" data-of="m${r.i}_fuel" value="${esc(r.fuel)}" inputmode="${NPM()}" aria-label="Palivo ${esc(r.wpt||'')}" ${LK?'disabled':''}></td></tr>${live&&r.i===li?nowRow(o,'m'+r.i+'_note',lbM(r),lbM(r)+(nxt?' → '+lbM(nxt):''),4):''}`).join('')}</tbody></table></div>
      ${LK?'':`<div class="chips"><button type="button" class="btn sm" data-act="ofp-dv-add" data-id="${oid}">${ICON.plus}Další bod</button></div>`}</div>`;
  }
  const rows=divRows(o);let li=-1;rows.forEach(r=>{if(!r.rvsm){if(li<0)li=r.i;if(parseHM(ofpVal(o,r.pre+r.i+'_ato'))!=null)li=r.i}});
  const nxA=i=>{const r=rows.find(x=>!x.rvsm&&x.i>i);return r?' → '+r.p.wpt:''};
  return `<div class="panel divert">${head}
    <div class="t4grid" style="max-width:260px;grid-template-columns:1fr">${startF}</div>
    
    <div class="scroll-x"><table class="plain ofplog"><thead><tr><th>WPT · poznámka</th><th>AWY / FL</th><th class="r">Dist</th><th class="r">Čas</th><th class="r">ETO</th><th>ATO</th><th class="r">MREQ</th><th>Palivo ACT · ±</th></tr></thead><tbody>
    ${rows.filter(r=>!r.rvsm).map(({p,i,eto,diff,pre})=>`<tr><td><b class="mono">${esc(p.wpt)}</b>${p.name?`<br><span class="muted" style="font-size:.78rem">${esc(p.name)}</span>`:''}<div class="wnote">${noteBtn(o,pre+i+'_note',p.wpt,LK)}</div></td><td class="mono">${esc(p.awy||'')}<br><span class="muted">${esc(p.fl||'')}</span></td>
      <td class="r mono">${p.distInt??''}<br><span class="muted">${p.distAcc??''}</span></td><td class="r mono">${esc(p.tAcc||'')}</td><td class="r mono"><b>${eto||'–'}</b></td>
      <td><input type="text" class="t4 ofp-t${NPI()}" data-of="${pre}${i}_ato" data-now="1" value="${esc(ofpVal(o,pre+i+'_ato'))}" inputmode="${NPM()}" maxlength="5" placeholder="––:––" aria-label="ATO ${esc(p.wpt)}" ${LK?'disabled':''}></td>
      <td class="r mono">${fmtN(p.mreq)}</td><td><input type="text" class="ofp-n${NPI()}" data-of="${pre}${i}_fuel" value="${esc(ofpVal(o,pre+i+'_fuel'))}" inputmode="${NPM()}" aria-label="Palivo ${esc(p.wpt)}" ${LK?'disabled':''}><span class="wdiff mono" style="color:${diff==null?'inherit':diff<0?'var(--warn)':'var(--ok)'}">${diff==null?'':(diff>0?'+':'')+fmtN(diff)}</span></td></tr>${live&&i===li?nowRow(o,pre+i+'_note',p.wpt,p.wpt+nxA(i),8):''}`).join('')}</tbody></table></div></div>`;
}
function ofpMissing(o){
  const m=[];const v=k=>String(ofpVal(o,k)||'').trim();
  if(!o.signed)m.push('podpis velitele');if(!v('clr'))m.push('ATC clearance');if(!v('atisDep'))m.push('ATIS DEP');if(!v('atisArr'))m.push('ATIS ARR');
  if(!v('v1')||!v('vr')||!v('v2'))m.push('V1/VR/V2');if(!v('vref')||!v('vapp'))m.push('VREF/VAPP');
  if(!v('rg_lh')||!v('rg_rh'))m.push('kontrola výškoměrů on ground');
  if(!v('nonRvsm')&&(!v('re_lh')||!v('re_rh')))m.push('kontrola výškoměrů RVSM (nebo zaškrtnout let mimo RVSM)');
  const W=o.wpts||[];const skip=dctState(o).skip;
  // in a divert the main route ends at the last point flown – the rest was never flown
  const dvEnd=v('dv')?ofpCalc(o).lastPassed:Infinity;
  let ato=0,fu=0;W.forEach((p,i)=>{if(p.rvsm||skip.has(i)||i===0||i>dvEnd)return;if(parseHM(ofpVal(o,'w'+i+'_ato'))==null)ato++;if(num(ofpVal(o,'w'+i+'_fuel'))==null)fu++});
  if(ato)m.push(`ATO u ${ato} bodů`);if(fu)m.push(`palivo u ${fu} bodů`);
  if(!ofpCrew(o).pic)m.push('posádka (PIC)');
  if(!v('f_blk')&&!(o.leg&&o.leg.fuelBlk!=null))m.push('palivo před odletem');
  if(v('dv')&&!v('dv_start'))m.push('začátek divertu');
  if(v('dv')&&divMode(o)==='x'&&!/^[A-Z]{4}$/.test(divTo(o)))m.push('letiště divertu (ICAO)');
  for(const x of ofpOver(o))m.push('nad limitem: '+x);
  return m;
}
function ofpLandTo(o){const l=o.leg;return String(ofpVal(o,'x_cto')||(ofpVal(o,'dv')?divTo(o):(l?l.to:o.des))||'').toUpperCase()}
function ofpIsDivert(o){const pl=o.leg?o.leg.to:o.des;const t=ofpLandTo(o);return !!(ofpVal(o,'dv')||(t&&pl&&t!==pl))}
function ofpPfTog(o,role,grp){const oc=ofpCrew(o);const hasSic=!!(oc.sic||oc.sicTxt);const LK=!!(o.closed||o.void);
  const cur=hasSic?ofpVal(o,'x_pf'):'pic';
  return `<label class="pf-tog"><input type="radio" name="pf-${grp}-${esc(o.ofpId)}" data-of="x_pf" value="${role}" ${cur===role?'checked':''} ${LK||!hasSic?'disabled':''}><span>PF</span></label>`}
function ofpPfField(o){const oc=ofpCrew(o);const pic=S.users[oc.pic],sic=oc.sic&&S.users[oc.sic];const v2=ofpVal(o,'x_pf');const LK=!!(o.closed||o.void);
  if(!sic&&!oc.sicTxt)return `<div class="fld"><span>Pilot Flying</span><b>${esc(pic?pic.name:'PIC')}</b></div>`;
  return `<label class="fld"><span>Pilot Flying</span><select data-of="x_pf" ${LK?'disabled':''}><option value="">– vyberte –</option><option value="pic" ${v2==='pic'?'selected':''}>${esc(pic?pic.name:'PIC')}</option><option value="sic" ${v2==='sic'?'selected':''}>${esc(sic?sic.name:oc.sicTxt)}</option></select></label>`}
function ofpOilFields(o,LK){const pd=ofpOilPending(o);
  return `<div><p class="label">Olej doplněn před letem</p><div class="fgrid">${ofpIn(o,'o_oilL','Motor L (litry)',{dec:true,ph:'0'})}${ofpIn(o,'o_oilR','Motor P (litry)',{dec:true,ph:'0'})}</div>
    ${pd&&o.fill.o_oilL==null&&o.fill.o_oilR==null?`<p class="muted" style="font-size:.86rem;margin:4px 0 0">Předvyplněno – doplnil(a) ${pd.who}. Pokud jste doplnili i vy, přičtěte.</p>`:''}</div>`}
function ofpDep(o){const l=o.leg;const f=num(ofpVal(o,'f_blk'));return f!=null?f:(l&&l.fuelBlk!=null?num(l.fuelBlk):null)}
// block / flight times: the eTechLog keypad with NOW (current UTC)
function ofpTimeIn(o,k,lb,LK){return `<label class="fld"><span>${lb}</span><input type="text" class="t4 ofp-t${NPI()}" data-of="${k}" data-now="1" value="${esc(ofpVal(o,k)||(k==='x_off'?ofpVal(o,'atd'):''))}" inputmode="${NPM()}" maxlength="5" placeholder="––:––" ${LK?'disabled':''}></label>`}
function ofpLandFuel(o,pre,LK){const dep=ofpDep(o);const val=k=>ofpVal(o,k);
  return `<label class="fld"><span>Palivo po přistání (lbs)</span><input type="text" id="${pre}-frem" data-of="x_fuelRem" data-pair="${pre}-fburn" data-dep="${dep??''}" value="${esc(val('x_fuelRem'))}" inputmode="numeric" ${LK?'disabled':''}></label>
    <label class="fld"><span>Spáleno (lbs)</span><input type="text" id="${pre}-fburn" data-of="x_fuelBurn" data-pair="${pre}-frem" data-dep="${dep??''}" value="${esc(val('x_fuelBurn'))}" inputmode="numeric" ${LK?'disabled':''}></label>`}
function ofpAppFields(o,LK){const val=k=>ofpVal(o,k);
  return `<label class="fld"><span>Typ přiblížení</span><select data-of="x_app" ${LK?'disabled':''}><option value="">– vyberte –</option>${APPS.concat(['OTHER']).map(a=>`<option value="${a}" ${val('x_app')===a?'selected':''}>${a==='OTHER'?'Jiné…':a}</option>`).join('')}</select></label>
    <label class="fld app-other" ${val('x_app')==='OTHER'?'':'hidden'}><span>Jiné přiblížení</span><input type="text" data-of="x_appOther" value="${esc(val('x_appOther'))}" autocapitalize="characters" ${LK?'disabled':''}></label>
    <label class="fld"><span>Přistání (počet)</span><input type="text" data-of="x_ldg" value="${esc(val('x_ldg')||'1')}" inputmode="numeric" ${LK?'disabled':''}></label>`}
// page 2 – landing: times, fuel, approach
function ofpLandingStep(o){const l=o.leg;const LK=!!(o.closed||o.void);
  if(l&&l.state==='closed')return `<p class="muted">Přistání je zapsané v ATL: ${esc(l.on)}Z · on-block ${esc(l.in)}Z · palivo po přistání ${fmtN(l.fuelRem)} lbs.</p>`;
  const dep=ofpDep(o);
  return `<div class="t4grid" style="max-width:420px;grid-template-columns:repeat(2,minmax(0,1fr))">${ofpTimeIn(o,'x_on','Čas přistání',LK)}${ofpTimeIn(o,'x_in','On-block',LK)}</div>
    <div class="fgrid">${ofpLandFuel(o,'x',LK)}</div>

    <div class="fgrid">${ofpAppFields(o,LK)}</div>`}
function ofpClosePanel(o,u,atl){
  const l=o.leg;const lk=!!(o.closed||o.void);
  if(o.closed)return `<div class="panel"><div class="panel-head"><p class="label">Uzavřeno</p><span class="ann ok">${esc(o.closed.name)} · ${fmtTs(o.closed.at)}</span></div>${atl}
    ${o.missing&&o.missing.length?`<p class="muted">Při uzavření chybělo: ${esc(o.missing.join(', '))}</p>`:''}
    ${(can.amend(u,l||{pic:null})||has(u,'camo'))?`<div class="links"><button type="button" class="linkbtn" data-act="ofp-reopen" data-id="${esc(o.ofpId)}">Znovu otevřít OFP (oprava s důvodem)</button></div>`:''}</div>`;
  if(o.void)return '';
  if(!l)return `<p class="muted">Let ještě není zahájený. Nejdřív potvrďte palivo a security search v kroku <button type="button" class="linkbtn" style="display:inline;min-height:0;padding:0" data-act="ofp-goto" data-id="pre|fuel">U letadla</button> – pak tady zapíšete přistání a let uzavřete.</p>`;
  if(l.state==='closed')return `<div class="panel"><p class="label">Z technického deníku</p>${atl}<div class="chips">${can.leg(u)?`<button class="btn primary" data-act="ofp-close" data-id="${esc(o.ofpId)}">${ICON.check}Uzavřít OFP</button>`:''}</div><p class="muted" style="font-size:.86rem">Let už je v ATL uzavřený, OFP se jen uzavře a zamkne.</p></div>`;
  const val=k=>ofpVal(o,k);const LK=lk;const f=o.fuel||{};
  const oc=ofpCrew(o);const pic=S.users[oc.pic||l.pic],sic=oc.sic&&S.users[oc.sic];
  const t=k=>val('x_'+k)||(k==='off'?val('atd'):'');const blk=dur(t('out'),t('in')),air=dur(t('off'),t('on'));
  const burn=num(val('x_fuelBurn'));const miss=ofpMissing(o);const go=(ph,st,txt)=>`<button type="button" class="linkbtn" style="display:inline;min-height:0;padding:0 0 0 6px" data-act="ofp-goto" data-id="${ph}|${st}">${txt||'upravit'}</button>`;
  const to=ofpLandTo(o);const isDv=ofpIsDivert(o);
  const pfV=val('x_pf');const pfN=sic||oc.sicTxt?(pfV==='pic'?(pic?pic.name:'PIC'):pfV==='sic'?(sic?sic.name:oc.sicTxt):''):(pic?pic.name:'');
  return `${isDv?`<div class="divert-banner"><b>DIVERT</b> → <span class="mono">${esc(to||'????')}</span> <span>místo plánovaného <s class="mono">${esc(l.to)}</s></span>${val('dv_start')?` · začátek divertu ${esc(val('dv_start'))}Z`:''}</div>`:''}
    <div class="fgrid"><label class="fld"><span>Datum letu (UTC)</span><input type="text" class="t-date" data-of="x_cdate" value="${esc(val('x_cdate')||fmtDate(l.date))}" inputmode="numeric"></label>
      <div class="fld"><span>Let</span><b class="mono" style="font-size:1.1rem">${esc(l.fno||o.flt||'')} · ${esc(l.from)} → <span ${isDv?'style="color:var(--warn)"':''}>${esc(to)}</span></b></div>
      <label class="fld"><span>Kam (při odklonu přepište)</span><input type="text" class="icao" data-of="x_cto" value="${esc(val('x_cto'))}" maxlength="4" placeholder="${esc(val('dv')?divTo(o):l.to)}" autocapitalize="characters"></label></div>
    <div><p class="label">Časy (UTC)</p><div class="t4grid">${ofpTimeIn(o,'x_out','Off-block',LK)}${ofpTimeIn(o,'x_off','Vzlet',LK)}${ofpTimeIn(o,'x_on','Přistání',LK)}${ofpTimeIn(o,'x_in','On-block',LK)}</div>
      <p class="mono" style="margin:6px 0 0">Block <b>${blk!=null?hm(blk):'–'}</b> · flight <b>${air!=null?hm(air):'–'}</b> <span class="muted">(plán trip ${esc(f.trip&&f.trip.time||'–')})</span></p></div>
    <div><p class="label">Palivo</p><div class="fgrid">${ofpIn(o,'f_up','Natankováno (L)',{num:true})}${ofpIn(o,'f_blk','Na odlet (lbs)',{num:true})}${ofpLandFuel(o,'s',LK)}</div>
      <p class="muted" style="font-size:.86rem;margin:4px 0 0">Plán: ramp EST ${fmtN(f.rampEst)} · used CALC ${fmtN(f.usedCalc)} lbs${burn!=null&&f.usedCalc?` · spáleno <b style="color:${burn>f.usedCalc?'var(--caution)':'var(--ok)'}">${burn>f.usedCalc?'+':''}${fmtN(burn-f.usedCalc)}</b> proti plánu`:''}</p></div>
    <dl class="kvgrid">
      <dt>Přiblížení · přistání</dt><dd>${esc(val('x_app')==='OTHER'?val('x_appOther'):val('x_app')||'–')} · ${esc(val('x_ldg')||'1')}× ${go('flight','arr')}</dd>
</dl>
    <div><div class="panel-head" style="margin:0"><p class="label">Posádka</p>${go('pre','crew')}</div>
      <table class="plain crew-sum"><tbody>
        <tr><td class="muted">PIC</td><td><b>${esc(pic?pic.name:'– nevybrán')}</b></td><td class="r">${ofpPfTog(o,'pic','sum')}</td></tr>
        <tr><td class="muted">SIC</td><td>${esc(sic?sic.name:oc.sicTxt?oc.sicTxt:'–')}${!sic&&oc.sicTxt?' <span class="ann caution" style="font-size:.62rem">ověřit</span>':''}</td><td class="r">${ofpPfTog(o,'sic','sum')}</td></tr>
        ${oc.caN?`<tr><td class="muted">CA</td><td>${esc(oc.caN)}</td><td></td></tr>`:''}
      </tbody></table>
      ${(sic||oc.sicTxt)&&!pfN?'<p style="color:var(--warn);margin:4px 0 0;font-size:.9rem">Označte, kdo byl pilot letící (PF).</p>':''}</div>
    ${splitBox('of',!!ofpVal(o,'x_split'),ofpVal(o,'x_splitAcc'),LK)}
    ${ofpOilFields(o,LK)}
    <label class="fld"><span>Závada (prázdné = NIL)</span><textarea data-of="x_defText" placeholder="Jen pokud se během letu objevila závada">${esc(val('x_defText'))}</textarea></label>
    ${miss.length?`<div class="warnline caution" style="margin:0"><b>V OFP chybí:</b> ${esc(miss.join(', '))}. Uzavřít jde i tak – zůstane to zaznamenané.</div>`:''}
    <div class="chips">${can.leg(u)?`<button class="btn primary big" data-act="ofp-close" data-id="${esc(o.ofpId)}">${ICON.check}Potvrdit a zapsat do ATL</button>`:''}</div>
    `;
}
function ofpCloseItem(o,l,miss,toAtl){return ['ofp.close',Object.assign({ofpId:o.ofpId,legId:l?l.legId:null,toAtl,missing:miss},o.defs?{}:{defs:ofpDefsNow(o)})]}
function ofpMissHtml(miss){return miss.length?`<div class="warnline caution"><b>V OFP chybí:</b> ${esc(miss.join(', '))}. Uzavřít jde i tak – chybějící položky zůstanou zaznamenané.</div>`:'<div class="warnline ok" style="margin:0">OFP je vyplněné.</div>'}
// closing in two steps: 1) close the OFP, 2) check the ATL entry and the PIC signs it
function openOfpClose(id){
  ofpFlush();const o=ofpOf(id);if(!o)return;const l=o.leg;const miss=ofpMissing(o);const toAtl=!!(l&&l.state==='open');
  if(toAtl){try{readClose(xget(o),l)}catch(e){openSheet('Nelze uzavřít',`<div class="warnline warn">${esc(e.message)}</div><p class="muted">Doplňte údaje ve shrnutí letu.</p>`,{focus:false});return}}
  if(!toAtl){openSheet('Uzavřít OFP',ofpMissHtml(miss),{submit:'Uzavřít OFP',sign:true,onSubmit:async()=>{
      await checkPin();emit([ofpCloseItem(o,l,miss,false)]);closeSheet();toast('OFP uzavřen')}});return}
  openAtlConfirm(id);
}
function openAtlConfirm(id){
  ofpFlush();const o=ofpOf(id);if(!o||!o.leg||o.leg.state!=='open')return;const l=o.leg;const miss=ofpMissing(o);const ac=S.ac[l.acId];
  let r;try{r=readClose(xget(o),l)}catch(e){openSheet('Nelze zapsat do ATL',`<div class="warnline warn">${esc(e.message)}</div>`,{focus:false});return}
  const p=r.items[0][1];const nm=x=>(S.users[x]||{}).name||'';
  const sicN=p.sic?nm(p.sic):p.sicTxt?p.sicTxt+' (ověřit CAMO)':'–';const pfN=p.pf==='ext'?p.sicTxt:nm(p.pf);
  const dfs=r.items.filter(x=>x[0]==='defect.report').map(x=>x[1]);const dfr=r.items.filter(x=>x[0]==='defect.defer').map(x=>x[1]);
  const html=`<dl class="kvgrid atl-preview">
      <dt>Letadlo · datum</dt><dd><b class="mono">${esc(ac?ac.reg:'')}</b> · ${fmtDate(p.date)}</dd>
      <dt>Let</dt><dd class="mono">${p.fno?esc(p.fno)+' · ':''}${esc(p.from)} → <b ${p.plannedTo?'style="color:var(--warn)"':''}>${esc(p.to)}</b>${p.plannedTo?` <b style="color:var(--warn)">DIVERT</b> <span class="muted">(plán ${esc(p.plannedTo)})</span>`:''}</dd>
      <dt>Časy (UTC)</dt><dd class="mono">off-block ${esc(p.out)} · vzlet ${esc(p.off)} · přistání ${esc(p.on)} · on-block ${esc(p.in)}</dd>
      <dt>Block / flight</dt><dd class="mono"><b>${hm(dur(p.out,p.in))}</b> / <b>${hm(dur(p.off,p.on))}</b></dd>
      <dt>Přistání</dt><dd>${esc(p.ldg)} × · ${esc(p.app)}</dd>
      <dt>Palivo</dt><dd class="mono">natankováno ${fmtN(p.fuelUp??l.fuelUp)} L · odlet ${fmtN(p.fuelBlk??l.fuelBlk)} lbs · po přistání ${fmtN(p.fuelRem)} · spáleno ${fmtN(p.fuelBurn)}${o.fuel&&o.fuel.usedCalc?` <span class="muted">(plán ${fmtN(o.fuel.usedCalc)})</span>`:''}</dd>
      <dt>Olej doplněn</dt><dd class="mono">${p.oil?esc(p.oil)+' l (L / P)':'–'}${p.oilSvc&&p.oilSvc.length?` <span class="muted">z toho na zemi ${p.oilSvc.map(id=>S.oilAdds[id]).filter(Boolean).map(x=>esc(x.who.name)).join(', ')}</span>`:''}</dd>
      <dt>Posádka</dt><dd>PIC <b>${esc(nm(p.pic))}</b> · SIC ${esc(sicN)}${pfN?` · PF ${esc(pfN)}`:''}</dd>
      <dt>Závady</dt><dd>${dfs.length?dfs.map((d,k)=>`<b>${esc(d.text)}</b>${dfr[k]?` – odklad MEL ${esc(dfr[k].melItem)} kat. ${esc(dfr[k].cat)}`:''}`).join('<br>'):'NIL'}</dd></dl>
    ${(()=>{const wv=Array.isArray(r.warn)?r.warn.filter(Boolean).join(' '):(r.warn||'');return wv?`<div class="warnline caution">${esc(wv)}</div>`:''})()}
    <div class="statement">Podpisem kapitán potvrzuje, že údaje odpovídají provedenému letu. Záznam v ATL pak jde opravit jen opravou s důvodem (PIC nebo CAMO).</div>
    ${picPinField(p.pic,'f-picpin')}`;
  const pinF=!!picPinField(p.pic,'f-picpin');
  openSheet('Záznam v ATL – podpis kapitána',(miss.length?`<div class="warnline caution"><b>V OFP chybí:</b> ${esc(miss.join(', '))}.</div>`:'')+html,{submit:'Podepsat záznam v ATL',sign:!pinF,onSubmit:async()=>{
    const r2=readClose(xget(o),l);const signer=await picSign(r2.items[0][1].pic,'f-picpin');
    emit(r2.items.concat([ofpCloseItem(o,l,ofpMissing(o),true)]),signer);closeSheet();window.scrollTo({top:0,behavior:'smooth'});
    toast(`Let ${l.from} → ${r2.to} zapsán do ATL a podepsán${online()?'':' · odešle se, až bude signál'}`);
  }});
}
function startFromOfp(id){
  const o=ofpOf(id);if(!o)return;
  if(mode()==='crew'){
    if(BIND!==o.acId){BIND=o.acId;store.set('etl.bind',BIND)}
    const keep=UI.draft.who;const oc=ofpCrew(o);UI.draft={who:keep,ofpId:o.ofpId,fno:o.flt,to:o.des,fuelMin:o.fuel.rampMreq!=null?String(o.fuel.rampMreq):''};if(ofpVal(o,'c_pic'))UI.draft.pic=oc.pic;if(ofpVal(o,'c_sic'))UI.draft.sic=oc.sic||'-';
    const cur=curFrom(S.ac[o.acId]);if(o.dep&&o.dep!==cur){UI.draft.from=o.dep;UI.draft.fromEdit=true}
    if(o.date!==todayISO()){UI.draft.date=fmtDate(o.date);UI.draft.dateEdit=true}
    saveDraft();closeSheet();UI.crewView='today';render();setTimeout(()=>{const c=document.querySelector('.step.next');if(c)c.scrollIntoView({block:'start',behavior:'smooth'})},40);
  }else{UI.acId=o.acId;closeSheet();render();openStartFlight(o.ofpId)}
}

/* --- audit --- */
function evAc(e){const p=e.p||{};if(p.acId)return p.acId;if(p.legId&&S.legs[p.legId])return S.legs[p.legId].acId;if(p.defId&&S.defects[p.defId])return S.defects[p.defId].acId;return null}
function evText(e){
  const p=e.p||{};const ac=S.ac[evAc(e)];const reg=ac?ac.reg+' · ':'';
  switch(e.type){
    case 'sec.sign':return `${reg}Security ${esc(p.from)} ${esc(p.time)}Z – ${p.result==='FOUND'?'NÁLEZ: '+esc(p.notes):p.result==='NA'?'nebylo nutné, letadlo pod dohledem':'bez nálezu'}`;
    case 'leg.open':return `${reg}Před odletem ${esc(p.from)}→${esc(p.to)} ${fmtDate(p.date)} – bezpečnostní prohlídka ${esc(p.sec&&p.sec.time)}Z${p.sec&&p.sec.result==='FOUND'?' (NÁLEZ)':''} podepsána`;
    case 'leg.sign':return `${reg}Let ${esc(p.from)}–${esc(p.to)} ${fmtDate(p.date)} podepsán${p.paper?' (zpětně z papíru)':''}`;
    case 'leg.amend':return `${reg}Oprava letu – ${esc(Object.keys(p.changes||{}).map(k=>k==='sec'?'security search':k).join(', '))}. Důvod: ${esc(p.reason)}`;
    case 'leg.void':return `${reg}Let zneplatněn. Důvod: ${esc(p.reason)}`;
    case 'crew.login':return `${reg}Přihlášení na iPadu letadla`;
    case 'leg.split':return `${reg}Split duty po letu ${esc((S.legs[p.legId]||{}).from||'')}–${esc((S.legs[p.legId]||{}).to||'')}: ${p.split?(p.split.acc==='basic'?'ano, jiné ubytování':'ano'):'zrušena'}${p.reason?' – '+esc(p.reason):''}`;
    case 'crs.prep':return `${reg}Připraveno k uvolnění (čeká na podpis osvědčujícího personálu): ${p.kind==='rect'?'odstranění závady '+esc((S.defects[p.defId]||{}).no||'')+' – '+esc(p.action):esc(p.scope||'WO '+(p.wo||''))}`;
    case 'crs.prep.drop':return `${reg}Příprava uvolnění zrušena${p.reason?' – '+esc(p.reason):''}`;
    case 'oil.add':return `${reg}Doplněn olej L ${esc(p.l)} l · P ${esc(p.r)} l${p.note?' – '+esc(p.note):''}`;
    case 'defect.report':return `${reg}${p.src==='paper'?'Závada převzata z papírového deníku'+(p.paperPage?' (str. '+esc(p.paperPage)+')':''):'Závada zapsána'}: ${esc(p.text)}`;
    case 'defect.defer':return `${reg}Závada odložena dle MEL ${esc(p.melItem)} kat. ${esc(p.cat)} do ${fmtDate(p.due)}`;
    case 'defect.rectify':return `${reg}Závada odstraněna, CRS – ${esc(p.action)}${p.photos&&p.photos.length?' · foto '+p.photos.length:''}`;
    case 'crs.issue':return `${reg}CRS vydáno, WO ${esc(p.wo||'–')} – ${esc(crsTitle(p))}${p.photos&&p.photos.length?' · foto '+p.photos.length:''}`;
    case 'ac.ground':return `${reg}Letadlo uzemněno: ${esc(p.reason)}`;
    case 'daily.sign':return `${reg}${esc(DLAB(p.kind))} ${fmtDate(p.date)} podepsána${p.items?svcFlagTxt(p):''}`;
    case 'svc.resolve':{const r=S.svc[p.insId];return `${reg}Nedostatek z prohlídky vyřešen: ${esc(svcItemTitle(p.key,r&&r.kind))}${p.note?' – '+esc(p.note):''}`}
    case 'ac.upsert':return p.live&&!p.reg?`Letadlo ${esc((S.ac[p.acId]||{}).reg||'')} uvedeno do elektronického deníku – počáteční stav potvrzen`:`Letadlo ${esc(p.reg||(S.ac[p.acId]||{}).reg||'')} – údaje uloženy`;
    case 'ofp.import':return `${reg}OFP ${esc(p.data&&p.data.flt)} ${esc(p.data&&p.data.dep)}→${esc(p.data&&p.data.des)} ${fmtDate(p.data&&p.data.date)} nahráno (${esc(p.ofpId)})`;
    case 'ofp.fill':return `${reg}OFP ${esc(p.ofpId)} – vyplněno: ${esc(Object.keys(p.data||{}).join(', '))}`;
    case 'ofp.sign':return `${reg}OFP ${esc(p.ofpId)} podepsán velitelem`;
    case 'ofp.void':return `${reg}OFP ${esc(p.ofpId)} zrušen: ${esc(p.reason)}`;
    case 'ofp.close':return `${reg}OFP ${esc(p.ofpId)} uzavřen${p.toAtl?' a přenesen do ATL':''}${p.missing&&p.missing.length?' – chybělo: '+esc(p.missing.join(', ')):''}`;
    case 'ofp.reopen':return `${reg}OFP ${esc(p.ofpId)} znovu otevřen: ${esc(p.reason)}`;
    case 'rec.del':return `${reg}<b>Smazáno v testovacím režimu</b> – ${esc(p.what||'')}${p.n>1?` (celkem ${p.n} záznamů)`:''}`;
    case 'rec.reset':return `<b>Testovací režim – ${p.scope==='all'?'smazáno úplně vše (začátek od nuly)':'smazány všechny provozní záznamy'}</b>`;
    case 'cfg.set':if(Object.keys(p).length===1&&'testDel' in p)return `Testovací režim mazání záznamů ${p.testDel?'zapnut':'vypnut'}`;return `Nastavení provozovatele změněno – pravidla ${esc(FTL_RULES[p.ftlRules]||p.ftlRules||'')}${p.omRef?', '+esc(p.omRef):''}, základny ${esc((p.bases||[]).join(', '))}`;
    case 'user.upsert':return p.pinHash&&Object.keys(p).length===2?`Uživatel ${esc((S.users[p.userId]||{}).name||'')} – změna PINu`:`Uživatel ${esc(p.name||(S.users[p.userId]||{}).name||'')} – údaje uloženy`;
    case 'user.prefs':return `Uživatel ${esc((S.users[p.userId]||{}).name||'')} – nastavení účtu`;
    case 'taxi.route':{const r={name:rtNm(p.name),form:p.form};const a=rtApt(p.apt);return p.on===false?`Taxi trasa ${esc(r.name)} odebrána – ${a?esc(a):'všechna letiště'}`:`Taxi trasa ${esc(rtTok(r))} uložena – ${a?esc(a):'všechna letiště'}`}
  }
  return esc(e.type);
}
function viewAudit(ac){
  const list=[...S.list].reverse().filter(e=>UI.auditAll||evAc(e)===ac.acId).slice(0,300);
  return `<div class="panel"><div class="panel-head"><div><p class="label">Neměnný záznam všech podpisů</p><h2>Audit trail</h2></div><label class="check"><input type="checkbox" id="audit-all" ${UI.auditAll?'checked':''}> Všechna letadla a správa</label></div>
  <p class="muted">Záznamy se nikdy nepřepisují. Oprava letu je nový záznam s důvodem, původní hodnota zůstává v historii.</p>
  <div>${list.map(e=>`<div class="ev"><span class="t">${fmtTs(e.at)}<br>${esc(e.dev)}</span><div><div>${evText(e)}</div><div class="muted" style="font-size:.84rem">${esc(e.bn)}</div></div><span>${S.out.has(e.id)?'<span class="ann caution">čeká</span>':'<span class="ann ok">na serveru</span>'}</span></div>`).join('')||'<p class="muted">Žádné záznamy.</p>'}</div></div>`;
}

/* --- admin --- */
function viewAdmin(u){
  const acs=Object.values(S.ac).sort((a,b)=>String(a.reg).localeCompare(String(b.reg)));
  const users=Object.values(S.users).sort((a,b)=>(a.active===false)-(b.active===false)||a.name.localeCompare(b.name));
  const c=S.cfg;const set=can.settings(u);
  const rules=(c.ofpRules||[]).filter(r=>r&&OFP_FL[r.k]);
  const head=(id,lab,h2,btn)=>`<div class="panel-head"><div><p class="label">${lab}</p><h2>${h2}</h2></div>${btn||''}</div>`;
  const nav=[['adm-op','Provozovatel'],['adm-ac','Letadla',acs.length],['adm-us','Uživatelé',users.filter(x=>x.active!==false).length],['adm-ofp','OFP',rules.length],['adm-rt','Taxi trasy',Object.values(S.taxiRt).filter(r=>r.on).length],['adm-data','Záloha a synchronizace']].concat(has(u,'admin')&&mode()==='office'?[['adm-paper','Lety z papíru']]:[]).concat(has(u,'admin')?[['adm-test','Testovací režim']]:[]);
  const opPanel=`<section class="panel adm-sec" id="adm-op">${head('adm-op','Nastavení provozovatele',`${esc(c.opName||'–')}${c.aoc?` <span class="muted adm-aoc">${esc(c.aoc)}</span>`:''}`,set?`<button class="btn sm" data-act="settings-form">Upravit nastavení</button>`:'<span class="muted">Mění jen správce</span>')}
    <dl class="kvgrid adm-kv"><dt>Domovské základny</dt><dd class="mono">${(c.bases||[]).map(esc).join(', ')||'–'}</dd>
    <dt>Doba letu a služby</dt><dd>${esc(FTL_BY[c.ftlBy]||c.ftlBy)}</dd>
    <dt>Pravidla</dt><dd>${esc(FTL_RULES[c.ftlRules]||c.ftlRules)}${c.omRef?` · <b>${esc(c.omRef)}</b>`:' · <span style="color:var(--caution)">chybí odkaz na OM</span>'}</dd>
    <dt>Nástup do služby</dt><dd>na základně ${esc(c.reportMin)} min · mimo základnu ${esc(c.reportMinAway??c.reportMin)} min před 1. off-blockem</dd>
    <dt>Ukončení služby</dt><dd>${esc(c.postMin)} min po posledním on-blocku</dd>
    <dt>Split duty</dt><dd>${c.splitDuty?`povolena dle OM · povinnosti a přesun ${esc(c.splitPrePost??30)} min`:'nepoužívá se'}</dd>
    <dt>Číslování stránek</dt><dd>${esc(PAGE_FMT[c.pageFmt||'seq'])}</dd>
    <dt>Rychlé volby CRS</dt><dd>${(c.crsQuick||[]).length?(c.crsQuick||[]).map(esc).join(' · '):'žádné'}</dd></dl></section>`;
  const acPanel=`<section class="panel adm-sec" id="adm-ac">${head('adm-ac','Flotila','Letadla',`<button class="btn sm" data-act="ac-form">${ICON.plus}Přidat letadlo</button>`)}
    ${acs.length?`<div class="scroll-x"><table class="plain adm-t adm-cards"><thead><tr><th>Registrace</th><th>Typ</th><th>Výr. číslo</th><th>Stav</th><th class="r">TTAF</th><th class="r">Cykly</th><th>První str.</th><th></th></tr></thead><tbody>${acs.map(a=>`<tr class="${a.archived?'off':''}"><td class="mono nw"><b>${esc(a.reg)}</b><span class="s-only adm-sub">${a.archived?'<span class="ann mute">archiv</span>':!a.isLive?'<span class="ann caution">nastavuje se</span>':`<span class="ann ${a.status}">${STATUS_LABEL[a.status]||''}</span>`}<span class="muted">${esc(a.type||'–')} · TTAF ${hm(a.air)} · ${esc(a.cyc??'–')} cyklů</span></span></td><td class="nw">${esc(a.type||'–')}</td><td class="mono nw">${esc(a.msn||'–')}</td><td>${a.archived?'<span class="ann mute">archiv</span>':!a.isLive?'<span class="ann caution">nastavuje se</span>':`<span class="ann ${a.status}">${STATUS_LABEL[a.status]||''}</span>`}</td><td class="r mono nw">${hm(a.air)}</td><td class="r mono nw">${esc(a.cyc??'–')}</td><td class="mono nw">${esc(a.startPage||'–')}</td><td class="act"><button class="btn sm" data-act="ac-form" data-id="${esc(a.acId)}">Upravit</button></td></tr>`).join('')}</tbody></table></div>`:'<p class="muted">Zatím žádné letadlo.</p>'}</section>`;
  const usPanel=`<section class="panel adm-sec" id="adm-us">${head('adm-us','Lidé a oprávnění','Uživatelé',`<button class="btn sm" data-act="user-form">${ICON.plus}Přidat uživatele</button>`)}
    <div class="scroll-x"><table class="plain adm-t adm-users adm-cards"><thead><tr><th>Jméno</th><th>Role</th><th>Licence</th><th>Přihlášení na webu</th><th></th></tr></thead><tbody>${users.map(x=>`<tr class="${x.active===false?'off':''}"><td class="nw"><b>${esc(x.name)}</b>${x.active===false?' <span class="ann mute">neaktivní</span>':''}<span class="s-only adm-sub"><span class="roles">${x.roles.map(r=>`<span class="role">${esc(ROLE[r]||r)}</span>`).join('')}${x.crsAuth&&has(x,'mech')?'<span class="ann ok">CRS</span>':''}</span>${x.licence||x.email?`<span class="muted">${[x.licence?`<span class="mono">${esc(x.licence)}</span>`:'',x.email?'web: '+esc(x.email):''].filter(Boolean).join(' · ')}</span>`:''}</span></td><td><span class="roles">${x.roles.map(r=>`<span class="role">${esc(ROLE[r]||r)}</span>`).join('')}${x.crsAuth&&has(x,'mech')?'<span class="ann ok">CRS</span>':''}</span></td><td class="mono nw">${esc(x.licence||'–')}</td><td class="muted adm-mail">${x.email?esc(x.email):'–'}</td><td class="act"><button class="btn sm" data-act="user-form" data-id="${esc(x.userId)}">Upravit</button></td></tr>`).join('')}</tbody></table></div></section>`;
  const rulesPanel=`<section class="panel adm-sec" id="adm-ofp">${head('adm-ofp','OFP – předvyplnění a limity',`${rules.length} ${rules.length===1?'pravidlo':rules.length>1&&rules.length<5?'pravidla':'pravidel'}`,set?`<button class="btn sm" data-act="ofp-rules">Upravit</button>`:'')}
    ${rules.length?`<div class="scroll-x"><table class="plain adm-t"><thead><tr><th>Pole</th><th>Typ letadla</th><th>Předvyplnit</th><th class="r">Max</th></tr></thead><tbody>${rules.map(r=>`<tr><td>${esc(OFP_FL[r.k][1])}</td><td>${esc(r.type||'všechny')}</td><td class="mono">${esc(r.def||'–')}</td><td class="r mono">${r.max?fmtN(num(r.max)):'–'}</td></tr>`).join('')}</tbody></table></div>`:'<p class="muted">Žádná pravidla.</p>'}
    <p class="muted adm-note">Předvyplněné hodnoty se uloží do OFP při nahrání – pozdější změna nastavení už nahraná OFP nezmění. Max vzletová a přistávací hmotnost se navíc hlídá podle limitů v OFP.</p></section>`;
  const rtPanel=`<section class="panel adm-sec" id="adm-rt">${head('adm-rt','Klávesnice taxi – predikce','Taxi trasy')}${rtBox(u)}</section>`;
  const dataPanel=`<div class="two adm-sec" id="adm-data">
  <section class="panel">${head('','Data','Záloha a obnova')}
    <p class="muted">Data leží ve sdílené databázi a zároveň v každém zařízení, které deník otevřelo. Úplná záloha je celý log podpisů – z něj se dá cokoliv obnovit.</p>
    <div class="chips"><button class="btn" data-act="export-json">Stáhnout úplnou zálohu (JSON)</button><button class="btn" data-act="export-legs">Lety vybraného letadla (CSV)</button></div>
    <label class="fld"><span>Obnovit ze zálohy</span><input type="file" id="import-file" accept=".json,application/json"></label>
    <p class="muted adm-note">Obnova jen doplní záznamy, které chybí. Nic nepřepíše ani nesmaže.</p></section>
  <section class="panel">${head('','Toto zařízení','Synchronizace')}${syncDetails()}</section>
  </div>`;
  return `<nav class="adm-nav" aria-label="Části správy">${nav.map(([id,t,n])=>`<button type="button" class="chip" data-act="adm-go" data-id="${id}">${t}${n!=null?` <span class="muted">${n}</span>`:''}</button>`).join('')}</nav>
  <div class="adm">${opPanel}${acPanel}${usPanel}${rulesPanel}${rtPanel}${dataPanel}${paperPanel(u)}${testPanel(u)}</div>`;
}
function syncDetails(){
  const s=syncInfo();
  return `<dl class="kvgrid"><dt>Stav</dt><dd><span class="dot ${s.cls}" style="display:inline-block"></span> ${esc(s.t)}</dd>
    <dt>Spuštění bez signálu</dt><dd>${isIOS&&!standalone()?'<span style="color:var(--warn)">ne – otevřeno v Safari, použijte ikonu na ploše</span>':off.ready?'<span style="color:var(--ok)">připraveno</span> · verze '+esc(window.ETL_VERSION||''):off.ready===false?'<span style="color:var(--caution)">nepřipraveno</span> – '+esc(off.missing.join(', ')):'ověřuji…'}</dd>
    <dt>Účet zařízení</dt><dd>${esc(net.email||'–')}</dd>
    <dt>Zařízení</dt><dd class="mono">${esc(DEV)}</dd>
    <dt>Záznamů v zařízení</dt><dd class="mono">${Object.keys(EV).length}</dd>
    <dt>Čeká na odeslání</dt><dd class="mono">${OUT.length}</dd>
    ${(()=>{const ps=PH()&&PH().status();return ps&&(ps.pend||ps.err)?`<dt>Fotky k odeslání</dt><dd><span class="mono">${ps.pend}</span>${ps.err?` · <span style="color:var(--warn)">${esc(ps.err)}</span>`:''}</dd>`:''})()}
    <dt>Poslední spojení</dt><dd>${net.last?fmtClock(net.last):'–'}</dd>
    ${net.err?`<dt>Chyba</dt><dd style="color:var(--warn)">${esc(net.err)}</dd>`:''}</dl>
    <label class="check"><input type="checkbox" id="simoff" ${SIMOFF?'checked':''}> <span><b>Simulovat výpadek sítě</b><br><span class="muted">Zápisy zůstanou v zařízení a odešlou se po vypnutí simulace. Pro skutečný test stačí zapnout režim letadlo.</span></span></label>
    <div class="chips"><button class="btn sm" data-act="ho">⇄ Předat / převzít – druhý iPad</button><button class="btn sm" data-act="sync-now" ${(!db||SIMOFF)?'disabled':''}>Synchronizovat teď</button>${db&&net.email&&net.state!=='auth'?`<button class="btn sm" data-act="dev-logout">Odhlásit zařízení</button>`:''}${db&&net.state==='auth'?`<button class="btn sm primary" data-act="dev-login">Přihlásit zařízení</button>`:''}</div>
    <p class="mode-note">Verze aplikace ${esc(window.ETL_VERSION||'')}</p>
    ${BIND&&S.ac[BIND]?`<p class="mode-note">Na tomto zařízení je naposledy zvolené letadlo <b class="mono">${esc(S.ac[BIND].reg)}</b>.</p>`:''}`;
}

/* ---------- crew mode: iPad in the aircraft ---------- */
function curFrom(ac){return String(UI.draft.from||(ac.pendingSec&&ac.pendingSec.from)||(ac.lastLeg&&ac.lastLeg.to)||'').toUpperCase()}
function whoId(){return crewUser()}
function recentAirports(ac,from){const seen=[];for(const l of [...ac.legs].reverse()){if(l.void)continue;for(const a of [l.to,l.from]){if(a&&a!==from&&!seen.includes(a))seen.push(a)}if(seen.length>=5)break}return seen.slice(0,5)}
function online(){return !!db&&!SIMOFF&&navigator.onLine!==false}

function renderPicker(){
  const list=S.liveList;
  return `<div class="wrap"><div class="crew">
    <div><p class="label">${S.cfg.opName?esc(S.cfg.opName)+' · ':''}eTechLog</p><h1>Které letadlo?</h1></div>
    ${list.length?`<div class="fleet" style="padding:0">${list.map(a=>`<button class="ac-card" data-act="pick-crew-ac" data-id="${esc(a.acId)}">
      <div class="row"><span class="ac-reg">${esc(a.reg)}</span><span class="ann ${a.status}">${STATUS_LABEL[a.status]}</span></div>
      <div class="ac-meta"><span>${esc(a.type||'–')}</span>${a.lastLeg?`<span>Stojí v <b>${esc(a.lastLeg.to)}</b>${isBase(a.lastLeg.to)?' · základna':''}</span>`:''}</div>
      ${a.openLeg?`<div class="ac-meta"><span class="ann info">Let probíhá</span><span><b>${esc(a.openLeg.from)}→${esc(a.openLeg.to)}</b></span></div>`:''}
    </button>`).join('')}</div>`:`<div class="empty"><h2>Deník se teprve nastavuje</h2><p>${S.acList.length?'Správce ještě nepotvrdil počáteční stav letadel z papírového deníku.':'V deníku zatím není žádné letadlo.'} Úvodní nastavení dokončí správce nebo CAMO v Kanceláři.</p></div>`}
    <div class="links"><button class="linkbtn" data-act="office-on">Kancelář – CAMO, mechanik, správce</button>${langLink()}</div>
  </div></div>`;
}
function renderCrew(){
  const ac=S.ac[BIND];
  if(!ac||ac.archived||!ac.isLive)return renderPicker();
  UI.acId=BIND;
  if(!crewValid())return renderCrewStart(ac);
  if(UI.crewView!=='today'){
    const u=me();
    return `<div class="wrap view"><div class="chips"><button class="btn" data-act="crew-view" data-id="today">‹ Zpět na dnešek</button><button class="btn" data-act="ho">⇄ Druhý iPad</button></div>${UI.crewView==='log'?viewLog(ac,u):UI.crewView==='search'?viewSearch(ac):UI.crewView==='ftl'?viewFtlPerson(u.id,u):UI.crewView==='ofp'?((UI.ofpId&&ofpOf(UI.ofpId))?`<div class="chips"><button class="btn" data-act="ofp-back">‹ Seznam OFP</button></div>${viewOfp(ofpOf(UI.ofpId),u)}`:viewOfpList(ac)):viewDefects(ac,u)}</div>`;
  }
  return crewToday(ac);
}
function crewHead(ac){
  const lbl=ac.status==='ok'?'Provozuschopné':ac.status==='caution'?`Odklady MEL: ${ac.deferred.length}`:'Neprovozuschopné';
  return `<div class="crew-head"><div><span class="reg-big">${esc(ac.reg)}</span> <span class="muted">${esc(ac.type||'')}</span> <button type="button" class="linkbtn" data-act="change-ac" style="display:inline;min-height:0;padding:0 0 0 8px">změnit letadlo</button> <button type="button" class="linkbtn" data-act="ho" style="display:inline;min-height:0;padding:0 0 0 8px">⇄ druhý iPad</button></div><button class="ann lg ${ac.status}" data-act="crew-view" data-id="defects">${lbl} ›</button></div>${ac.status==='warn'?statusNote(ac):''}`;
}
function briefing(ac){
  const it=[];
  if(ac.grounded)it.push(`<li class="b-warn"><b>Uzemněno:</b> ${esc(ac.grounded.reason)}</li>`);
  (ac.openLegs||[]).forEach(l=>it.push(`<li class="b-caution"><b>Neukončený let:</b> <span class="mono">${esc(l.from)} → ${esc(l.to)}</span>, zahájen ${fmtDate(l.date)} ${hmOfIso(l.opened.at)}Z (${esc(l.opened.name)}) – po přihlášení ho uzavřete nebo zrušte</li>`));
  ac.open.forEach(d=>it.push(`<li class="b-warn"><b>Otevřená závada:</b> ${esc(d.text)}</li>`));
  ac.deferred.forEach(d=>{const left=daysBetween(todayISO(),d.deferral.due);it.push(`<li class="b-caution"><b>MEL ${esc(d.deferral.melItem)} kat. ${esc(d.deferral.cat)}:</b> ${esc(d.text)} – ${left<0?'odklad prošlý':'platí ještě '+left+' d'}${d.deferral.rem?' · '+esc(d.deferral.rem):''}</li>`)});
  {const pd=oilPending(ac.acId,null);if(pd)it.push(`<li><b>Doplněn olej před dalším letem:</b> L ${pd.l} l · P ${pd.r} l (${pd.who})</li>`)}
  {const sp=ac.lastLeg&&ac.lastLeg.split&&splitNote(ac);if(sp)it.push(`<li class="b-caution"><b>Split duty:</b> po posledním letu ${esc(ac.lastLeg.from)} → ${esc(ac.lastLeg.to)} běží přerušení služby – další let ho ukončí.</li>`)}
  sinceLastFlight(ac).forEach(x=>it.push(`<li class="b-ok"><b>Uvolněno do provozu od posledního letu:</b> ${esc(x.t)} – ${esc(x.name)}, ${fmtTs(x.at)}</li>`));
  return `<div class="panel"><p class="label">Stav letadla</p>${it.length?`<ul class="brief">${it.join('')}</ul>`:'<p>Bez otevřených závad a odkladů.</p>'}<p class="muted">${ac.lastLeg?`Stojí v <b class="mono">${esc(ac.lastLeg.to)}</b> ${isBase(ac.lastLeg.to)?'<span class="ann ok">základna</span>':'<span class="ann mute">mimo základnu</span>'}`:'Zatím bez letu'} · TTAF <span class="mono">${hm(ac.air)}</span> · ${ac.cyc} cyklů</p></div>`;
}
function renderCrewStart(ac){
  const crew=Object.values(S.users).filter(x=>x.active!==false&&x.pinHash&&has(x,'crew')).sort((a,b)=>a.name.localeCompare(b.name));
  const p=UI.startPic&&S.users[UI.startPic]?UI.startPic:null;
  const here=(S.logins[ac.acId+'|'+todayISO()]||[]).map(id=>S.users[id]).filter(Boolean);
  return `<div class="wrap"><div class="crew">
    ${crewHead(ac)}${briefing(ac)}
    <form class="step next" id="start-form" data-keep novalidate>
      <h2>Přihlášení uživatele</h2>
      ${here.length?`<p class="muted" style="margin:-4px 0 0">Dnes přihlášen: ${here.map(x=>esc(x.name)).join(', ')}</p>`:''}
      <div class="pick">${crew.map(x=>`<button type="button" class="user-btn ${p===x.userId?'sel':''}" data-act="start-pic" data-id="${esc(x.userId)}"><b>${esc(x.name)}</b></button>`).join('')}</div>
      ${p?`<label class="fld"><span>PIN – ${esc(S.users[p].name)}</span><input type="password" id="st-pin" class="big-in" inputmode="numeric" autocomplete="off"></label>
      <p class="form-err" id="st-err" hidden></p>
      <button type="submit" class="btn big primary">Přihlásit</button>`:''}
    </form>
    ${testPins()}
    <div class="links"><button class="linkbtn" data-act="oil-quick">Mechanik na bázi – prohlídka a olej</button><button class="linkbtn" data-act="office-on">Kancelář – CAMO, mechanik, správce</button>${langLink()}</div>
  </div></div>`;
}
function whoSeg(){return ''}
function crewToday(ac){
  const today=todayISO();const d=UI.draft;
  const items=[];
  const isoAt=(dt,hm,fb)=>parseHM(hm)!=null?dt+'T'+normHM(hm)+':00.000Z':fb;
  const withPre=new Set();
  (S.daily[ac.acId+'|'+today]||[]).forEach(x=>{const sl=preSecLeg(ac,x);if(sl)withPre.add(sl.legId);items.push({t:isoAt(x.date,sl?sl.sec.time:x.time,x.at),k:'daily',x,sl})});
  ac.legs.filter(l=>l.date===today&&l.sec&&!withPre.has(l.legId)&&!l.void).forEach(l=>items.push({t:isoAt(l.date,l.sec.time,legDepIso(l)),k:'lsec',x:l}));
  ac.secs.filter(x=>x.at.slice(0,10)===today).forEach(x=>items.push({t:x.at,k:'sec',x}));
  ac.legs.filter(l=>l.date===today&&l.state!=='open').forEach(l=>items.push({t:legDepIso(l),k:'leg',x:l}));
  items.sort((a,b)=>a.t<b.t?-1:1);
  const sent=(ev,okTxt)=>S.out.has(ev)?'<span class="sync-s wait">čeká na signál</span>':`<span class="sync-s ok">${okTxt||'odesláno'}</span>`;
  const row=it=>{
    const x=it.x;
    if(it.k==='daily'){const sl=it.sl,f=sl&&sl.sec.result==='FOUND';return `<div class="tl-row"><span class="tl-time">${esc(dailyHM(ac,x))}Z</span><span class="tl-ico ${f?'warn':''}">${f?ICON.alert:ICON.check}</span><div class="tl-main"><b>${esc(DLAB(x.kind))}${sl?` + security search <span class="mono">${esc(sl.from)}</span>`:''}</b><span class="tl-sub">${sl?secResTxt(sl.sec)+' · ':''}${esc(x.name)}</span></div><div class="tl-end">${sent(x.ev)}</div></div>`}
    if(it.k==='lsec'){const f=x.sec.result==='FOUND';return `<div class="tl-row"><span class="tl-time">${esc(x.sec.time)}Z</span><span class="tl-ico ${f?'warn':''}">${f?ICON.alert:ICON.check}</span><div class="tl-main"><b>Security search <span class="mono">${esc(x.from)}</span></b><span class="tl-sub">${secResTxt(x.sec)} · ${esc(x.sec.byName||(x.opened&&x.opened.name)||'')}</span></div><div class="tl-end">${sent(x.openEv)}</div></div>`}
    if(it.k==='sec'){const f=x.result==='FOUND';return `<div class="tl-row"><span class="tl-time">${esc(x.time)}Z</span><span class="tl-ico ${f?'warn':''}">${f?ICON.alert:ICON.check}</span><div class="tl-main"><b>Security <span class="mono">${esc(x.from)}</span></b><span class="tl-sub">${f?'Nález: '+esc(x.notes):x.result==='NA'?'Nebylo nutné – letadlo pod dohledem':'Bez nálezu'} · ${esc(x.name)}</span></div><div class="tl-end">${sent(x.ev,'firma vidí')}</div></div>`}
    const defs=ac.defects.filter(df=>df.legId===x.legId);
    return `<div class="tl-row"><span class="tl-time">${esc(x.out)}Z</span><span class="tl-ico ${defs.some(df=>df.status==='open')?'warn':''}">${ICON.check}</span><div class="tl-main" style="${x.void?'text-decoration:line-through;color:var(--muted)':''}"><span class="route">${esc(x.from)} → ${esc(x.to)}</span><span class="tl-sub">Off ${esc(x.out)} · T/O ${esc(x.off)} · LDG ${esc(x.on)} · On ${esc(x.in)}</span><span class="tl-sub">Let ${hm(x.air)} · blok ${hm(x.block)} · ${esc(x.ldg)} přist.${x.app?' '+esc(x.app):''} · palivo ${fuelTxt(x)} · str. ${x.page}${defs.length?' · závady: '+defs.map(df=>esc(df.text)).join(', '):''}</span></div><div class="tl-end">${sent(x.ev)}<button type="button" class="btn sm" data-act="leg-detail" data-id="${esc(x.legId)}">Detail</button></div></div>`;
  };
  const from=curFrom(ac);
  const tgt=targetOpen(ac);
  const pl=tgt?[]:plannedOfps(ac);
  const plannedHtml=tgt?'':`<div class="panel"><div class="panel-head"><p class="label">Lety podle OFP</p><button class="btn ${pl.length?'sm':'primary'}" data-act="ofp-pick">${ICON.plus}Nahrát OFP (PDF)</button></div><input type="file" id="ofp-file" accept="application/pdf,.pdf" hidden>
    ${pl.length?`<div class="sres">${pl.map(o=>`<div class="planned"><div><b class="mono">${esc(o.flt)} · ${esc(o.dep)} → ${esc(o.des)}</b><div class="muted" style="font-size:.88rem">${fmtDate(o.date)} · STD ${esc(o.std)}Z · MREQ ${fmtN(o.fuel.rampMreq)} lbs · plán ${fmtN(o.fuel.rampEst)} lbs</div></div><div class="chips"><button class="btn primary" data-act="ofp-open" data-id="${esc(o.ofpId)}">Otevřít OFP ›</button></div></div>`).join('')}</div>`:'<p class="muted">Nahrajte OFP z NAVsystemu (PDF). Celý let se pak vyplňuje v OFP.</p>'}</div>`;
  const tOfp=tgt&&tgt.ofpId&&ofpOf(tgt.ofpId);
  const cards=tgt?(tOfp&&!UI.closeNoOfp?[()=>`<div class="panel"><p class="label">Probíhá let</p><h2 class="mono" style="margin:2px 0 8px">${esc(tOfp.flt)} · ${esc(tgt.from)} → ${esc(tgt.to)}</h2><div class="chips"><button class="btn big primary" data-act="ofp-open" data-id="${esc(tOfp.ofpId)}">Pokračovat v OFP ›</button></div><div class="links"><button type="button" class="linkbtn" data-act="close-no-ofp">Uzavřít let bez OFP</button></div></div>`]:[n=>cardClose(ac,n)])
    :(UI.noOfp?[n=>`<div class="links"><button type="button" class="linkbtn" data-act="no-ofp-off">‹ Zpět – let podle OFP</button></div>`+cardStart(ac,from,n)]:[()=>`<div class="links"><button type="button" class="linkbtn" data-act="no-ofp">Let bez OFP (přelet, OFP nejde nahrát) ›</button></div>`]);
  const dn=new Date();
  return `<div class="wrap"><div class="crew">
    ${crewHead(ac)}
    <div class="daybar"><span>${DAYS[dn.getUTCDay()]} ${fmtDate(today)} · časy UTC</span><span class="chips"><button class="btn sm" data-act="crew-view" data-id="log">Stránka deníku</button><button class="btn sm" data-act="crew-view" data-id="defects">Závady</button><button class="btn sm" data-act="crew-view" data-id="ofp">OFP</button><button class="btn sm" data-act="crew-view" data-id="search">Hledat</button>${S.cfg.ftlBy!=='none'?'<button class="btn sm" data-act="crew-view" data-id="ftl">Moje služba</button>':''}</span></div>
    ${(ac.openLegs||[]).length>1?unfinishedBlock(ac,false):''}
    ${items.length?`<div class="tl">${items.map(row).join('')}</div>`:''}
    ${plannedHtml}
    ${cards.map((c,i)=>c(i===0)).join('')}
  </div></div>`;
}
function hmOfIso(iso){const t=new Date(iso);return pad(t.getUTCHours())+':'+pad(t.getUTCMinutes())}
function num(x){const t=String(x==null?'':x).replace(/[\s\u00a0\u2009]/g,'');return /^\d+$/.test(t)?parseInt(t,10):null}
function fmtN(n){return n==null||n===''||isNaN(Number(n))?'–':Number(n).toLocaleString('cs-CZ')}
function readFuel(get){
  const up=num(get('fuelUp')),dep=num(get('fuelBlk')),min=num(get('fuelMin'));
  if(up==null)fail('Doplňte, kolik paliva bylo natankováno, v litrech (0, pokud se netankovalo).');
  if(dep==null||dep<=0)fail('Doplňte palivo na odlet v lbs.');
  if(min==null||min<=0)fail('Doplňte minimum required fuel v lbs.');
  if(up>20000)fail('Natankované množství je moc vysoké – zadává se v litrech.');
  if(dep<min)fail(`Palivo na odlet (${fmtN(dep)} lbs) je nižší než minimum required (${fmtN(min)} lbs).`);
  return {fuelUp:up,fuelBlk:dep,fuelMin:min};
}
function fuelTxt(l){if(l.fuelBlk==null&&(l.fuelUp==null||l.fuelUp===''))return '–';return `+${fmtN(l.fuelUp)} L · odlet ${fmtN(l.fuelBlk)} lbs${l.fuelMin?' · min '+fmtN(l.fuelMin)+' lbs':''}${l.fuelRem!=null&&l.fuelRem!==''?' · přist. '+fmtN(l.fuelRem)+' lbs':''}${l.fuelBurn!=null?' · spáleno '+fmtN(l.fuelBurn)+' lbs':''}${parseOil(l.oil)?' · olej '+esc(l.oil)+' l':''}`}
// landing fuel and burn: typing one fills the other from fuel on departure
function landFuelFields(l,pre,get,draft){
  const dep=num(l.fuelBlk);const a=(k,id,pair,label)=>`<label class="fld"><span>${label}</span><input type="text" class="big-in" id="${pre}${id}" ${draft?`data-k="${k}"`:''} data-pair="${pre}${pair}" data-dep="${dep==null?'':dep}" value="${esc(get(k)==null?'':get(k))}" inputmode="numeric"></label>`;
  return `<div><p class="label">Palivo${dep!=null?` – na odlet ${fmtN(dep)} lbs`:''}</p><div class="fgrid">${a('fuelRem','frem','fburn','Po přistání (lbs)')}${a('fuelBurn','fburn','frem','Spáleno (lbs)')}</div></div>`;
}
function readLandFuel(get,l){
  const dep=num(l.fuelBlk);let rem=num(get('fuelRem')),burn=num(get('fuelBurn'));
  if(rem==null&&burn==null)fail('Doplňte palivo po přistání nebo spálené palivo (lbs).');
  if(dep!=null){if(rem==null)rem=dep-burn;if(burn==null)burn=dep-rem}
  else if(rem==null||burn==null)fail('Doplňte palivo po přistání i spálené palivo (lbs).');
  if(rem<0)fail('Palivo po přistání nemůže být záporné – zkontrolujte spálené palivo.');
  if(dep!=null&&rem>dep)fail(`Palivo po přistání (${fmtN(rem)} lbs) je vyšší než palivo na odlet (${fmtN(dep)} lbs).`);
  if(burn<=0)fail('Spálené palivo musí být větší než 0 – zkontrolujte palivo po přistání.');
  return {fuelRem:rem,fuelBurn:burn};
}
function fuelFields(get,draft){
  const f=(k,id,label,ph)=>`<label class="fld"><span>${label}</span><input type="text" ${draft?`class="big-in" data-k="${k}"`:`id="${id}"`} value="${esc(get(k)==null?'':get(k))}" inputmode="numeric" placeholder="${ph}"></label>`;
  return `<div><p class="label">Palivo</p><div class="fgrid">${f('fuelUp','f-fuelup','Natankováno (L)','0')}${f('fuelBlk','f-fuelblk','Na odlet (lbs)','')}${f('fuelMin','f-fuelmin','Min. required (lbs)','')}</div></div>`;
}
const APPS=['VIS','ILS','VOR','CAT II','RNP'];
function readApp(get){const a=get('app');if(!a)fail('Vyberte typ přiblížení.');if(a==='OTHER'){const o=String(get('appOther')||'').trim().toUpperCase();if(o.length<2)fail('Napište typ přiblížení (např. LOC, NDB, RNP AR).');return o}return a}
function appField(cur,other,draft){
  const isOther=cur==='OTHER'||(cur&&!APPS.includes(cur));
  const name=draft?'c-app':'s-app';
  return `<div><p class="label">Typ přiblížení</p><div class="tiles app-tiles">${APPS.concat(['OTHER']).map(a=>`<label class="tile"><input type="radio" name="${name}" value="${a}" ${(a==='OTHER'?isOther:cur===a)?'checked':''} ${draft?'data-k="app"':''}>${a==='OTHER'?'Jiné':a}</label>`).join('')}</div>
    <label class="fld" ${isOther?'':'hidden'} id="${name}-other"><span>Jaké přiblížení</span><input type="text" ${draft?'data-k="appOther"':'id="f-appother"'} value="${esc(isOther&&cur!=='OTHER'?cur:(other||''))}" autocapitalize="characters" placeholder="např. LOC, NDB, RNP AR"></label></div>`;
}
// a leg may not overlap another flown leg of the same aircraft; a newly closed leg may not depart before the last on-block
// one person cannot be on two flights at once (another aircraft): open flight, or overlapping times
function crewBusy(acId,ids,legId){ids=(ids||[]).filter(Boolean);if(!ids.length)return null;
  for(const x of Object.values(S.legs)){if(x.void||x.state!=='open'||x.acId===acId||x.legId===legId)continue;const id=ids.find(i=>i===x.pic||i===x.sic||i===x.ca);
    if(id)return {u:S.users[id],l:x}}return null}
function crewBusyFail(acId,ids,legId){const b=crewBusy(acId,ids,legId);if(b)fail(`${b.u?b.u.name:'Člen posádky'} má otevřený let na ${(S.ac[b.l.acId]||{}).reg||''} ${b.l.from} → ${b.l.to} (zahájen ${fmtDate(b.l.date)}). Nejdřív ho uzavřete nebo zrušte, nebo zkontrolujte posádku.`)}
function checkTimes(acId,legId,c,afterLast){
  const ac=S.ac[acId];if(!ac)return;
  const dep=legDepIso(c),arr=legArrIso(c);
  const others=ac.legs.filter(x=>x.legId!==legId&&!x.void&&x.state!=='open');
  for(const x of others){if(dep<legArrIso(x)&&legDepIso(x)<arr)fail(`Časy se překrývají s letem ${x.from} → ${x.to} (${fmtDate(x.date)}, off-block ${x.out} – on-block ${x.in}). Zkontrolujte časy nebo datum.`)}
  const crew=(c.crew||[]).filter(Boolean);
  if(crew.length)for(const x of Object.values(S.legs)){if(x.acId===acId||x.legId===legId||x.void||x.state==='open')continue;const id=crew.find(i=>i===x.pic||i===x.sic||i===x.ca);
    if(id&&dep<legArrIso(x)&&legDepIso(x)<arr)fail(`${(S.users[id]||{}).name||'Člen posádky'} má v tu dobu let na ${(S.ac[x.acId]||{}).reg||''} ${x.from} → ${x.to} (${fmtDate(x.date)}, ${x.out}–${x.in}Z). Zkontrolujte posádku nebo časy.`)}
  if(arr>new Date(Date.now()+10*60e3).toISOString())fail(`On-block ${c.in}Z je v budoucnosti – zkontrolujte čas nebo datum letu.`);
  // a flight that lies wholly before the latest logged flight is allowed (late entry) – only flagged so a wrong date is noticed
  const warns=[];
  if(afterLast){let lx=null;for(const x of others){if(!lx||legArrIso(x)>legArrIso(lx))lx=x}
    if(lx&&dep<legArrIso(lx))warns.push(`Let je časově před posledním zapsaným letem ${lx.from} → ${lx.to} (${fmtDate(lx.date)} ${lx.in}Z) a zařadí se do deníku před něj. Pokud to nesedí, zkontrolujte datum.`)}
  return warns;
}
function pfSeg(l,cur,draft){
  const p=S.users[l.pic],sc=(l.sic&&S.users[l.sic])||(l.sicTxt?{name:l.sicTxt}:null);if(!sc)return '';
  if(draft)return `<div class="who-row"><span class="label">Pilot Flying</span><div class="seg"><button type="button" class="${cur==='pic'?'on':''}" data-act="pf" data-id="pic">${esc(p?p.name:'PIC')}</button><button type="button" class="${cur==='sic'?'on':''}" data-act="pf" data-id="sic">${esc(sc.name)}</button></div><span class="muted" style="font-size:.85rem">druhý je PM</span></div>`;
  return `<div><p class="label">Pilot Flying (druhý je PM)</p><div class="tiles"><label class="tile"><input type="radio" name="s-pf" value="pic">${esc(p?p.name:'PIC')}</label><label class="tile"><input type="radio" name="s-pf" value="sic">${esc(sc.name)}</label></div></div>`;
}
function targetOpen(ac){const sel=UI.closeLeg&&S.legs[UI.closeLeg];if(sel&&sel.acId===ac.acId&&sel.state==='open'&&!sel.void)return sel;return ac.openLeg}
function ageH(l){return (Date.now()-new Date(l.opened?l.opened.at:legAt(l)).getTime())/36e5}
function unfinishedBlock(ac,withBtn){
  const ol=ac.openLegs||[];if(!ol.length)return '';
  // the flight's OFP one tap away (a flight started without OFP says so)
  return `<div class="unfinished"><b>${ol.length===1?'Neukončený let':'Neukončené lety ('+ol.length+')'}</b>${ol.map(l=>{const h=ageH(l);const o=l.ofpId&&ofpOf(l.ofpId);
    return `<div class="item"><span>${l.fno?`<b class="mono">${esc(l.fno)}</b> · `:''}<span class="mono"><b>${esc(l.from)} → ${esc(l.to)}</b></span> · zahájen ${fmtDate(l.date)} ${hmOfIso(l.opened.at)}Z · ${esc(l.opened.name)}${h>12?` · <b style="color:var(--warn)">otevřený ${Math.floor(h)} h</b>`:''}</span><span class="uf-btns">${o?`<button type="button" class="btn sm" data-act="ofp-open" data-id="${esc(o.ofpId)}">${ICON.page}OFP ${esc(o.flt||'')} ›</button>`:'<span class="muted uf-nofp">bez OFP</span>'}${withBtn||ol.length>1?`<button type="button" class="btn sm primary" data-act="complete-leg" data-id="${esc(l.legId)}">Uzavřít let</button>`:''}</span></div>`}).join('')}</div>`;
}
// time of the security search: empty = the moment of signing (a flight written afterwards gets its real time)
function secTimeIn(d,o){
  // an OFP whose departure is long past (flight written afterwards): ask for the real time
  let hint='';if(o&&!d.secTime&&parseHM(o.std)!=null){const now=new Date();const nowM=now.getUTCHours()*60+now.getUTCMinutes();
    if(o.date<todayISO()||(o.date===todayISO()&&nowM-parseHM(o.std)>60))hint=`<div class="warnline caution" style="margin:0">Plánovaný odlet byl ${o.date!==todayISO()?fmtDate(o.date)+' ':''}v <b class="mono">${esc(o.std)}Z</b>. Zapisujete-li let dodatečně, zadejte skutečný čas security search.</div>`}
  return hint+`<label class="fld sec-time"><span>Čas security search (UTC)</span><input type="text" class="t4${NPI()}" data-k="secTime" data-now="1" value="${esc(d.secTime||'')}" inputmode="${NPM()}" maxlength="5" placeholder="––:––"><small class="muted">Nevyplněno = čas podpisu</small></label>`}
function secTimeOf(d){const t=String(d.secTime||'').trim();if(!t)return nowHM();if(parseHM(t)==null)fail('Čas security search zadejte jako HH:MM UTC (nebo nechte prázdné = teď).');return normHM(t)}
// the pre-flight inspection signed together with a security search (new entries carry legId, older ones are matched by the signing moment)
function preSecLeg(ac,d){
  if(!d||d.kind!=='PRE')return null;
  if(d.legId)return ac.legs.find(l=>l.legId===d.legId&&l.sec)||null;
  const t=Date.parse(d.at);return ac.legs.find(l=>l.sec&&l.opened&&l.date===d.date&&Math.abs(Date.parse(l.opened.at)-t)<5000)||null}
function dailyHM(ac,d){const l=preSecLeg(ac,d);return l?l.sec.time:d.time||hmOfIso(d.at)}
function secResTxt(x){return x.result==='FOUND'?'Nález: '+esc(x.notes):x.result==='NA'?'Nebylo nutné – letadlo pod dohledem':'Bez nálezu'}
function secTiles(name,cur,draft){const dk=draft?' data-k="secRes"':'';return `<div class="tiles">
  <label class="tile"><input type="radio" name="${name}" value="NIL" ${cur==='NIL'?'checked':''}${dk}><span>Provedena, bez nálezu<small class="tile-sub">Exterior / Baggage / Cabin</small></span></label>
  ${cur==='NA'?`<label class="tile"><input type="radio" name="${name}" value="NA" checked${dk}>Nebylo nutné – letadlo pod dohledem</label>`:''}
  <label class="tile found"><input type="radio" name="${name}" value="FOUND" ${cur==='FOUND'?'checked':''}${dk}>Nález – nahlášeno</label></div>`}
const TIMES=[['out','Off-block'],['off','Vzlet'],['on','Přistání'],['in','On-block']];
function hasPreToday(ac){return (S.daily[ac.acId+'|'+todayISO()]||[]).some(x=>x.kind==='PRE'||x.kind==='DAILY')}
function cardStart(ac,from,next){
  const d=UI.draft;const rec=recentAirports(ac,from);const pre=hasPreToday(ac);
  return `<section class="step ${next?'next':'dim'}" data-keep>
    ${d.ofpId&&ofpOf(d.ofpId)&&UI.crewView!=='ofp'?(()=>{const o=ofpOf(d.ofpId);return `<div class="warnline info">Podle OFP <b class="mono">${esc(o.flt)}</b> ${esc(o.dep)} → ${esc(o.des)} · MREQ ${fmtN(o.fuel.rampMreq)} lbs · plán na odlet ${fmtN(o.fuel.rampEst)} lbs · <button type="button" class="linkbtn" style="display:inline;min-height:0;padding:0" data-act="ofp-unlink">odpojit OFP</button></div>`})():''}
    <div class="step-h"><h2>${UI.crewView==='ofp'&&d.ofpId?'':'Začít let'}</h2><span class="muted">${esc(d.date||fmtDate(todayISO()))}${d.dateEdit?'':' · <button type="button" class="linkbtn" style="display:inline;min-height:0;padding:0" data-act="date-edit">jiný den?</button>'}</span></div>
    ${d.dateEdit?`<label class="fld"><span>Datum letu (dd/mm/rrrr)</span><input type="text" class="t-date" data-k="date" value="${esc(d.date||fmtDate(todayISO()))}" inputmode="numeric"></label>`:''}
    <div class="fgrid">
      ${(!from||d.fromEdit)?`<label class="fld"><span>Odkud</span><input type="text" class="icao big-in" data-k="from" value="${esc(d.from||from)}" maxlength="4" autocapitalize="characters" placeholder="LKPR"></label>`:`<div class="fld"><span>Odkud</span><div class="big-static mono">${esc(from)} <button type="button" class="linkbtn" data-act="from-edit">změnit</button></div></div>`}
      <label class="fld"><span>Kam</span><input type="text" class="icao big-in" id="c-to" data-k="to" value="${esc(d.to||'')}" maxlength="4" autocapitalize="characters" placeholder="____"></label>
      <label class="fld"><span>Číslo letu</span><input type="text" class="big-in" data-k="fno" data-caps="1" value="${esc(d.fno||'')}" autocapitalize="characters" placeholder="${fnoPh(true)}"></label>
    </div>
    ${rec.length?`<div class="airchips">${rec.map(a=>`<button type="button" class="chip" data-act="pick-to" data-id="${esc(a)}">${esc(a)}</button>`).join('')}</div>`:''}
    ${d.ofpId&&ofpOf(d.ofpId)?(()=>{const c=ofpCrew(ofpOf(d.ofpId));return `<p class="muted" style="margin:0">Posádka z OFP: <b>PIC ${esc(c.picN||'– nevybrán')}</b> · SIC ${esc(c.sicN||'–')}${c.caN?' · CA '+esc(c.caN):''}</p>`})():(()=>{const g=crewGuess(ac);const pc=d.pic||g.pic,sc=d.sic||g.sic||'-';return `<div class="fgrid">
      <label class="fld"><span>Kapitán (PIC)</span><select class="big-in" data-k="pic" data-prev="${esc(pc||'')}"><option value="">–</option>${crewOpts(false).map(([v2,t])=>`<option value="${esc(v2)}" ${pc===v2?'selected':''}>${esc(t)}</option>`).join('')}</select></label>
      <label class="fld"><span>Druhý pilot (SIC)</span><select class="big-in" data-k="sic">${crewOpts(false).filter(x=>x[0]!==pc).map(([v2,t])=>`<option value="${esc(v2)}" ${sc===v2?'selected':''}>${esc(t)}</option>`).join('')}<option value="-" ${sc==='-'?'selected':''}>bez druhého pilota</option></select></label>
    </div>`})()}
    ${fuelFields(k=>d[k],true)}
    ${oilPendingNote(ac.acId)}${splitNote(ac)}
    <div style="display:grid;gap:10px"><div class="who-row"><span class="label">Security search – provádí ${esc((me()||{}).name||'')}</span>${whoSeg().replace('<span class="label">Provedl</span>','')}</div>
      ${secTiles('c-secres',d.secRes,true)}
      ${d.secRes==='FOUND'?`<label class="fld"><span>Co a kde jste našli, komu nahlášeno</span><textarea data-k="secNote">${esc(d.secNote||'')}</textarea></label>`:''}
      ${secTimeIn(d,d.ofpId&&ofpOf(d.ofpId))}</div>
    ${pre?'':`<label class="check"><input type="checkbox" data-k="pre" ${d.pre!==false?'checked':''}><span>Předletová prohlídka provedena – podepíše se zároveň</span></label>`}
    <div class="warns" id="c-warn"></div><p class="form-err" id="c-err" hidden></p>
    <button type="button" class="btn big primary" data-act="crew-start">${ICON.check}${UI.crewView==='ofp'&&d.ofpId?'Potvrdit palivo a security – zahájit let':'Začít let – podepsat'}</button>
    
  </section>`;
}
function cardClose(ac,next){
  const d=UI.draft;const l=targetOpen(ac);const s=l.sec;const age=ageH(l);
  return `<section class="step ${next?'next':'dim'}" data-keep>
    ${l.ofpId&&ofpOf(l.ofpId)?`<div class="warnline info">Let má OFP ${esc(ofpOf(l.ofpId).flt)}. Uzavřít ho můžete tady, nebo v OFP ve Shrnutí letu tlačítkem „Potvrdit a zapsat do ATL“ – údaje se zapíšou jednou. <button type="button" class="btn sm" data-act="ofp-open" data-id="${esc(l.ofpId)}">Otevřít OFP</button></div>`:''}
    <div class="step-h"><h2>Uzavřít let</h2><span class="muted">${S.out.has(l.ev)?'<span class="sync-s wait">začátek letu čeká na signál</span>':'<span class="sync-s ok">začátek letu odeslán</span>'}</span></div>
    ${age>12?`<div class="warnline warn">Tento let je otevřený už ${Math.floor(age)} h (zahájen ${fmtDate(l.date)}). Pokud proběhl, doplňte ho; pokud ne, zrušte ho.</div>`:''}
    <div class="warnline info"><b class="mono">${esc(l.from)} → ${esc(d.cto||l.to)}</b>${l.fno?' · '+esc(l.fno):''} · zahájeno ${hmOfIso(l.opened.at)}Z · security ${s?esc(s.time)+'Z '+(s.result==='FOUND'?'NÁLEZ':s.result==='NA'?'nebyla nutná':'✓'):'–'} · palivo ${fuelTxt(l)}</div>
    ${pfSeg(l,d.pf,true)}
    ${d.cdateEdit?`<label class="fld"><span>Datum letu (dd/mm/rrrr) – změní se i datum security</span><input type="text" class="t-date" data-k="cdate" value="${esc(d.cdate||fmtDate(l.date))}" inputmode="numeric"></label>`:`<p class="muted" style="font-size:.9rem">Datum letu <b class="mono">${esc(d.cdate||fmtDate(l.date))}</b> · <button type="button" class="linkbtn" style="display:inline;min-height:0;padding:0" data-act="cdate-edit">opravit datum</button></p>`}
    ${d.divert?`<label class="fld"><span>Kde jste přistáli (ICAO)</span><input type="text" class="icao big-in" data-k="cto" value="${esc(d.cto||l.to)}" maxlength="4" autocapitalize="characters"></label>`:`<div class="links"><button type="button" class="linkbtn" data-act="divert">Přistáli jste jinde než v ${esc(l.to)}?</button></div>`}
    <div><p class="label">Časy UTC – stačí napsat 4 číslice, kurzor skočí sám</p><div class="t4grid">${TIMES.map(([k,lb])=>`<label class="fld"><span>${lb}</span><input type="text" class="t4${NPI()}" id="c-${k}" data-k="${k}" data-now="1" value="${esc(d[k]||'')}" inputmode="${NPM()}" maxlength="5" placeholder="––:––"></label>`).join('')}</div></div>
    <div class="row2"><div><p class="label">Přistání</p><div class="stepper"><button type="button" data-act="ldg" data-id="-1" aria-label="Méně přistání">−</button><input type="text" id="c-ldg" data-k="ldg" value="${esc(d.ldg||'1')}" inputmode="numeric" aria-label="Počet přistání"><button type="button" data-act="ldg" data-id="1" aria-label="Více přistání">+</button></div></div><div class="crew-calc" id="c-calc"></div></div>
    ${appField(d.app,d.appOther,true)}
    ${landFuelFields(l,'c-',k=>d[k],true)}
    <div><p class="label">Závady</p><div class="toggle2"><button type="button" class="${!d.defOn?'on':''}" data-act="def-on" data-id="0">Žádné (NIL)</button><button type="button" class="${d.defOn?'on':''}" data-act="def-on" data-id="1">Zapsat závadu</button></div></div>
    ${d.defOn?`<label class="fld"><span>Popis závady</span><textarea data-k="defText" placeholder="Co se stalo, kdy, jaká indikace">${esc(d.defText||'')}</textarea></label>
      <label class="check"><input type="checkbox" data-k="defMel" ${d.defMel?'checked':''}><span>Odloženo podle MEL – štítek INOP umístěn</span></label>
      ${d.defMel?`<div class="fgrid"><label class="fld"><span>Položka MEL</span><input type="text" data-k="defItem" value="${esc(d.defItem||'')}" placeholder="např. 33-40-01"></label><label class="fld"><span>Kategorie</span><select data-k="defCat">${['C','B','D'].map(c=>`<option ${d.defCat===c?'selected':''}>${c}</option>`).join('')}</select></label></div>`:''}`:''}
    <div class="links"><button type="button" class="linkbtn" data-act="fuel-open">${d.fuelOpen?'Skrýt olej':'+ Olej doplněn (nepovinné)'}</button></div>
    ${splitBox('k',!!d.split,d.splitAcc,false)}
    ${(()=>{const pd=oilPending(l.acId,l.opened&&l.opened.at);const val=(k,x)=>d[k]!=null&&d[k]!==''?d[k]:(pd?String(x):'');return d.fuelOpen||pd?`<div class="fgrid"><label class="fld"><span>Olej doplněn – motor L (litry)</span><input type="text" data-k="oilL" inputmode="decimal" value="${esc(val('oilL',pd&&pd.l))}" placeholder="0"></label><label class="fld"><span>Olej doplněn – motor P (litry)</span><input type="text" data-k="oilR" inputmode="decimal" value="${esc(val('oilR',pd&&pd.r))}" placeholder="0"></label></div>${pd&&d.oilL==null&&d.oilR==null?`<p class="muted" style="font-size:.86rem;margin:0">Předvyplněno – doplnil(a) ${pd.who}.</p>`:''}`:''})()}
    <div class="warns" id="c-warn"></div><p class="form-err" id="c-err" hidden></p>
    ${picPinField(l.pic,'c-picpin',true)}
    <button type="button" class="btn big primary" data-act="crew-close">${ICON.check}Uzavřít a podepsat let${l.pic&&l.pic!==crewUser()&&S.users[l.pic]?' – PIC '+esc(S.users[l.pic].name):''}</button>
    <div class="links"><button type="button" class="linkbtn" data-act="void-form" data-id="${esc(l.legId)}">Let se neuskutečnil – zrušit</button></div>
  </section>`;
}
function crewLive(){
  const ac=S.ac[BIND];if(!ac||!crewValid())return;const d=UI.draft;
  const el=document.getElementById('c-calc');
  if(el){const air=dur(d.off,d.on),blk=dur(d.out,d.in);el.innerHTML=`<div><span class="label">Let</span><b>${hm(air)}</b></div><div><span class="label">Blok</span><b>${hm(blk)}</b></div>`}
  const w=document.getElementById('c-warn');if(!w)return;const o=[];
  if(!ac.openLeg){
    const from=curFrom(ac);
    if(ac.status==='warn')o.push(`<div class="warnline warn"><b>${esc(ac.reg)} není uvolněné do provozu.</b> Bez CRS letadlo nesmí odletět – kontaktujte techniku.</div>`);
    if(ac.lastLeg&&from.length===4&&from!==ac.lastLeg.to)o.push(`<div class="warnline caution">Minulé přistání bylo v <b class="mono">${esc(ac.lastLeg.to)}</b>. Pokud mezitím proběhl let, který tu chybí, doplňte ho.</div>`);
    const dep=num(d.fuelBlk),mn=num(d.fuelMin);if(dep!=null&&mn!=null&&dep<mn)o.push(`<div class="warnline warn">Palivo na odlet (${fmtN(dep)} lbs) je pod minimem required (${fmtN(mn)} lbs).</div>`);
    if(!online())o.push(`<div class="warnline caution">iPad teď není na síti. Začátek letu se uloží a odešle, jakmile bude signál.</div>`);
  }else{
    const l=targetOpen(ac);const out=parseHM(d.out)!=null?normHM(d.out):null;const inn=parseHM(d.in)!=null?normHM(d.in):null;
    if(out&&ac.legs.some(x=>x!==l&&!x.void&&x.date===l.date&&x.from===l.from&&x.out===out))o.push(`<div class="warnline warn">Let se stejným off-blockem už je zapsaný. Nezapisuje ho právě druhý pilot?</div>`);
    else if(out&&inn){try{(checkTimes(l.acId,l.legId,{date:parseDate(d.cdate||'')||l.date,out,in:inn},true)||[]).forEach(m=>o.push(`<div class="warnline caution">${esc(m)}</div>`))}catch(x){o.push(`<div class="warnline warn">${esc(x.message)}</div>`)}}
  }
  w.innerHTML=o.join('');
}
function crewErr(x){const err=document.getElementById('c-err');if(err){err.textContent=x.message;err.hidden=false;err.scrollIntoView({block:'center',behavior:'smooth'})}}
function crewStart(){
  const ac=S.ac[BIND];const d=UI.draft;
  try{
    if(ac.openLeg)fail('Let už je zahájený – nejdřív ho uzavřete.');
    const from=curFrom(ac),to=String(d.to||'').toUpperCase();
    if(!/^[A-Z]{4}$/.test(from))fail('Doplňte letiště odletu (4 písmena ICAO).');
    if(!/^[A-Z]{4}$/.test(to))fail('Doplňte, kam letíte (4 písmena ICAO).');
    if(!d.secRes)fail('Potvrďte security search – vyberte jednu z možností.');
    if(d.secRes==='FOUND'&&String(d.secNote||'').trim().length<3)fail('Popište, co jste našli a komu jste to nahlásili.');
    const date=parseDate(d.date||fmtDate(todayISO()));if(!date)fail('Datum ve tvaru dd/mm/rrrr.');
    const fuel=readFuel(k=>d[k]);
    if(d.ofpId){const o=ofpOf(d.ofpId);if(o&&o.leg)fail('Podle tohoto OFP už let proběhl – vyberte jiný nebo OFP odpojte.')}
    const who=whoId();const legId=rid('leg');
    let cp,cs,cst='';if(d.ofpId&&ofpOf(d.ofpId)){const c=ofpCrew(ofpOf(d.ofpId));cp=c.pic;cs=c.sic;cst=c.sicTxt;if(!cp)fail('V OFP v bloku Posádka vyberte kapitána (PIC).')}
    else{const g=crewGuess(ac);cp=d.pic||g.pic;cs=(d.sic||g.sic||'-')==='-'?'':(d.sic||g.sic);if(!cp)fail('Vyberte kapitána (PIC).')}
    if(cs&&cs===cp)fail('PIC a SIC musí být různí.');crewBusyFail(ac.acId,[cp,cs]);
    const fromOfp=d.ofpId&&UI.crewView==='ofp'?d.ofpId:null;const secT=secTimeOf(d);
    emit([['leg.open',{legId,acId:ac.acId,date,kind:'CAT',fno:fnoNorm(d.fno),from,to,std:'',pic:cp,sic:cs||'',sicTxt:cst,ofpId:d.ofpId||null,fuelUp:fuel.fuelUp,fuelBlk:fuel.fuelBlk,fuelMin:fuel.fuelMin,sec:{time:secT,place:from,result:d.secRes,notes:d.secRes==='FOUND'?String(d.secNote).trim():d.secRes==='NA'?'Letadlo pod dohledem posádky':'',byName:S.users[who].name}}]]);
    if(!hasPreToday(ac)&&d.pre!==false)emit([['daily.sign',{acId:ac.acId,date,kind:'PRE',time:secT,legId,tyres:'',oil:'',brakes:false,notes:''}]],who);
    UI.draft={who:d.who};UI.noOfp=false;if(fromOfp){UI.ofpId=fromOfp}saveDraft();render();if(fromOfp){setTimeout(()=>{const t=document.getElementById('ofps-perf');if(t)t.scrollIntoView({block:'start',behavior:'smooth'})},40)}else window.scrollTo({top:0,behavior:'smooth'});
    toast(online()?`Let ${from} → ${to} zahájen – firma vidí security`:`Let ${from} → ${to} zahájen – odešle se, až bude signál`);
  }catch(x){crewErr(x)}
}
// The flight is signed by its PIC. If someone else holds the device, the PIC types their PIN here.
async function picSign(picId,pinEl){
  const u=me();const pic=S.users[picId];if(!pic)fail('Vyberte kapitána (PIC).');
  if(u&&u.id===picId&&(document.getElementById('f-pin')||(mode()==='crew'&&crewValid()))){await checkPin();return picId}
  const el=document.getElementById(pinEl);const pin=el?el.value:'';
  if(!pin)fail(`Let podepisuje kapitán – ${pic.name} zadá svůj PIN.`);
  if(await sha(picId+':'+pin)!==pic.pinHash){if(el){el.value='';el.classList.add('bad')}fail('Nesprávný PIN kapitána.')}
  return picId;
}
function picPinField(picId,id,big){const u=me();const pic=S.users[picId];if(!pic||(u&&u.id===picId))return '';
  return `<label class="fld"><span>PIN kapitána – ${esc(pic.name)} (let podepisuje PIC)</span><input type="password" id="${id}" ${big?'class="big-in"':''} inputmode="numeric" autocomplete="off"></label>`}
// cut-off for ground oil records: when the flight was opened (security search), else its off-block time
// oil is always entered per engine (litres) and stored as "L / P"
function oilFields(pfx,L,R){return `<div class="fgrid">${F.text(pfx+'l','Olej doplněn – motor L (litry)',L==null?'':String(L),{attrs:'inputmode="decimal" placeholder="0"'})}${F.text(pfx+'r','Olej doplněn – motor P (litry)',R==null?'':String(R),{attrs:'inputmode="decimal" placeholder="0"'})}</div>`}
function oilJoin(L,R){const q=x=>{const t=String(x==null?'':x).replace(',','.').trim();if(t==='')return 0;if(!/^\d+(\.\d+)?$/.test(t))fail('Olej zadejte v litrech, např. 0,5.');return +t};
  const a=q(L),b=q(R);if(a>10||b>10)fail('Tolik oleje se nedoplňuje – zkontrolujte hodnotu (zadává se v litrech).');return a||b?`${a} / ${b}`:''}
// split duty is declared on the flight after which the break starts; it ends with the next flight of that crew
function splitOf(get){if(!S.cfg.splitDuty)return null;const sp=get('split');return sp===true||sp==='1'||sp==='on'?{acc:get('splitAcc')==='basic'?'basic':'suitable'}:null}
const SPLIT_ACC={suitable:'',basic:'jiné ubytování'};
function splitBox(kind,on,acc,LK,force){if(!S.cfg.splitDuty&&!on&&!force)return '';
  const a=kind==='of'?(k=>`data-of="x_${k}"`):kind==='k'?(k=>`data-k="${k}"`):(k=>`id="f-${k.toLowerCase()}"`);
  return `<div class="split-box"><label class="check"><input type="checkbox" ${a('split')} ${on?'checked':''} ${LK?'disabled':''}><span><b>Po tomto letu následuje přerušení služby (split duty)</b></span></label>
    <p class="muted" style="font-size:.84rem;margin:0">Přerušení začne on-blockem tohoto letu a skončí nástupem na další let posádky. Aby se FDP prodloužila, musí trvat aspoň 3 h po odečtení ${esc(S.cfg.splitPrePost??30)} min na povinnosti (CS FTL.1.220).</p></div>`}
// the aircraft's last flight opened a split duty that the next flight closes
function splitNote(ac){const l=ac&&ac.lastLeg;if(!l||!l.split)return '';const t=ETL_FTL.legTimes(l);if(!t||Date.now()-t.inMs>18*3600e3)return '';
  return `<div class="warnline info" style="margin:0"><b>Pokračuje služba po přerušení (split duty)</b> – přerušení od on-block ${esc(l.in)}Z${SPLIT_ACC[l.split.acc]?' ('+SPLIT_ACC[l.split.acc]+')':''}. Skončí nástupem na tento let.</div>`}
function openSplitForm(legId){const l=S.legs[legId];const u=me();if(!l||!can.splitEdit(u,l))return;
  openSheet('Split duty – '+l.from+' → '+l.to+' · '+fmtDate(l.date),`${S.cfg.splitDuty?'':'<div class="warnline caution">Provozní příručka split duty nepovoluje (Nastavení) – ve výpočtu se nepoužije.</div>'}${splitBox('id',!!l.split,l.split&&l.split.acc,false)}${F.text('f-reason','Důvod změny (nepovinné)','')}`,{submit:'Uložit',sign:true,
    live:()=>{const c=document.getElementById('f-split');const a=document.querySelector('#sheet .split-acc');if(c&&a)a.hidden=!c.checked},
    onSubmit:async()=>{await checkPin();const on=chk('f-split');emit([['leg.split',{legId,acId:l.acId,split:on?{acc:v('f-splitacc')==='basic'?'basic':'suitable'}:null,reason:v('f-reason')}]]);closeSheet();toast(on?'Split duty označena':'Split duty zrušena')}})}
function oilCut(l){return l.opened&&l.opened.at?l.opened.at:(l.date&&parseHM(l.out)!=null?l.date+'T'+normHM(l.out):null)}
function oilOf(get,l){const pd=oilPending(l.acId,oilCut(l));let oil=String(get('oil')==null?'':get('oil')).trim();
  const gl=get('oilL'),gr=get('oilR');if(!oil&&(gl!=null||gr!=null))oil=oilJoin(gl!=null&&gl!==''?gl:(pd?pd.l:''),gr!=null&&gr!==''?gr:(pd?pd.r:''));
  if(!oil&&pd)oil=pd.txt;
  if(oil){if(!/^\d+(?:[.,]\d+)?\s*\/\s*\d+(?:[.,]\d+)?$/.test(oil))fail('Olej zadejte v litrech pro motor L a P, např. 0,5 / 0.');oil=oil.replace(/,/g,'.').replace(/\s*\/\s*/,' / ');if(!parseOil(oil))oil=''}
  const svc=get('oilSvc');const ids=Array.isArray(svc)&&svc.length?svc:(pd?pd.ids:[]);
  const po=parseOil(oil)||{l:0,r:0};const warn=pd&&(po.l<pd.l||po.r<pd.r)?`Olej: zapsáno méně, než doplnil mechanik (L ${pd.l} / P ${pd.r} l). Zkontrolujte.`:'';
  return {oil,oilSvc:ids,warn}}
function readClose(get,l){
  const date=get('cdate')?parseDate(get('cdate')):l.date;if(!date)fail('Datum letu zadejte ve tvaru dd/mm/rrrr.');
  if(date>addDays(todayISO(),1))fail('Datum letu je v budoucnosti.');
  const cPic=get('pic')||l.pic;const cSic=get('sic')==='-'?'':(get('sic')||l.sic||'');if(!cPic)fail('Vyberte kapitána (PIC).');if(cSic&&cSic===cPic)fail('PIC a SIC musí být různí.');
  const st=get('sicTxt');const cSicTxt=cSic?'':String((st!=null&&st!==''?st:(get('sic')==='-'?'':l.sicTxt))||'').trim();
  let pf=cPic;if(cSic||cSicTxt){const w=get('pf');if(w!=='pic'&&w!=='sic')fail('Vyberte, kdo byl Pilot Flying (PF).');pf=w==='sic'?(cSic||'ext'):cPic}
  const to=String(get('cto')||l.to).toUpperCase();if(!/^[A-Z]{4}$/.test(to))fail('Letiště přistání musí mít 4 písmena ICAO.');const plannedTo=to!==l.to?l.to:'';
  const L={out:'off-block',off:'vzlet',on:'přistání',in:'on-block'};const t={};
  for(const k in L){if(parseHM(get(k))==null)fail(`Doplňte čas ${L[k]} – 4 číslice, např. 0722.`);t[k]=normHM(get(k))}
  const a=dur(t.out,t.off),b=dur(t.off,t.on),c=dur(t.on,t.in);
  if(a+b+c!==dur(t.out,t.in)||b<=0)fail('Časy nejdou po sobě: off-block → vzlet → přistání → on-block.');
  const twarn=checkTimes(l.acId,l.legId,{date,out:t.out,in:t.in,crew:[cPic,cSic,get('ca')]},true);
  const ldg=parseInt(get('ldg')||'1',10);if(!(ldg>=1&&ldg<=50))fail('Počet přistání musí být alespoň 1.');
  const app=readApp(get);
  const gU=get('fuelUp'),gB=get('fuelBlk');let fuel=null;
  if((gU!=null&&gU!=='')||(gB!=null&&gB!==''))fuel=readFuel(get);else if(l.fuelBlk==null)fail('Doplňte palivo před odletem – natankováno (L), na odlet a minimum (lbs).');
  const lf=readLandFuel(get,fuel?Object.assign({},l,fuel):l);
  const oo=oilOf(get,l);if(oo.warn)twarn.push(oo.warn);
  const defOn=!!get('defOn'),defText=String(get('defText')||'').trim(),defMel=!!get('defMel'),defItem=String(get('defItem')||'').trim(),defCat=get('defCat')||'C';
  if(defOn&&defText.length<3)fail('Popište závadu, nebo zvolte „Žádné“.');
  if(defOn&&defMel&&!defItem)fail('U odkladu dle MEL doplňte položku MEL.');
  const items=[['leg.sign',{legId:l.legId,acId:l.acId,date,pf,plannedTo,kind:l.kind||'CAT',fno:l.fno||'',from:l.from,to,out:t.out,off:t.off,on:t.on,in:t.in,ldg,app,pic:cPic,sic:cSic,sicTxt:cSicTxt,ca:get('ca')||'',caTxt:get('caTxt')||'',split:splitOf(get),...(fuel||{}),oil:oo.oil,oilSvc:oo.oilSvc,fuelRem:lf.fuelRem,fuelBurn:lf.fuelBurn,rem:'',nil:!defOn,paper:null}]];
  if(defOn){const defId=rid('def');items.push(['defect.report',{defId,acId:l.acId,legId:l.legId,date,text:defText,src:'crew'}]);
    if(defMel)items.push(['defect.defer',{defId,melItem:defItem,cat:defCat,due:addDays(date,MELDAYS[defCat]),procO:true,procM:false,placard:true,rem:''}])}
  return {items,to,warn:twarn};
}
async function crewClose(){
  const ac=S.ac[BIND];const l=targetOpen(ac);if(!l)return;
  try{const r=readClose(k=>UI.draft[k],l);const signer=await picSign(r.items[0][1].pic,'c-picpin');UI.draft={who:UI.draft.who};UI.closeLeg=null;UI.closeNoOfp=false;saveDraft();emit(r.items,signer);window.scrollTo({top:0,behavior:'smooth'});
    toast(`Let ${l.from} → ${r.to} uzavřen a podepsán${online()?'':' · odešle se, až bude signál'}`)}
  catch(x){crewErr(x)}
}

/* --- start / close flight from the office view (same events, in a sheet) --- */
function openStartChoice(){
  const ac=S.ac[UI.acId];if(!ac)return;if(ac.openLeg){if(mode()==='crew'){UI.crewView='today';render();window.scrollTo(0,0)}else openCloseFlight();return}
  const pl=plannedOfps(ac).sort((a,b)=>(a.date+a.std)<(b.date+b.std)?-1:1);
  openSheet('Přidat let – '+ac.reg,`<div class="start-choice">
    <p class="muted">Let s OFP, nebo bez OFP?</p>
    ${pl.length?`<div><p class="label">Nahraná OFP – zatím nezahájená</p><div class="sres">${pl.map(o=>`<button type="button" data-act="ofp-open" data-id="${esc(o.ofpId)}"><span class="k">${esc(o.flt)}</span><span>${esc(o.dep)} → ${esc(o.des)} · ${fmtDate(o.date)} · STD ${esc(o.std)}Z</span></button>`).join('')}</div></div>`:''}
    <label class="btn big primary choice"><span class="ch-ic">${ICON.doc}</span><span class="ch-tx">Let s OFP – nahrát PDF<small>Celý let se pak vyplňuje v OFP</small></span><span class="ch-go" aria-hidden="true">›</span><input type="file" id="ofp-file-s" accept="application/pdf,.pdf" hidden></label>
    <button type="button" class="btn big choice" data-act="start-noofp"><span class="ch-ic">${ICON.plane}</span><span class="ch-tx">Let bez OFP<small>Přelet, nebo OFP nejde nahrát</small></span><span class="ch-go" aria-hidden="true">›</span></button></div>`,{focus:false});
}
function openStartFlight(ofpId){
  const O=ofpId?ofpOf(ofpId):null;
  const u=me();const ac=S.ac[UI.acId];if(ac.openLeg){openCloseFlight();return}
  const from=O?O.dep:(ac.lastLeg?ac.lastLeg.to:'');const rec=recentAirports(ac,from);
  const html=`<div class="warns" id="sfwarn"></div>
    <div class="fgrid">${O?`<input type="hidden" id="f-ofpid" value="${esc(O.ofpId)}"><div class="warnline info full" style="grid-column:1/-1">Podle OFP <b class="mono">${esc(O.flt)}</b> · MREQ ${fmtN(O.fuel.rampMreq)} lbs · plán na odlet ${fmtN(O.fuel.rampEst)} lbs</div>`:''}${F.date('f-date','Datum (UTC)',O?O.date:todayISO())}${F.text('f-fno','Číslo letu',O?O.flt:'',{attrs:`autocapitalize="characters" placeholder="${fnoPh(true)}"`})}${F.icao('f-from','Odkud',from)}${F.icao('f-to','Kam',O?O.des:'')}</div>
    ${rec.length?`<div class="airchips">${rec.map(a=>`<button type="button" class="chip" data-act="sheet-to" data-id="${esc(a)}">${esc(a)}</button>`).join('')}</div>`:''}
    <div class="fgrid">${F.sel('f-pic','PIC',crewOpts(false),has(u,'crew')?u.id:'')}${F.sel('f-sic','SIC',crewOpts(true),'')}</div>
    ${fuelFields(k=>k==='fuelMin'&&O?O.fuel.rampMreq:'',false)}
    <fieldset><legend class="label">Security search</legend>${secTiles('s-secres','',false)}
      <div class="fgrid">${F.time('f-sectime','Čas security (UTC)',nowHM())}</div>
      <label class="fld" id="s-secnote" hidden><span>Co a kde jste našli, komu nahlášeno</span><textarea id="f-secnotes"></textarea></label></fieldset>
    ${hasPreToday(ac)?'':F.check('f-pre','Předletová prohlídka provedena – podepíše se zároveň',true)}`;
  openSheet('Začít let – '+ac.reg,html,{sub:'Po podpisu firma hned vidí, že let začal a security je hotová.',submit:'Začít let',sign:true,live:()=>{
    const r=document.querySelector('input[name="s-secres"]:checked');const n=document.getElementById('s-secnote');if(n)n.hidden=!(r&&r.value==='FOUND');
    const w=document.getElementById('sfwarn');if(!w)return;const o=[];const f=v('f-from').toUpperCase();
    if(ac.status==='warn')o.push(`<div class="warnline warn"><b>${esc(ac.reg)} není uvolněné do provozu.</b> Bez CRS letadlo nesmí odletět.</div>`);
    if(ac.deferred.length)o.push(`<div class="warnline caution">Odklady: ${ac.deferred.map(x=>`MEL ${esc(x.deferral.melItem)} do ${fmtDate(x.deferral.due)} – ${esc(x.text)}`).join('; ')}</div>`);
    if(ac.lastLeg&&f.length===4&&f!==ac.lastLeg.to)o.push(`<div class="warnline caution">Minulé přistání bylo v <b class="mono">${esc(ac.lastLeg.to)}</b>.</div>`);
    const dep=num(v('f-fuelblk')),mn=num(v('f-fuelmin'));if(dep!=null&&mn!=null&&dep<mn)o.push(`<div class="warnline warn">Palivo na odlet je pod minimem required.</div>`);
    w.innerHTML=o.join('');
  },onSubmit:async()=>{
    if(S.ac[ac.acId].openLeg)fail('Let už je zahájený – nejdřív ho uzavřete.');
    const date=parseDate(v('f-date'));if(!date)fail('Datum ve tvaru dd/mm/rrrr.');
    const f=v('f-from').toUpperCase(),t=v('f-to').toUpperCase();if(!/^[A-Z]{4}$/.test(f)||!/^[A-Z]{4}$/.test(t))fail('Odkud a kam zadejte jako 4písmenný ICAO kód.');
    if(!v('f-pic'))fail('Vyberte PIC.');if(v('f-sic')&&v('f-sic')===v('f-pic'))fail('PIC a SIC musí být různí.');crewBusyFail(ac.acId,[v('f-pic'),v('f-sic')]);
    const r=document.querySelector('input[name="s-secres"]:checked');if(!r)fail('Potvrďte security search – vyberte jednu z možností.');
    const st=v('f-sectime');if(parseHM(st)==null)fail('Čas security zadejte jako HH:MM UTC.');
    if(r.value==='FOUND'&&v('f-secnotes').length<3)fail('Popište, co jste našli a komu jste to nahlásili.');
    const fuel=readFuel(k=>({fuelUp:v('f-fuelup'),fuelBlk:v('f-fuelblk'),fuelMin:v('f-fuelmin')})[k]);
    await checkPin();
    const items=[['leg.open',{legId:rid('leg'),acId:ac.acId,ofpId:v('f-ofpid')||null,date,kind:'CAT',fno:fnoNorm(v('f-fno')),from:f,to:t,std:'',pic:v('f-pic'),sic:v('f-sic'),fuelUp:fuel.fuelUp,fuelBlk:fuel.fuelBlk,fuelMin:fuel.fuelMin,sec:{time:normHM(st),place:f,result:r.value,notes:r.value==='FOUND'?v('f-secnotes'):r.value==='NA'?'Letadlo pod dohledem posádky':'',byName:me().name}}]];
    if(chk('f-pre'))items.push(['daily.sign',{acId:ac.acId,date,kind:'PRE',time:normHM(st),legId:items[0][1].legId,tyres:'',oil:'',brakes:false,notes:''}]);
    UI.page=null;UI.tab='log';emit(items);closeSheet();toast(online()?`Let ${f} → ${t} zahájen – firma vidí security`:'Uloženo – odešle se, až bude signál');
  }});
}
function openCloseFlight(legId){
  const ac=S.ac[UI.acId];const l=(legId&&S.legs[legId]&&S.legs[legId].state==='open'&&!S.legs[legId].void)?S.legs[legId]:ac.openLeg;if(!l){openStartFlight();return}
  const html=`<div class="warnline info"><b class="mono">${esc(l.from)} → ${esc(l.to)}</b>${l.fno?' · '+esc(l.fno):''} · zahájeno ${fmtTs(l.opened.at)} · security ${l.sec?esc(l.sec.time)+'Z':'–'} · palivo ${fuelTxt(l)}</div>
    ${pfSeg(l,'',false)}
    <div class="fgrid">${F.date('f-cdate','Datum letu (UTC)',l.date)}${F.icao('f-to','Kam (přepište při odklonu)',l.to)}</div>
    <p class="muted" style="font-size:.88rem">Oprava data se promítne i do záznamu security search tohoto letu.</p>
    <div><p class="label">Časy UTC – stačí napsat 4 číslice, kurzor skočí sám</p><div class="t4grid">${TIMES.map(([k,lb])=>`<label class="fld"><span>${lb}</span><input type="text" class="t4${NPI()}" id="s-${k}" data-now="1" inputmode="${NPM()}" maxlength="5" placeholder="––:––"></label>`).join('')}</div></div>
    <div class="row2"><div><p class="label">Přistání</p><div class="stepper"><button type="button" data-act="sldg" data-id="-1" aria-label="Méně přistání">−</button><input type="text" id="s-ldg" value="1" inputmode="numeric" aria-label="Počet přistání"><button type="button" data-act="sldg" data-id="1" aria-label="Více přistání">+</button></div></div><div class="crew-calc" id="s-calc"></div></div>
    ${appField('','',false)}
    ${landFuelFields(l,'s-',()=>'',false)}
    <fieldset><legend class="label">Závady</legend><div class="tiles"><label class="tile"><input type="radio" name="s-def" value="0" checked>Žádné (NIL)</label><label class="tile found"><input type="radio" name="s-def" value="1">Zapsat závadu</label></div>
      <div id="s-defbox" style="display:grid;gap:10px" hidden><label class="fld"><span>Popis závady</span><textarea id="f-deftext"></textarea></label>${F.check('f-defmel','Odloženo podle MEL – štítek INOP umístěn',false)}
      <div class="fgrid">${F.text('f-defitem','Položka MEL','')}${F.sel('f-defcat','Kategorie',[['C','C'],['B','B'],['D','D']],'C')}</div></div></fieldset>
    ${(()=>{const pd=oilPending(l.acId,oilCut(l));return `<details ${pd?'open':''}><summary class="linkbtn">+ Olej doplněn (nepovinné)</summary>${oilFields('f-oil',pd?pd.l:'',pd?pd.r:'')}${pd?`<p class="muted" style="font-size:.86rem;margin:4px 0 0">Předvyplněno – doplnil(a) ${pd.who}. Pokud jste doplnili i vy, přičtěte.</p>`:''}</details>`})()}
    ${splitBox('id',false,'',false)}
    <div class="links"><button type="button" class="linkbtn" data-act="void-form" data-id="${esc(l.legId)}">Let se neuskutečnil – zrušit</button></div>`;
  const ipic=l.pic;const pinF=picPinField(ipic,'f-picpin');
  openSheet('Uzavřít let – '+ac.reg,html+pinF,{submit:'Uzavřít a podepsat let',sign:!pinF,live:()=>{
    const c=document.getElementById('s-calc');if(c){const air=dur(v('s-off'),v('s-on')),blk=dur(v('s-out'),v('s-in'));c.innerHTML=`<div><span class="label">Let</span><b>${hm(air)}</b></div><div><span class="label">Blok</span><b>${hm(blk)}</b></div>`}
    const r=document.querySelector('input[name="s-def"]:checked');const b=document.getElementById('s-defbox');if(b)b.hidden=!(r&&r.value==='1');
    const ra=document.querySelector('input[name="s-app"]:checked');const oa=document.getElementById('s-app-other');if(oa)oa.hidden=!(ra&&ra.value==='OTHER');
    {const c=document.getElementById('f-split');const a=document.querySelector('#sheet .split-acc');if(c&&a)a.hidden=!c.checked}
  },onSubmit:async()=>{
    const r=document.querySelector('input[name="s-def"]:checked');
    const ra=document.querySelector('input[name="s-app"]:checked');const rp=document.querySelector('input[name="s-pf"]:checked');const map={cdate:v('f-cdate'),pf:rp?rp.value:'',app:ra?ra.value:'',appOther:v('f-appother'),cto:v('f-to'),out:v('s-out'),off:v('s-off'),on:v('s-on'),in:v('s-in'),ldg:v('s-ldg'),defOn:r&&r.value==='1',defText:v('f-deftext'),defMel:chk('f-defmel'),defItem:v('f-defitem'),defCat:v('f-defcat'),fuelRem:v('s-frem'),fuelBurn:v('s-fburn'),oilL:v('f-oill'),oilR:v('f-oilr'),split:chk('f-split'),splitAcc:v('f-splitacc')};
    const res=readClose(k=>map[k],l);const signer=await picSign(res.items[0][1].pic,'f-picpin');emit(res.items,signer);closeSheet();toast(`Let ${l.from} → ${res.to} uzavřen a podepsán`);
  }});
}
/* --- logout with open-flight check --- */
function openFlightsOf(ids){return Object.values(S.legs).filter(l=>l.state==='open'&&!l.void&&(ids.includes(l.pic)||ids.includes(l.sic)))}
function openFlightsBlock(open){
  if(!open.length)return '<div class="warnline info">Všechny vaše lety jsou uzavřené.</div>';
  return `<div class="warnline warn"><b>${open.length===1?'Jeden let není uzavřený':'Neuzavřené lety: '+open.length}</b><br>${open.map(l=>`<span class="mono">${esc((S.ac[l.acId]||{}).reg||'')} · ${esc(l.from)} → ${esc(l.to)}</span> · zahájen ${hmOfIso(l.opened.at)}Z`).join('<br>')}<br>Pokud je neuzavřete, zůstanou otevřené a další posádka je uvidí jako probíhající.</div>
  <div class="chips">${open.map(l=>`<button type="button" class="btn primary" data-act="goto-close" data-id="${esc(l.legId)}">Uzavřít ${esc((S.ac[l.acId]||{}).reg||'')} ${esc(l.from)} → ${esc(l.to)}</button>`).join('')}</div>`;
}
function pendingBlock(){return OUT.length?`<div class="warnline caution">${OUT.length} ${OUT.length===1?'záznam ještě čeká':'záznamů ještě čeká'} na odeslání. Nechte iPad zapnutý – odešle je sám, až bude signál.</div>`:''}
function openLogout(kind){
  const ids=kind==='crew'?[crewUser()].filter(Boolean):[SESSION&&SESSION.userId].filter(Boolean);
  const open=openFlightsOf(ids);
  if(kind==='office'&&!open.length&&!OUT.length){doLogout('office');return}
  openSheet(open.length?'Lety nejsou uzavřené':'Odhlásit?',`${openFlightsBlock(open)}${pendingBlock()}
    <div class="chips"><button type="button" class="btn" data-act="close-sheet">Zpět</button><button type="button" class="btn ${open.length?'danger':'primary'}" data-act="logout-confirm" data-id="${kind}">${open.length?'Odhlásit i tak':'Odhlásit'}</button></div>`,{focus:false});
}
function doLogout(kind){
  if(kind==='crew'){CREW=null;store.set('etl.crew',null);UI.draft={};saveDraft();UI.crewView='today';UI.startPic=null;UI.startSic=null}
  else{SESSION=null;store.set('etl.session',null);UI.loginUser=null}
  closeSheet();render();window.scrollTo(0,0);toast('Odhlášeno');
}
function openCrewEnd(){
  const ac=S.ac[BIND];const today=todayISO();
  const legs=ac.legs.filter(l=>l.date===today&&l.state!=='open'&&!l.void);
  const air=legs.reduce((s,l)=>s+l.air,0),blk=legs.reduce((s,l)=>s+l.block,0),ldg=legs.reduce((s,l)=>s+(+l.ldg||0),0);
  const pages=[...new Set(legs.map(l=>l.page))];
  openSheet('Konec dne – '+ac.reg,`<dl class="kvgrid"><dt>Lety dnes</dt><dd>${legs.length}</dd><dt>Let / blok</dt><dd class="mono">${hm(air)} / ${hm(blk)}</dd><dt>Přistání</dt><dd>${ldg}</dd><dt>Stránka deníku</dt><dd class="mono">${pages.join(', ')||'–'}</dd><dt>TTAF letadla</dt><dd class="mono">${hm(ac.air)} · ${ac.cyc} cyklů</dd></dl>
    ${openFlightsOf([crewUser()].filter(Boolean)).length?openFlightsBlock(openFlightsOf([crewUser()].filter(Boolean))):''}
    ${OUT.length?`<div class="warnline caution">${OUT.length} ${OUT.length===1?'záznam ještě čeká':'záznamů ještě čeká'} na odeslání. Nechte iPad zapnutý – odešle je sám, až bude signál.</div>`:'<div class="warnline info">Všechno je odeslané.</div>'}
    <div class="chips"><button type="button" class="btn" data-act="close-sheet">Zpět</button><button type="button" class="btn primary" data-act="crew-end-confirm">Ukončit den a odhlásit</button></div>`,{focus:false});
}

/* ---------- sheet ---------- */
function openSheet(title,html,opt){
  opt=opt||{};const u=me();
  const foot=opt.submit?`<footer class="sheet-foot">${opt.sign&&mode()==='crew'?`<span class="pin"><span class="label">Podepisuje</span><b>${esc(u?u.name:'')}</b></span>`:opt.sign?`<label class="pin"><span class="label">Podpis – PIN ${esc(u?u.name:'')}</span><input type="password" id="f-pin" inputmode="numeric" autocomplete="off"></label>`:'<span style="margin-right:auto"></span>'}<button type="button" class="btn" data-act="close-sheet">Zrušit</button><button type="submit" class="btn primary">${esc(opt.submit)}</button></footer>`:'';
  const el=$('#sheet');
  el.innerHTML=`<div class="sheet-back" data-act="close-sheet"></div><div class="sheet-panel" role="dialog" aria-modal="true" aria-label="${esc(title)}"><form id="sf" novalidate autocomplete="off"><header class="sheet-head"><div><h2>${esc(title)}</h2>${opt.sub?`<p>${opt.sub}</p>`:''}</div><button type="button" class="btn ghost sm" data-act="close-sheet">Zavřít</button></header><div class="sheet-body">${html}<p class="form-err" id="ferr" hidden></p></div>${foot}</form></div>`;
  el.hidden=false;document.body.classList.add('noscroll');
  sheetSubmit=opt.onSubmit||null;sheetLive=opt.live||null;
  if(sheetLive)sheetLive();
  const first=el.querySelector('.sheet-body input:not([type=hidden]):not([readonly]),.sheet-body textarea,.sheet-body select');
  if(first&&opt.focus!==false&&matchMedia('(pointer:fine)').matches)first.focus();
}
function closeSheet(){hoStop();const el=$('#sheet');el.hidden=true;el.innerHTML='';if(UI.phNew&&UI.phNew.length)phAbandon();if(self.ETL_ATIS&&ETL_ATIS.closeNum)ETL_ATIS.closeNum();document.body.classList.remove('noscroll');sheetSubmit=null;sheetLive=null;if(UI.noteEd){UI.noteEd=null;render()}}
function fail(msg){throw new Error(msg)}
async function checkPin(){if(mode()==='crew'&&crewValid())return;const pin=v('f-pin');const u=me();if(!pin)fail('Pro podpis zadejte svůj PIN.');const h=await sha(u.id+':'+pin);if(h!==u.pinHash){const el=document.getElementById('f-pin');if(el){el.value='';el.classList.add('bad')}fail('Nesprávný PIN.')}}
function toast(t){const el=$('#toast');el.textContent=t;el.hidden=false;clearTimeout(toast.t);toast.t=setTimeout(()=>{el.hidden=true},3200)}

const F={
  text:(id,label,val,extra)=>`<label class="fld ${extra&&extra.full?'full':''}"><span>${label}</span><input type="text" id="${id}" value="${esc(val==null?'':val)}" ${extra&&extra.attrs||''}></label>`,
  time:(id,label,val)=>`<label class="fld"><span>${label}</span><input type="text" class="t-hm t4${NPI()}" id="${id}" data-now="1" value="${esc(val||'')}" inputmode="${NPM()}" maxlength="5" placeholder="HH:MM"></label>`,
  icao:(id,label,val)=>`<label class="fld"><span>${label}</span><input type="text" class="icao" id="${id}" value="${esc(val||'')}" maxlength="4" autocapitalize="characters" placeholder="LKPR"></label>`,
  date:(id,label,val)=>`<label class="fld"><span>${label}</span><span class="inline"><input type="text" class="t-date" id="${id}" value="${esc(val?fmtDate(val):'')}" inputmode="numeric" placeholder="dd/mm/rrrr"><button type="button" class="btn sm" data-act="today" data-id="${id}">Dnes</button></span></label>`,
  sel:(id,label,opts,val)=>`<label class="fld"><span>${label}</span><select id="${id}">${opts.map(o=>`<option value="${esc(o[0])}" ${String(o[0])===String(val)?'selected':''}>${esc(o[1])}</option>`).join('')}</select></label>`,
  area:(id,label,val,ph)=>`<label class="fld full"><span>${label}</span><textarea id="${id}" placeholder="${esc(ph||'')}">${esc(val||'')}</textarea></label>`,
  check:(id,label,on)=>`<label class="check"><input type="checkbox" id="${id}" ${on?'checked':''}><span>${label}</span></label>`
};
const CRS_TEXT='Osvědčuje se, že uvedená práce byla provedena v souladu s Part-145 a letadlo je z hlediska této práce způsobilé k uvolnění do provozu.';

/* --- leg form --- */
// PIC chosen: the SIC list follows at once (it used to wait for the next redraw, so the former PIC was missing for a while).
// The one holding the iPad was preset as PIC and hands PIC to someone else → they are the SIC.
function sicSync(ofpC,t,form){
  const s2=form?form.querySelector('select[data-k="sic"]'):ofpC.querySelector('select[data-of="c_sic"]');if(!s2)return;
  const np=t.value,old=t.dataset.prev||'',u=me(),was=s2.value;let cur=was;
  if(np&&u&&old===u.id&&np!==u.id&&(!cur||cur===np||(form&&cur==="-")))cur=u.id;
  if(cur===np)cur='';
  const keep=[...s2.options].filter(x=>x.value==='-'||x.value==='?').map(x=>x.outerHTML).join('');
  if(form&&!cur)cur='-';
  s2.innerHTML=`${form?'':'<option value="">–</option>'}${crewOpts(false).filter(x=>x[0]!==np).map(([v2,n])=>`<option value="${esc(v2)}">${esc(n)}</option>`).join('')}${keep}`;
  s2.value=cur;t.dataset.prev=np;
  if(form){if(s2.value!==was){UI.draft.sic=s2.value;saveDraft()}return}
  if(cur!==was){ofpSet(ofpC.dataset.ofp,'c_sic',cur);const f3=ofpC.querySelector('.sic-txt');if(f3)f3.hidden=cur!=='?'}
}
function crewOpts(blank){const o=Object.values(S.users).filter(x=>x.active!==false&&has(x,'crew')).sort((a,b)=>a.name.localeCompare(b.name)).map(x=>[x.userId,x.name]);return blank?[['','–']].concat(o):o}
function legFields(l,ac){
  const u=me();
  const appOther=!!(l.app&&!APPS.includes(l.app));
  // three rows: what flight · where from → to (+ landings) · approach (the "other" field only when Jiné is chosen)
  return `<fieldset><legend class="label">Let</legend>
    <div class="fgrid fg3">
    ${F.date('f-date','Datum (UTC)',l.date)}
    ${F.sel('f-kind','Druh letu',Object.entries(KIND),l.kind||'CAT')}
    ${F.text('f-fno','Číslo letu / volací znak',l.fno,{attrs:`autocapitalize="characters" data-caps="1" placeholder="${fnoPh()}"`})}
    </div>
    <div class="fgrid fg-route">
    ${F.icao('f-from','Odkud',l.from)}<span class="fg-arrow" aria-hidden="true">→</span>${F.icao('f-to','Kam',l.to)}
    ${F.text('f-ldg','Přistání (počet)',l.ldg==null?'1':l.ldg,{attrs:'inputmode="numeric"'})}
    </div>
    <div class="fgrid fg3">
    ${F.sel('f-app','Typ přiblížení',[['','– vyberte –']].concat(APPS.map(a=>[a,a])).concat([['OTHER','Jiné…']]),appOther?'OTHER':(l.app||''))}
    <label class="fld" id="f-appother-l" ${appOther?'':'hidden'}><span>Jiné přiblížení</span><input type="text" id="f-appother" value="${esc(appOther?l.app:'')}" autocapitalize="characters" data-caps="1" placeholder="např. NDB 24"></label>
    </div>
  </fieldset>
  <fieldset><legend class="label">Časy UTC</legend><div class="fgrid">
    ${F.time('f-out','Off-block',l.out)}${F.time('f-off','Vzlet',l.off)}${F.time('f-on','Přistání',l.on)}${F.time('f-in','On-block',l.in)}
  </div><div class="calc" id="calc"></div></fieldset>
  <fieldset><legend class="label">Posádka a provozní údaje</legend><div class="fgrid">
    ${F.sel('f-pic','PIC',crewOpts(false),l.pic||(has(u,'crew')?u.id:''))}${F.sel('f-sic','SIC',crewOpts(true),l.sic||'')}${F.sel('f-pf','Pilot Flying',[['pic','PIC'],['sic','SIC']],l.pf&&l.pf===l.sic?'sic':'pic')}
    ${F.text('f-fuelup','Natankováno (L)',l.fuelUp,{attrs:'inputmode="numeric"'})}${F.text('f-fuelblk','Palivo na odlet (lbs)',l.fuelBlk,{attrs:'inputmode="numeric"'})}${F.text('f-fuelmin','Min. required (lbs)',l.fuelMin,{attrs:'inputmode="numeric"'})}
  </div>${l.state==='open'?'':landFuelFields(l,'f-',k=>l[k],false)}<div class="fgrid">
  </div>${(()=>{const po=parseOil(l.oil);return oilFields('f-oil',po?po.l:'',po?po.r:'')})()}<div class="fgrid">
    ${F.area('f-rem','Poznámka',l.rem,'')}
  </div></fieldset>`;
}
function legFuel(amend){
  const g=k=>({fuelUp:v('f-fuelup'),fuelBlk:v('f-fuelblk'),fuelMin:v('f-fuelmin')})[k];const out={};
  if(!(amend&&!g('fuelUp')&&!g('fuelBlk')&&!g('fuelMin')))Object.assign(out,readFuel(g));
  if(document.getElementById('f-frem')&&(v('f-frem')||v('f-fburn')))Object.assign(out,readLandFuel(k=>({fuelRem:v('f-frem'),fuelBurn:v('f-fburn')})[k],{fuelBlk:out.fuelBlk!=null?out.fuelBlk:null}));
  return out;
}
// the flight number as printed on the OFP (SUA6L; a registration such as OKWND stays as typed). Crews write only "6R" on paper:
// digits with a letter get the operator's ICAO designator – the one most used on the uploaded OFPs and flights
function opDesig(){const n={};const add=x=>{const m=/^([A-Z]{3})\d/.exec(String(x||''));if(m)n[m[1]]=(n[m[1]]||0)+1};Object.values(S.ofps||{}).forEach(o=>{if(!o.void)add(o.flt)});Object.values(S.legs||{}).forEach(l=>{if(!l.void)add(l.fno)});let best='',c=0;for(const k in n)if(n[k]>c){best=k;c=n[k]}return best}
function fnoNorm(v){const x=String(v||'').trim().toUpperCase().replace(/\s+/g,'');if(/^\d[A-Z0-9]{0,3}$/.test(x)){const d=opDesig();if(d)return d+x}return x}
const fnoPh=opt=>{const d=opDesig();return (d?`jako na OFP, např. ${d}6L`:'jako na OFP')+(opt?' – nepovinné':'')};
function readLeg(amend){
  const date=parseDate(v('f-date'));if(!date)fail('Datum musí být ve tvaru dd/mm/rrrr.');
  if(date>addDays(todayISO(),1))fail('Datum letu je v budoucnosti.');
  const from=v('f-from').toUpperCase(),to=v('f-to').toUpperCase();
  if(!/^[A-Z]{4}$/.test(from)||!/^[A-Z]{4}$/.test(to))fail('Letiště zadejte jako 4písmenný ICAO kód.');
  const t={out:v('f-out'),off:v('f-off'),on:v('f-on'),in:v('f-in')};
  for(const k in t){if(parseHM(t[k])==null)fail('Všechny čtyři časy musí být HH:MM UTC.');t[k]=normHM(t[k])}
  const a=dur(t.out,t.off),b=dur(t.off,t.on),c=dur(t.on,t.in),blk=dur(t.out,t.in);
  if(a+b+c!==blk)fail('Časy nejdou po sobě: off-block → vzlet → přistání → on-block.');
  if(b<=0)fail('Doba letu musí být delší než 0.');
  const ldg=parseInt(v('f-ldg'),10);if(!(ldg>=1&&ldg<=50))fail('Počet přistání musí být alespoň 1.');
  const app=readApp(k=>({app:v('f-app'),appOther:v('f-appother')})[k]);
  if(!v('f-pic'))fail('Vyberte PIC.');
  const fe=document.getElementById('f-fno'),fnoIn=v('f-fno');
  return {date,kind:v('f-kind'),fno:amend&&fe&&fnoIn===fe.defaultValue?fnoIn.toUpperCase():fnoNorm(fnoIn),from,to,out:t.out,off:t.off,on:t.on,in:t.in,ldg,app,pic:v('f-pic'),sic:v('f-sic'),pf:v('f-pf')==='sic'&&v('f-sic')?v('f-sic'):v('f-pic'),...legFuel(amend),oil:oilJoin(v('f-oill'),v('f-oilr')),rem:v('f-rem')};
}
function legLive(ac,editingId){
  return ()=>{
    const el=document.getElementById('calc');if(!el)return;
    const air=dur(v('f-off'),v('f-on')),blk=dur(v('f-out'),v('f-in'));
    const base=editingId?null:ac.air;
    el.innerHTML=`<div><span class="label">Doba letu</span><b>${hm(air)}</b></div><div><span class="label">Blok</span><b>${hm(blk)}</b></div>${base!=null?`<div><span class="label">TTAF po letu</span><b>${air!=null?hm(base+air):'–'}</b></div><div><span class="label">Cykly po letu</span><b>${ac.cyc+(parseInt(v('f-ldg'),10)||0)}</b></div>`:''}`;
    const w=document.getElementById('legwarn');if(!w)return;const out=[];
    if(!editingId){
      if(ac.status==='warn')out.push(`<div class="warnline warn"><b>${esc(ac.reg)} je neprovozuschopné.</b> Zapište jen let, který skutečně proběhl (např. přelet na povolení), a zkontrolujte stav s mechanikem.</div>`);
      const from=v('f-from').toUpperCase();
      if(ac.lastLeg&&from.length===4&&from!==ac.lastLeg.to)out.push(`<div class="warnline caution">Poslední zapsané přistání je <b class="mono">${esc(ac.lastLeg.to)}</b>. Odlet z <b class="mono">${esc(from)}</b> vytvoří díru v řetězci – zápis projde, ale bude označen.</div>`);
      const d=parseDate(v('f-date')),out1=normHM(v('f-out'));
      if(d&&from&&ac.legs.some(l=>!l.void&&l.date===d&&l.from===from&&l.out===out1))out.push(`<div class="warnline warn">Let ${esc(from)} s off-block ${esc(out1)} je pro tento den už zapsaný – možná ho zadal druhý pilot na svém iPadu.</div>`);
    }
    w.innerHTML=out.join('');
  };
}
function openLegForm(){
  const u=me();const ac=S.ac[UI.acId];
  const open=ac.openLeg;
  const opd=oilPending(ac.acId,open?open.opened.at:null);
  const pre=open?Object.assign({},open,{ldg:1,oil:opd?opd.txt:''}):{date:todayISO(),from:ac.lastLeg?ac.lastLeg.to:'',ldg:1,oil:opd?opd.txt:''};
  const head=open?`<div class="warnline info">Předletový zápis podepsal ${esc(open.opened.name)} v ${fmtTs(open.opened.at)}${open.sec?` · bezpečnostní prohlídka ${esc(open.sec.time)}Z`:''}. Doplňte časy a přistání. Při odklonu přepište letiště „Kam“.</div>`:'';
  const paperTop=open?'':`<fieldset class="paper-top"><legend class="label">Přepis z papírového technického deníku</legend>
    <div class="fgrid">${F.text('f-paperpg','Číslo stránky papírového deníku','',{attrs:'autocapitalize="characters" placeholder="např. 800155"'})}</div>
    <p class="muted" style="font-size:.86rem;margin:4px 0 0">Při výpadku tabletu se let píše na papír a sem se přepíše. V ATL bude označený „z papíru“ s číslem stránky.</p></fieldset>`;
  const html=`${paperTop}${head}${opd?`<div class="warnline info">Olej předvyplněn – doplnil(a) ${opd.who}. Do ATL se zapíše u tohoto letu.</div>`:''}<div class="warns" id="legwarn"></div>${legFields(pre,ac)}
  ${open?'':`<fieldset><legend class="label">Bezpečnostní prohlídka</legend>
    <div class="warnline caution">Při běžném provozu se prohlídka podepisuje před odletem přes „Před odletem + Security“, aby o ní firma věděla včas. Tady ji zapište jen zpětně.</div>
    ${F.check('f-sec','Bezpečnostní prohlídka letadla byla před letem provedena',false)}<div class="fgrid">${F.time('f-sectime','Čas prohlídky (UTC)','')}</div></fieldset>`}
  <fieldset><legend class="label">Závady</legend>
    <div id="def-rows" class="grid-list"></div>
    <div class="chips"><button type="button" class="btn sm" data-act="add-defrow">${ICON.plus}Přidat závadu</button></div>
    <p class="muted" id="nil-note">Bez závad se let podepíše jako NIL.</p>
  </fieldset>
`;
  openSheet((open?'Dokončení letu – ':'Zápis letu – ')+ac.reg,html,{sub:`Následuje stránka ${ac.pages.length&&ac.pages[ac.pages.length-1].date===todayISO()&&ac.pages[ac.pages.length-1].legs.length<PER_PAGE?ac.pages[ac.pages.length-1].no:(S.cfg.pageFmt==='date'?'nová':ac.nextPage)} · TTAF ${hm(ac.air)}`,submit:'Podepsat let',sign:true,live:legLive(ac,null),onSubmit:async()=>{
    if(!open&&!v('f-paperpg'))fail('Uveďte číslo stránky papírového deníku, ze které let přepisujete.');
    const leg=readLeg();checkTimes(ac.acId,open?open.legId:null,Object.assign({crew:[leg.pic,leg.sic]},leg),false);
    const rows=[...document.querySelectorAll('.def-row')].map(r=>{const q=s=>r.querySelector(s);return {text:q('.d-text').value.trim(),mel:q('.d-mel').checked,item:q('.d-item').value.trim(),cat:q('.d-cat').value,due:q('.d-due').value.trim()}}).filter(r=>r.text||r.mel);
    for(const r of rows){if(!r.text)fail('Každá závada musí mít popis.');if(r.mel){if(!r.item)fail('U odkladu dle MEL vyplňte číslo položky.');if(r.cat==='A'&&!parseDate(r.due))fail('Kategorie A potřebuje datum platnosti odkladu.')}}
    const paper=!open;if(paper&&!v('f-paperpg'))fail('Uveďte číslo stránky papírového deníku, ze které let přepisujete.');
    let sec;
    if(!open&&chk('f-sec')){const st=v('f-sectime');if(parseHM(st)==null)fail('Zadejte čas bezpečnostní prohlídky HH:MM UTC.');sec={time:normHM(st),place:'',result:'NIL',notes:'Zapsáno zpětně se zápisem letu',byName:u.name}}
    await checkPin();
    const legId=open?open.legId:rid('leg');const lp=Object.assign({legId,acId:ac.acId},leg,{nil:!rows.length,paper:paper?{page:v('f-paperpg')}:null});if(sec)lp.sec=sec;
    if(leg.oil){const oo=oilOf(k=>k==='oil'?leg.oil:undefined,Object.assign({acId:ac.acId,opened:open?open.opened:null},leg));lp.oil=oo.oil;lp.oilSvc=oo.oilSvc}
    const items=[['leg.sign',lp]];
    for(const r of rows){const defId=rid('def');items.push(['defect.report',{defId,acId:ac.acId,legId,date:leg.date,text:r.text,src:'crew'}]);
      if(r.mel){const due=r.cat==='A'?parseDate(r.due):addDays(leg.date,MELDAYS[r.cat]);items.push(['defect.defer',{defId,melItem:r.item,cat:r.cat,due,procO:true,procM:false,placard:true,rem:''}])}}
    UI.page=null;UI.tab='log';emit(items);closeSheet();toast(`Let ${leg.from}–${leg.to} podepsán${rows.length?' · závady: '+rows.length:''}`);
  }});
}
/* --- pre-departure + security search --- */
function openPredep(){
  const u=me();const ac=S.ac[UI.acId];
  const now=new Date();const nowHM=pad(now.getUTCHours())+':'+pad(now.getUTCMinutes());
  const hasPre=(S.daily[ac.acId+'|'+todayISO()]||[]).some(d=>d.kind==='PRE');
  const html=`<div class="warns" id="pdwarn"></div>
  <fieldset><legend class="label">Let</legend><div class="fgrid">
    ${F.date('f-date','Datum (UTC)',todayISO())}
    ${F.sel('f-kind','Druh letu',Object.entries(KIND),'CAT')}
    ${F.text('f-fno','Číslo letu / volací znak','',{attrs:`autocapitalize="characters" data-caps="1" placeholder="${fnoPh()}"`})}
    ${F.icao('f-from','Odkud',ac.lastLeg?ac.lastLeg.to:'')}${F.icao('f-to','Kam (plán)','')}
    ${F.time('f-std','Plánovaný off-block (UTC)','')}
    ${F.sel('f-pic','PIC',crewOpts(false),has(u,'crew')?u.id:'')}${F.sel('f-sic','SIC',crewOpts(true),'')}
    ${F.text('f-fuelup','Palivo doplněno (kg)','',{attrs:'inputmode="numeric"'})}${F.text('f-fuelblk','Palivo před odletem (kg)','',{attrs:'inputmode="numeric"'})}
  </div></fieldset>
  <fieldset><legend class="label">Bezpečnostní prohlídka letadla (security search)</legend><div class="fgrid">
    ${F.time('f-sectime','Čas prohlídky (UTC)',nowHM)}${F.text('f-secplace','Stání / místo (nepovinné)','',{attrs:'placeholder="např. GA stání 12"'})}
    ${F.sel('f-secres','Výsledek',[['NIL','Bez nálezu'],['FOUND','Nález – nahlášeno']],'NIL')}
    ${F.area('f-secnotes','Poznámka','','Při nálezu: co, kde a komu bylo nahlášeno')}</div>
    ${F.check('f-secok','Prohledání letadla bylo provedeno podle bezpečnostního programu provozovatele',false)}
  </fieldset>
  ${hasPre?'':`<fieldset><legend class="label">Předletová prohlídka</legend>${F.check('f-pre','Současně podepsat předletovou prohlídku pro tento den',true)}</fieldset>`}
  <p class="muted">Zápis se hned odešle firmě. Po přistání ho dokončíte tlačítkem „Dokončit let“ – doplníte jen časy a přistání.</p>`;
  openSheet('Před odletem – '+ac.reg,html,{sub:'Předvyplnění stránky a podpis bezpečnostní prohlídky',submit:'Podepsat před odletem',sign:true,live:()=>{
    const w=document.getElementById('pdwarn');if(!w)return;const o=[];
    if(ac.status==='warn')o.push(`<div class="warnline warn"><b>${esc(ac.reg)} je neprovozuschopné.</b> Bez uvolnění do provozu letadlo nesmí odletět.</div>`);
    if(ac.deferred.length)o.push(`<div class="warnline caution">Aktivní odklady: ${ac.deferred.map(d=>`MEL ${esc(d.deferral.melItem)} kat. ${esc(d.deferral.cat)} do ${fmtDate(d.deferral.due)} – ${esc(d.text)}`).join('; ')}. Zkontrolujte provozní omezení.</div>`);
    const from=v('f-from').toUpperCase();
    if(ac.lastLeg&&from.length===4&&from!==ac.lastLeg.to)o.push(`<div class="warnline caution">Poslední zapsané přistání je <b class="mono">${esc(ac.lastLeg.to)}</b>, odlet z <b class="mono">${esc(from)}</b> vytvoří díru v řetězci.</div>`);
    if(SIMOFF||navigator.onLine===false||!db)o.push(`<div class="warnline caution">Zařízení teď není připojené. Zápis se uloží a odešle, jakmile bude síť – firma ho do té doby neuvidí.</div>`);
    w.innerHTML=o.join('');
  },onSubmit:async()=>{
    if(ac.openLeg)fail(`Pro ${ac.reg} už je otevřený předletový zápis ${ac.openLeg.from}–${ac.openLeg.to}. Nejdřív ho dokončete nebo zrušte.`);
    const date=parseDate(v('f-date'));if(!date)fail('Datum musí být ve tvaru dd/mm/rrrr.');
    const from=v('f-from').toUpperCase(),to=v('f-to').toUpperCase();
    if(!/^[A-Z]{4}$/.test(from)||!/^[A-Z]{4}$/.test(to))fail('Letiště zadejte jako 4písmenný ICAO kód.');
    if(v('f-std')&&parseHM(v('f-std'))==null)fail('Plánovaný off-block zadejte jako HH:MM UTC.');
    if(!v('f-pic'))fail('Vyberte PIC.');if(v('f-sic')&&v('f-sic')===v('f-pic'))fail('PIC a SIC musí být různí.');crewBusyFail(ac.acId,[v('f-pic'),v('f-sic')]);
    const st=v('f-sectime');if(parseHM(st)==null)fail('Zadejte čas bezpečnostní prohlídky HH:MM UTC.');
    const res=v('f-secres');if(res==='FOUND'&&v('f-secnotes').length<4)fail('Při nálezu popište, co bylo nalezeno a komu nahlášeno.');
    if(!chk('f-secok'))fail('Potvrďte provedení bezpečnostní prohlídky.');
    await checkPin();
    const legId=rid('leg');
    const items=[['leg.open',{legId,acId:ac.acId,date,kind:v('f-kind'),fno:fnoNorm(v('f-fno')),from,to,std:v('f-std')?normHM(v('f-std')):'',pic:v('f-pic'),sic:v('f-sic'),fuelUp:v('f-fuelup'),fuelBlk:v('f-fuelblk'),sec:{time:normHM(st),place:v('f-secplace'),result:res,notes:v('f-secnotes'),byName:u.name}}]];
    if(chk('f-pre'))items.push(['daily.sign',{acId:ac.acId,date,kind:'PRE',time:normHM(st),legId,tyres:'',oil:'',brakes:false,notes:'Podepsáno s předletovým zápisem'}]);
    const online=!!db&&!SIMOFF&&navigator.onLine!==false;
    UI.page=null;UI.tab='log';emit(items);closeSheet();
    toast(online?'Podepsáno – odesílám firmě':'Uloženo v zařízení – odešle se po připojení');
  }});
}
function secText(l){
  const ac=S.ac[l.acId];const s=l.sec;
  return [`${ac.reg} · ATL str. ${l.page}/${l.idx} · ${fmtDate(l.date)}`,
    `${l.from} → ${l.to}${l.fno?' · '+l.fno:''}${l.std?' · plán off-block '+l.std+'Z':''}`,
    `Bezpečnostní prohlídka: ${s.time}Z${s.place?', '+s.place:''}, ${s.result==='FOUND'?'NÁLEZ – '+s.notes:'bez nálezu'}`,
    `Podepsal: ${s.byName||''} · ${fmtTs(l.opened?l.opened.at:legAt(l))}`,
    `Stav záznamu: ${S.out.has(l.openEv||l.ev)?'zatím neodesláno':'uloženo na serveru'}`].join('\n');
}
function defRowHtml(){
  return `<div class="def-row"><label class="fld full"><span>Popis závady</span><textarea class="d-text" placeholder="Co posádka zjistila, ve které fázi letu, jaká indikace"></textarea></label>
  <label class="check"><input type="checkbox" class="d-mel"><span>Odložit dle MEL (posádka provedla (O) postup a umístila štítek)</span></label>
  <div class="fgrid d-melf" hidden><label class="fld"><span>Položka MEL</span><input type="text" class="d-item" placeholder="např. 33-40-01"></label>
  <label class="fld"><span>Kategorie</span><select class="d-cat"><option>C</option><option>B</option><option>D</option><option>A</option></select></label>
  <label class="fld"><span>Platnost (jen kat. A)</span><input type="text" class="d-due t-date" placeholder="dd/mm/rrrr"></label></div>
  <div><button type="button" class="btn sm ghost" data-act="del-defrow">Odebrat</button></div></div>`;
}

/* --- leg detail / amend / void --- */
function openLegDetail(id){
  const l=S.legs[id];if(!l)return;const u=me();const ac=S.ac[l.acId];
  const pic=S.users[l.pic],sic=S.users[l.sic];
  const hist=l.history.map(h=>`<li><b>${esc(h.name)}</b> ${fmtTs(h.at)} – ${esc(h.reason)}<br><span class="muted">${Object.keys(h.changes).map(k=>{const f=x=>x&&typeof x==='object'?(x.time?x.time+'Z':JSON.stringify(x)):x;return `${esc(k==='sec'?'security search':k)}: ${esc(f(h.prev[k]))} → ${esc(f(h.changes[k]))}`}).join('; ')}</span></li>`).join('');
  const isOpen=l.state==='open';const s=l.sec;
  const secTxt=s?`${esc(s.time)}Z${s.place?' · '+esc(s.place):''} · ${s.result==='FOUND'?'<b style="color:var(--warn)">nález</b>':'bez nálezu'}${s.notes?' · '+esc(s.notes):''} · ${esc(s.byName||'')}`:'<span style="color:var(--caution)">nezapsána</span>';
  const btns=[];
  if(l.ofpId&&ofpOf(l.ofpId))btns.push(`<button type="button" class="btn" data-act="ofp-open" data-id="${esc(l.ofpId)}">Otevřít OFP ${esc(ofpOf(l.ofpId).flt)}</button>`);
  if(s)btns.push(`<button type="button" class="btn" data-act="copy-sec" data-id="${esc(id)}">Kopírovat potvrzení (Fl3xx)</button>`);
  // a defect written on this flight is closed by its own rectification (CRS to the defect) – offered first
  const legDefs=!l.void&&can.rectify(u)?(ac.defects||[]).filter(d=>d.pageLeg===id&&d.status==='open'):[];
  for(const d of legDefs)btns.push(`<button type="button" class="btn primary" data-act="rectify-form" data-id="${esc(d.defId)}">${ICON.wrench}Odstranit závadu ${esc(d.no)}</button>`);
  if(!isOpen&&!l.void&&can.prepCrs(u))btns.push(`<button type="button" class="btn" data-act="crs-leg" data-id="${esc(id)}">${ICON.check}${can.crs(u)?'Vydat CRS po tomto letu':'Připravit CRS po tomto letu'}</button>`);
  const lc=crsOf(l).map(c=>({at:c.at,t:crsTitle(c),wo:c.wo,name:c.name,licence:c.licence})).concat(rectOf(l).map(d=>({at:d.rect.at,t:'Odstranění závady '+d.no+' – '+d.text,wo:d.rect.wo,name:d.rect.name,licence:d.rect.licence}))).sort((a,b)=>a.at<b.at?-1:1);
  if(!l.void&&isOpen&&can.leg(u))btns.push(`<button type="button" class="btn primary" data-act="complete-leg" data-id="${esc(id)}">Dokončit let</button>`,`<button type="button" class="btn danger" data-act="void-form" data-id="${esc(id)}">Zrušit – let se neuskutečnil</button>`);
  else if(!l.void&&can.amend(u,l))btns.push(`<button type="button" class="btn" data-act="amend-form" data-id="${esc(id)}">Opravit zápis</button>`,`<button type="button" class="btn danger" data-act="void-form" data-id="${esc(id)}">Zneplatnit (duplicita / omyl)</button>`);
  else if(!l.void&&!isOpen)btns.push(`<span class="muted" style="font-size:.9rem">Opravit tento let může jen jeho PIC${pic?' ('+esc(pic.name)+')':''} nebo CAMO.</span>`);
  const html=`<dl class="kvgrid">
    <dt>Stav</dt><dd>${l.void?'<span class="ann mute">zneplatněno</span>':isOpen?'<span class="ann info">Let zahájen</span>':'<span class="ann ok">Podepsáno</span>'} ${S.out.has(l.ev)?'<span class="ann caution">neodesláno</span>':'<span class="ann ok">na serveru</span>'}</dd>
    <dt>Stránka / let</dt><dd class="mono">${l.page} / ${l.idx}</dd><dt>Číslo letu</dt><dd class="mono"><b>${dash(l.fno)}</b></dd><dt>Trasa</dt><dd class="mono">${esc(l.from)} → ${esc(l.to)}</dd>
    <dt>Bezpečnostní prohlídka</dt><dd>${secTxt}</dd>
    ${isOpen?`<dt>Plán off-block</dt><dd class="mono">${dash(l.std)}</dd>`:`<dt>Časy UTC</dt><dd class="mono">${esc(l.out)} · ${esc(l.off)} · ${esc(l.on)} · ${esc(l.in)}</dd>
    ${l.rep?`<dt>Začátek služby</dt><dd class="mono">${esc(l.rep)}Z${l.paper?' <span class="muted">(z papíru)</span>':''}</dd>`:''}<dt>Let / blok</dt><dd class="mono">${hm(l.air)} / ${hm(l.block)}</dd><dt>Přistání</dt><dd class="mono">${esc(l.ldg)}${l.app?' · '+esc(l.app):''}</dd>
    <dt>TTAF po letu</dt><dd class="mono">${hm(l.ttaf)} · ${l.tcyc} cyklů</dd>`}
    <dt>PIC / SIC</dt><dd>${esc(pic?pic.name:'–')} / ${esc(sic?sic.name:l.sicTxt?l.sicTxt+' (ověřit CAMO)':'–')}</dd>${l.pf?`<dt>PF / PM</dt><dd>PF ${esc((S.users[l.pf]||{}).name||'')} · PM ${esc((S.users[l.pf===l.pic?l.sic:l.pic]||{}).name||'–')}</dd>`:''}<dt>Druh</dt><dd>${esc(KIND[l.kind]||'')}</dd>
    <dt>Palivo</dt><dd>natankováno ${fmtN(l.fuelUp)} L · na odlet ${fmtN(l.fuelBlk)} lbs · min. required ${fmtN(l.fuelMin)} lbs${isOpen?'':` · po přistání ${fmtN(l.fuelRem)} lbs · spáleno ${fmtN(l.fuelBurn)} lbs`}</dd>
    ${isOpen?(()=>{const pd=oilPending(l.acId,oilCut(l));return pd?`<dt>Olej</dt><dd>doplněno na zemi L ${pd.l} / P ${pd.r} l <span class="muted">(${pd.who}) – zapíše se při uzavření</span></dd>`:''})():`<dt>Olej doplněn</dt><dd>${parseOil(l.oil)?esc(l.oil)+' l (L / P)':dash(l.oil)}${(l.oilSvc||[]).map(id=>S.oilAdds[id]).filter(Boolean).map(x=>`<br><span class="muted">z toho na zemi: ${esc(x.who.name)} ${fmtDate(x.date)} ${esc(x.time)}Z · L ${x.l} / P ${x.r} l${x.note?' – '+esc(x.note):''}</span>`).join('')}</dd>`}
    ${l.rem?`<dt>Poznámka</dt><dd>${esc(l.rem)}</dd>`:''}
    ${l.opened?`<dt>Před odletem</dt><dd>${esc(l.opened.name)} · ${fmtTs(l.opened.at)} · <span class="mono">${esc(l.opened.dev)}</span></dd>`:''}
    ${l.signed?`<dt>Let podepsal</dt><dd>${esc(l.signed.name)} · ${fmtTs(l.signed.at)} · <span class="mono">${esc(l.signed.dev)}</span></dd>`:''}
    ${l.paper?`<dt>Zdroj</dt><dd>Přepis z papírové stránky ${esc(l.paper.page)}</dd>`:''}
    ${!isOpen&&(S.cfg.splitDuty||l.split)?`<dt>Split duty</dt><dd>${l.split?'po tomto letu přerušení služby'+(SPLIT_ACC[l.split.acc]?' – '+esc(SPLIT_ACC[l.split.acc]):''):'ne'}${can.splitEdit(u,l)?` <button type="button" class="linkbtn" style="display:inline;min-height:0;padding:0 0 0 6px" data-act="split-form" data-id="${esc(l.legId)}">upravit</button>`:''}</dd>`:''}
    ${l.void?`<dt>Zneplatněno</dt><dd>${esc(l.void.name)} · ${fmtTs(l.void.at)} – ${esc(l.void.reason)}</dd>`:''}
  </dl>${hist?`<div><p class="label">Historie oprav</p><ul>${hist}</ul></div>`:''}
  ${lc.length?`<div><p class="label">Uvolnění do provozu po tomto letu</p><ul>${lc.map(c=>`<li><b>${esc(c.t)}</b>${c.wo?' · WO '+esc(c.wo):''} – ${esc(c.name)} (${esc(c.licence||'–')}), ${fmtTs(c.at)}</li>`).join('')}</ul></div>`:''}
  ${btns.length?`<div class="chips">${btns.join('')}</div>`:''}${delLink('leg:'+l.legId,'Smazat tento let')}`;
  openSheet(`${ac.reg} · ${l.from}–${l.to} · ${fmtDate(l.date)}`,html,{focus:false});
}
function openAmend(id){
  const l=S.legs[id];const ac=S.ac[l.acId];
  const pic=S.users[l.pic];
  openSheet('Oprava zápisu letu',`<div class="warnline info">Opravu smí podepsat jen PIC tohoto letu${pic?' ('+esc(pic.name)+')':''} nebo CAMO. Původní hodnoty zůstanou v historii, oprava musí mít důvod. Změna časů nebo přistání se promítne do TTAF a cyklů na všech dalších stránkách.</div>${legFields(l,ac)}${l.sec?`<div class="fgrid">${F.time('f-sectime','Čas security search (UTC)',l.sec.time||'')}</div>`:''}${can.splitEdit(me(),l)?`<p class="label">Split duty</p>${S.cfg.splitDuty?'':'<div class="warnline caution">Provozní příručka split duty nepovoluje (Nastavení → Provoz) – označení se uloží, ale ve výpočtu FTL se nepoužije.</div>'}${splitBox('id',!!l.split,l.split&&l.split.acc,false,true)}`:''}${F.area('f-reason','Důvod opravy','', 'např. překlep v čase přistání podle záznamu FMS')}`,{submit:'Podepsat opravu',sign:true,live:(()=>{const lv=legLive(ac,id);return()=>{if(lv)lv();const c=document.getElementById('f-split');const a=document.querySelector('#sheet .split-acc');if(c&&a)a.hidden=!c.checked}})(),onSubmit:async()=>{
    const n=readLeg(true);checkTimes(l.acId,id,Object.assign({crew:[n.pic,n.sic,l.ca]},n),false);const reason=v('f-reason');if(!can.amend(me(),l))fail('Opravu smí podepsat jen PIC tohoto letu nebo CAMO.');if(reason.length<5)fail('Napište důvod opravy.');
    const changes={};for(const k in n){if(String(n[k]??'')!==String(l[k]??''))changes[k]=n[k]}
    if(l.sec&&document.getElementById('f-sectime')){const st=v('f-sectime');if(parseHM(st)==null)fail('Čas security search zadejte jako HH:MM UTC.');if(normHM(st)!==l.sec.time)changes.sec=Object.assign({},l.sec,{time:normHM(st)})}
    // split duty after this flight, set or cleared afterwards
    let sp=null;const sc=document.getElementById('f-split');
    if(sc&&can.splitEdit(me(),l)){const want=sc.checked?{acc:v('f-splitacc')==='basic'?'basic':'suitable'}:null;if(JSON.stringify(want)!==JSON.stringify(l.split||null))sp=['leg.split',{legId:id,acId:l.acId,split:want,reason}]}
    if(!Object.keys(changes).length&&!sp)fail('Nic se nezměnilo.');
    await checkPin();emit([...(Object.keys(changes).length?[['leg.amend',{legId:id,changes,reason}]]:[]),...(sp?[sp]:[])]);closeSheet();toast('Oprava podepsána');
  }});
}
function openVoid(id){
  const l=S.legs[id];
  openSheet('Zneplatnit zápis letu',`<div class="warnline warn">Let ${esc(l.from)}–${esc(l.to)} ${fmtDate(l.date)} zůstane v deníku přeškrtnutý a přestane se počítat do hodin a cyklů. Použijte jen pro duplicitní nebo omylem zapsaný let.</div>${F.area('f-reason','Důvod','','např. duplicitní zápis – let zapsal i druhý pilot')}`,{submit:'Podepsat zneplatnění',sign:true,onSubmit:async()=>{
    const reason=v('f-reason');if(reason.length<5)fail('Napište důvod.');if(l.state!=='open'&&!can.amend(me(),l))fail('Zneplatnit smí jen PIC tohoto letu nebo CAMO.');await checkPin();emit([['leg.void',{legId:id,reason}]]);closeSheet();toast('Let zneplatněn');
  }});
}

/* --- defects --- */
function openDefectForm(pre){
  const ac=S.ac[UI.acId];const u=me();
  openSheet('Zapsat závadu – '+ac.reg,`${F.date('f-date','Datum zjištění (UTC)',todayISO())}${F.area('f-text','Popis závady',pre||'','Co bylo zjištěno, kde, za jakých podmínek')}${F.text('f-ata','ATA kapitola (nepovinné)','',{attrs:'inputmode="numeric" maxlength="2" placeholder="např. 32"'})}<div class="fgrid wide">${legPick('f-defleg',ac,ac.lastLeg?ac.lastLeg.legId:'','Zapsat na stránku ATL – po letu')}</div><p class="muted">Závada zjištěná mimo let (např. při prohlídce na zemi) se zapíše na stránku ATL za vybraný let, aby ji viděla posádka. Letadlo bude do odložení nebo odstranění vedeno jako neprovozuschopné.</p>`,{submit:'Podepsat zápis',sign:true,onSubmit:async()=>{
    const date=parseDate(v('f-date'));if(!date)fail('Datum musí být ve tvaru dd/mm/rrrr.');const text=v('f-text');if(text.length<4)fail('Popište závadu.');
    await checkPin();emit([['defect.report',{defId:rid('def'),acId:ac.acId,legId:null,atLeg:v('f-defleg')||null,date,text,ata:v('f-ata'),src:has(u,'mech')?'mech':has(u,'crew')?'crew':'camo'}]]);UI.tab='defects';closeSheet();toast('Závada zapsána');
  }});
}
function openDefer(id){
  const d=S.defects[id];
  openSheet('Odklad dle MEL – '+d.no,`<p class="txt">${esc(d.text)}</p><div class="fgrid">
    ${F.text('f-item','Položka MEL','',{attrs:'placeholder="např. 33-40-01"'})}
    ${F.sel('f-cat','Kategorie',[['C','C – 10 dní'],['B','B – 3 dny'],['D','D – 120 dní'],['A','A – dle poznámky MEL']],'C')}
    ${F.date('f-due','Platnost do',addDays(d.date||todayISO(),10))}</div>
    ${F.check('f-o','(O) provozní postup proveden',false)}${F.check('f-m','(M) údržbový postup proveden',false)}${F.check('f-pl','Štítek INOP umístěn',false)}
    ${F.area('f-rem','Poznámka / omezení','','např. let jen VMC, bez známé námrazy')}`,{submit:'Podepsat odklad',sign:true,live:()=>{
      const c=v('f-cat');const due=document.getElementById('f-due');if(due&&c!=='A'&&!due.dataset.touched)due.value=fmtDate(addDays(d.date||todayISO(),MELDAYS[c]));},onSubmit:async()=>{
    const item=v('f-item');if(!item)fail('Vyplňte položku MEL.');const due=parseDate(v('f-due'));if(!due)fail('Platnost musí být ve tvaru dd/mm/rrrr.');if(!chk('f-pl'))fail('Před odkladem musí být umístěn štítek INOP.');
    await checkPin();emit([['defect.defer',{defId:id,melItem:item,cat:v('f-cat'),due,procO:chk('f-o'),procM:chk('f-m'),placard:true,rem:v('f-rem')}]]);closeSheet();toast('Odklad podepsán');
  }});
}
function openRectify(id,prepId){
  const pr=prepId&&S.preps[prepId];if(pr)id=pr.defId;
  const d=S.defects[id];if(!d)return;const ac=S.ac[d.acId];const u=me();const auth=can.crs(u);if(!auth&&(pr||!can.rectify(u)))return;
  const pv=(k,x)=>pr&&pr[k]!=null?pr[k]:x;phStart(pr&&pr.photos);
  openSheet((auth?'Odstranění závady a CRS – ':'Odstranění závady – příprava – ')+d.no,`${auth?'':'<div class="warnline info">Podepsat CRS může jen osvědčující personál s oprávněním. Připravené odstranění uvidí u závady a v záložce Uvolnění.</div>'}${pr?`<div class="warnline info">Připravil ${esc(pr.who.name)} · ${fmtTs(pr.at)} – zkontrolujte a podepište.</div>`:''}<p class="txt">${esc(d.text)}</p><div class="fgrid">
    ${F.text('f-ata','ATA kapitola',pv('ata',d.ata||''),{attrs:'inputmode="numeric" maxlength="2"'})}${F.text('f-wo','Číslo WO / workpacku',pv('wo',''),{attrs:'autocapitalize="characters" placeholder="např. WO-2026-0142"'})}
    ${F.text('f-air','TTAF při odstranění',hm(pv('acAir',ac.air)).replace(/\u2009/g,''),{attrs:'inputmode="numeric" class="mono"'})}${F.text('f-cyc','Cykly',String(pv('acCyc',ac.cyc)),{attrs:'inputmode="numeric"'})}
    ${auth?F.text('f-lic','Číslo licence / oprávnění',u.licence||''):''}</div>
    ${F.area('f-action','Provedená opatření',pv('action',''),'Co bylo provedeno, podle jakého dokumentu (AMM/IPC kapitola) – s fotkou CRS stačí krátce')}
    ${phField()}
    <div class="fgrid wide">${legPick('f-rectleg',ac,pr?(pr.atLeg||''):(ac.lastLeg?ac.lastLeg.legId:''),'Přiřadit k letu')}</div>
    ${auth?`<div class="statement">${CRS_TEXT}</div>${F.check('f-stmt','Potvrzuji prohlášení o uvolnění do provozu',false)}`:''}`,{submit:auth?'Podepsat CRS':'Připravit k podpisu',sign:true,onSubmit:async()=>{
    if(UI.phBusy)fail('Počkejte, foto se ještě zpracovává.');const ph=phMeta();
    let action=v('f-action');if(action.length<4){if(!ph.length)fail('Popište provedená opatření, nebo přiložte foto CRS.');action=action||'Viz foto CRS'}
    const air=parseDur(v('f-air'));if(air==null)fail('TTAF zadejte jako hodiny:minuty, např. 3455:40.');
    const base=Object.assign({defId:id,ata:v('f-ata'),wo:v('f-wo'),acAir:air,acCyc:parseInt(v('f-cyc'),10)||0,action,atLeg:v('f-rectleg')||null},ph.length?{photos:ph}:{});
    if(!auth){if(prepFor(id))fail('Odstranění této závady už je připravené k podpisu.');await checkPin();emit([['crs.prep',Object.assign({prepId:rid('prep'),kind:'rect',acId:d.acId},base)]]);phCommit();closeSheet();toast('Odstranění připraveno – čeká na podpis CRS');return}
    if(!v('f-lic'))fail('Vyplňte číslo licence.');if(!chk('f-stmt'))fail('Potvrďte prohlášení CRS.');
    if(pr&&(pr.used||pr.dropped))fail('Tato příprava už byla podepsaná nebo zrušená.');
    await checkPin();emit([['defect.rectify',Object.assign({},base,{licence:v('f-lic')},pr?{prepId:pr.prepId,prepBy:pr.who.name}:{})]]);phCommit();closeSheet();toast('Závada uzavřena, CRS podepsáno');
  }});
}
/* --- photo of the paper CRS / work order with a release (photo.js keeps, sends and checks it) ---
   UI.ph: photos of the open form; UI.phNew: taken in this form (drafts until signed – dropped when the form closes) */
const PH=()=>self.ETL_PHOTO||null;
function phStart(list){UI.ph=(list||[]).slice();UI.phNew=[];UI.phBusy=0}
function phMeta(){return (UI.ph||[]).map(p=>PH()?PH().meta(p):p)}
function phField(){const P=PH();if(!P)return '';return `<div class="ph-field" id="ph-field">${phInner()}</div>`}
function phInner(){const P=PH();const n=(UI.ph||[]).length;
  return `<p class="label">Foto CRS / pracovního příkazu <span class="muted" style="text-transform:none;letter-spacing:0">nepovinné</span></p>
    ${P.thumbs(UI.ph,{rm:true})}
    ${n<P.MAXN?`<label class="btn ph-add${UI.phBusy?' busy':''}"><input type="file" accept="image/*" multiple hidden data-ph-in>${ICON.camera}<span>${UI.phBusy?'Zpracovávám foto…':n?'Přidat další foto':'Vyfotit / přidat foto'}</span></label>`:''}
    <p class="muted ph-hint">Vyfoťte podepsané CRS nebo pracovní příkaz – provedené úkony pak nemusíte vypisovat. Fotka se uloží k záznamu a dostane otisk, takže ji nejde potichu vyměnit.</p>`}
function phRefresh(){const f=document.getElementById('ph-field');if(f)f.innerHTML=phInner()}
async function phAdd(files){const P=PH();if(!P||!files||!files.length)return;
  for(const f of [...files]){if((UI.ph||[]).length>=P.MAXN){toast('Najednou nejvýš '+P.MAXN+' fotek');break}
    UI.phBusy++;phRefresh();
    try{const m=await P.prepare(f);(UI.ph=UI.ph||[]).push(m);(UI.phNew=UI.phNew||[]).push(m.id)}catch(e){toast(e&&e.message||'Fotku se nepodařilo přidat')}
    finally{UI.phBusy--;phRefresh()}}}
function phRemove(id){UI.ph=(UI.ph||[]).filter(p=>p.id!==id);if((UI.phNew||[]).includes(id)){UI.phNew=UI.phNew.filter(x=>x!==id);if(PH())PH().drop([id])}phRefresh()}
// signed: the new photos go to the server; closed without signing: they are thrown away
function phCommit(){const P=PH();if(P&&UI.phNew&&UI.phNew.length)P.commit(UI.phNew);UI.phNew=[]}
function phAbandon(){const P=PH();if(P&&UI.phNew&&UI.phNew.length)P.drop(UI.phNew);UI.phNew=[];UI.ph=[]}
const phThumbs=(list,o)=>PH()&&list&&list.length?PH().thumbs(list,o):'';
const phBadge=list=>PH()&&list&&list.length?PH().badge(list):'';
/* --- prepared releases: any mechanic prepares, certifying staff signs --- */
function prepsOf(acId){return Object.values(S.preps).filter(x=>x.acId===acId&&!x.used&&!x.dropped&&(x.kind!=='rect'||(S.defects[x.defId]&&S.defects[x.defId].status!=='closed'))).sort((a,b)=>a.at<b.at?-1:1)}
function prepFor(defId){const d=S.defects[defId];return d?prepsOf(d.acId).find(x=>x.kind==='rect'&&x.defId===defId)||null:null}
function canDropPrep(u,x){return !!u&&(x.who.id===u.id||can.crs(u)||has(u,'camo'))}
function prepTitle(x){if(x.kind==='rect'){const d=S.defects[x.defId];return `Odstranění závady ${d?d.no+' – '+d.text:''}`}return x.scope||'Uvolnění dle WO '+(x.wo||'')}
function prepPanel(ac,u){const list=prepsOf(ac.acId);if(!list.length)return '';
  return `<div class="panel prep-panel"><p class="label">Připraveno k uvolnění – čeká na podpis osvědčujícího personálu · ${list.length}</p>${list.map(x=>`<div class="prep-row"><div><b>${esc(prepTitle(x))}</b> ${phBadge(x.photos)}<br><span class="muted">${x.kind==='rect'?esc(x.action)+' · ':''}WO ${esc(x.wo||'–')} · připravil ${esc(x.who.name)} ${fmtTs(x.at)}</span></div>
    <div class="chips">${can.crs(u)?`<button class="btn sm primary" data-act="prep-sign" data-id="${esc(x.prepId)}">Zkontrolovat a podepsat</button>`:''}${canDropPrep(u,x)?`<button class="btn sm ghost" data-act="prep-drop" data-id="${esc(x.prepId)}">Zrušit</button>`:''}</div></div>`).join('')}
    ${can.crs(u)?'':'<p class="muted" style="font-size:.86rem;margin:6px 0 0">Podepsat může jen mechanik s oprávněním k uvolnění do provozu.</p>'}</div>`}
function prepNote(acId){const n=prepsOf(acId).length;return n?`<div class="warnline caution" style="margin:0"><b>Připraveno k uvolnění: ${n}</b> – čeká na podpis osvědčujícího personálu (záložka Uvolnění).</div>`:''}
// releases signed after the last flight's on-block: the next crew should see them before departure
function sinceLastFlight(ac){const l=ac.lastLeg;const cut=l&&l.signed?l.signed.at:'';
  const out=S.crs.filter(c=>c.acId===ac.acId&&(c.at>=cut||(l&&c.legId===l.legId))).map(c=>({t:'CRS '+crsTitle(c)+(c.wo?' (WO '+c.wo+')':''),name:c.name,at:c.at}));
  ac.defects.filter(d=>d.rect&&(d.rect.at>=cut||(l&&d.rect.atLeg===l.legId))).forEach(d=>out.push({t:'odstranění závady '+d.no+' – '+d.text,name:d.rect.name,at:d.rect.at}));
  return out.sort((a,b)=>a.at<b.at?-1:1)}
function openCrsDetail(id){
  const [k,x]=String(id).split('|');
  if(k==='rect'){openDefectDetail(x);return}
  if(k==='ground'){const g=S.grounds.find(y=>y.ev===x);if(!g)return;const ac=S.ac[g.acId];
    const rel=S.crs.filter(c=>c.acId===g.acId&&c.at>g.at).sort((a,b)=>a.at<b.at?-1:1)[0];
    openSheet('Uzemnění – '+(ac?ac.reg:''),`<dl class="kvgrid"><dt>Důvod</dt><dd>${esc(g.reason)}</dd><dt>WO</dt><dd class="mono">${esc(g.wo||'–')}</dd><dt>Uzemnil</dt><dd>${esc(g.name)} · ${fmtTs(g.at)}</dd>
      <dt>Ukončeno</dt><dd>${rel?`CRS ${esc(crsTitle(rel))} · ${esc(rel.name)} · ${fmtTs(rel.at)}`:'<b style="color:var(--warn)">Stále uzemněno – čeká na CRS</b>'}</dd></dl>`,{focus:false});return}
  const c=S.crs.find(y=>y.crsId===x);if(!c)return;const ac=S.ac[c.acId];const L=c.legId&&S.legs[c.legId];const signer=S.users[c.id];
  openSheet('Uvolnění do provozu – '+(ac?ac.reg:''),`<p class="txt"><b>${esc(crsTitle(c))}</b></p>
    <dl class="kvgrid"><dt>WO / workpack</dt><dd class="mono">${esc(c.wo||'–')}</dd>
    <dt>Přiřazeno k letu</dt><dd>${L?`<button type="button" class="linkbtn" style="display:inline;min-height:0;padding:0" data-act="leg-detail" data-id="${esc(L.legId)}">po letu ${esc(L.page)}/${L.idx} · ${fmtDate(L.date)} · ${esc(L.from)} → ${esc(L.to)}</button>`:'nepřiřazeno'}</dd>
    <dt>TTAF / cykly</dt><dd class="mono">${c.acAir!=null?hm(c.acAir):'–'} · ${esc(c.acCyc??'–')}</dd>
    <dt>Organizace Part-145</dt><dd class="mono">${esc(c.org||'–')}</dd>
    ${c.photos&&c.photos.length?`<dt>Foto CRS</dt><dd>${phThumbs(c.photos)}</dd>`:''}
    <dt>Podepsal</dt><dd>${esc(c.name)} · licence <span class="mono">${esc(c.licence||'–')}</span>${signer&&signer.crsAuth?'':''}</dd>
    <dt>Čas podpisu</dt><dd class="mono">${fmtTs(c.at)}</dd>
    ${c.prepBy?`<dt>Připravil</dt><dd>${esc(c.prepBy)}</dd>`:''}
    <dt>Zařízení</dt><dd class="mono muted">${esc(c.dev||'')}</dd></dl>
    <div class="statement">Údržba byla provedena v rozsahu uvedeného workpacku. ${CRS_TEXT}</div>${delLink('crs:'+c.crsId,'Smazat toto CRS')}`,{focus:false});
}
function openPrepDrop(id){const x=S.preps[id];const u=me();if(!x||!canDropPrep(u,x))return;
  openSheet('Zrušit přípravu uvolnění',`<p><b>${esc(prepTitle(x))}</b></p>${F.text('f-reason','Důvod (nepovinné)','')}`,{submit:'Zrušit přípravu',sign:true,onSubmit:async()=>{await checkPin();emit([['crs.prep.drop',{prepId:id,acId:x.acId,reason:v('f-reason')}]]);closeSheet();toast('Příprava zrušena')}})}
function openDefectDetail(id){
  const d=S.defects[id];if(!d)return;
  const R=d.rect,D=d.deferral;
  openSheet('Závada '+d.no,`<p class="txt">${esc(d.text)}</p>
    ${R?`<div><p class="label">Odstranění a CRS</p><dl class="kvgrid"><dt>Opatření</dt><dd>${esc(R.action)}</dd>${R.photos&&R.photos.length?`<dt>Foto CRS</dt><dd>${phThumbs(R.photos)}</dd>`:''}<dt>ATA / WO</dt><dd class="mono">${esc(R.ata||'–')} · ${esc(R.wo||'–')}</dd><dt>TTAF / cykly</dt><dd class="mono">${R.acAir!=null?hm(R.acAir):'–'} · ${esc(R.acCyc??'–')}</dd><dt>CRS podepsal</dt><dd>${esc(R.name)} · licence <span class="mono">${esc(R.licence||'–')}</span> · ${fmtTs(R.at)}</dd><dt>Přiřazeno k letu</dt><dd>${(()=>{const L=R.atLeg&&S.legs[R.atLeg];return L?`<button type="button" class="linkbtn" style="display:inline;min-height:0;padding:0" data-act="leg-detail" data-id="${esc(L.legId)}">po letu ${esc(L.page)}/${L.idx} · ${fmtDate(L.date)} · ${esc(L.from)} → ${esc(L.to)}</button>`:'nepřiřazeno'})()}</dd>${R.prepBy?`<dt>Připravil</dt><dd>${esc(R.prepBy)}</dd>`:''}</dl><div class="statement">${CRS_TEXT}</div></div>`:''}
    ${D?`<div><p class="label">Odklad</p><dl class="kvgrid"><dt>MEL</dt><dd class="mono">${esc(D.melItem||'–')} · kat. ${esc(D.cat)}</dd><dt>Platí do</dt><dd>${fmtDate(D.due)}</dd><dt>Odložil</dt><dd>${esc(D.name)} · ${fmtTs(D.at)}</dd></dl></div>`:''}
    <p class="label">Historie</p><ul>${d.trail.map(t=>`<li><b>${esc(t.t)}</b> – ${esc(t.name)}, ${fmtTs(t.at)} <span class="mono muted">${esc(t.dev)}</span></li>`).join('')}</ul>
    ${d.rect?delLink('ev:'+d.rect.ev,'Smazat jen odstranění (závada se znovu otevře)'):''}${d.deferral?delLink('ev:'+d.deferral.ev,'Smazat jen odklad'):''}${delLink('def:'+id,'Smazat celou závadu')}`,{focus:false});
}

/* --- CRS, ground, daily --- */
const CRS_KIND={SCHED:'Pravidelná prohlídka',WP:'Plánovaná údržba',UNSCHED:'Neplánovaná údržba'};
function crsTitle(c){return c.scope||(c.kind&&CRS_KIND[c.kind])||'Údržba dle workpacku'}
function crsOf(l){return S.crs.filter(c=>c.legId&&c.legId===l.legId)}
function rectOf(l){return Object.values(S.defects).filter(d=>d.rect&&d.rect.atLeg&&d.rect.atLeg===l.legId)}
// choose the flight after which a release / ground defect is written – the ATL page the crew sees (default: the last flight)
function legPick(id,ac,sel,label){const flown=ac.legs.filter(l=>l.state==='closed'&&!l.void).slice(-12).reverse();if(sel&&!flown.some(l=>l.legId===sel)&&S.legs[sel])flown.push(S.legs[sel]);
  return `<label class="fld full"><span>${label}</span><select id="${id}">${flown.map(l=>`<option value="${esc(l.legId)}" ${l.legId===sel?'selected':''}>po letu ${esc(l.page)}/${l.idx} · ${fmtDate(l.date)} · ${esc(l.from)} → ${esc(l.to)} · on-block ${esc(l.in||'–')}Z</option>`).join('')}<option value="" ${sel?'':'selected'}>nepřiřazovat k letu</option></select></label>`}
function openCrs(legId,prepId){
  const pr=prepId&&S.preps[prepId];if(pr)legId=pr.legId;
  const L=legId&&S.legs[legId];const ac=S.ac[pr?pr.acId:L?L.acId:UI.acId];const u=me();const auth=can.crs(u);if(!auth&&(pr||!can.prepCrs(u)))return;
  const tAir=L?L.ttaf:ac.air,tCyc=L?L.tcyc:ac.cyc;const last=[...S.crs].reverse().find(c=>c.licence&&c.id===u.id);
  const pv=(k,d)=>pr&&pr[k]!=null?pr[k]:d;phStart(pr&&pr.photos);
  // the release belongs to a flight's ATL page so the crew sees it – by default after the last flight
  const selLeg=pr?(pr.legId||''):(L?L.legId:(ac.lastLeg?ac.lastLeg.legId:''));
  const legSel=legPick('f-crsleg',ac,selLeg,'Přiřadit k letu');
  const openD=ac.open||(ac.defects||[]).filter(d=>d.status==='open');
  openSheet((auth?'Uvolnění do provozu – ':'Příprava uvolnění – ')+ac.reg,`${auth?'':'<div class="warnline info">Podepsat CRS může jen osvědčující personál s oprávněním. Připravené uvolnění uvidí v záložce Uvolnění, zkontroluje a podepíše.</div>'}${pr?`<div class="warnline info">Připravil ${esc(pr.who.name)} · ${fmtTs(pr.at)} – zkontrolujte a podepište.</div>`:''}${L?`<div class="warnline info">Po letu <b class="mono">${esc(L.from)} → ${esc(L.to)}</b> · ${fmtDate(L.date)} · stránka ${esc(L.page)}/${L.idx} · on-block ${esc(L.in)}Z</div>`:''}
    ${openD.length?`<div class="warnline warn wrap"><b>Na letadle ${openD.length===1?'je otevřená závada':'jsou otevřené závady'}.</b> Závadu uzavře jen její odstranění (CRS k závadě) – obecné CRS ji neuzavře a dál by svítila.</div>
      <div class="list crs-defs">${openD.map(d=>`<div class="line-item"><span class="ann warn">${esc(d.no)}</span><span class="crs-dt">${esc(d.text)}</span><button type="button" class="btn sm primary" data-act="rectify-form" data-id="${esc(d.defId)}">Odstranit závadu</button></div>`).join('')}</div>
      ${F.check('f-crsnodef','Toto CRS se otevřených závad netýká (jiná údržba) – závady zůstanou otevřené',false)}`:''}
    <div class="fgrid wide">${legSel}</div>
    <div class="fgrid">${F.text('f-wo','Číslo WO / workpacku',pv('wo',''),{attrs:'autocapitalize="characters" placeholder="např. WO-2026-0142"'})}</div>
    <div class="fgrid wide">${F.text('f-scope','Krátké označení (nepovinné)',pv('scope',''),{attrs:'placeholder="např. 50 FH + výměna kola NLG"'})}</div>
    <div class="airchips">${(S.cfg.crsQuick||[]).map(q=>`<button type="button" class="chip" data-act="crs-quick" data-id="${esc(q)}">${esc(q)}</button>`).join('')}</div>
    ${phField()}
    <div class="fgrid">${F.text('f-air','TTAF',hm(pv('acAir',tAir)).replace(/\u2009/g,''),{attrs:'inputmode="numeric"'})}${F.text('f-cyc','Cykly',String(pv('acCyc',tCyc)),{attrs:'inputmode="numeric"'})}
    ${F.text('f-org','Organizace Part-145',pv('org',last?last.org:''),{attrs:'placeholder="CZ.145.xxxx"'})}${auth?F.text('f-lic','Číslo licence / oprávnění',u.licence||''):''}</div>
    ${auth?`<div class="statement">Údržba byla provedena v rozsahu uvedeného workpacku. Jednotlivé úkoly, dílčí podpisy a použité podklady jsou ve workpacku. ${CRS_TEXT}</div>${F.check('f-stmt','Potvrzuji prohlášení o uvolnění do provozu',false)}`:''}`,{submit:auth?'Podepsat CRS':'Připravit k podpisu',sign:true,onSubmit:async()=>{
    if(openD.length&&!chk('f-crsnodef'))fail('Na letadle jsou otevřené závady. Odstraňte je tlačítkem Odstranit závadu, nebo potvrďte, že se toto CRS jich netýká.');
    const wo=v('f-wo').toUpperCase();if(wo.length<2)fail('Doplňte číslo WO / workpacku – rozsah práce je v něm.');
    const air=parseDur(v('f-air'));if(air==null)fail('TTAF zadejte jako hodiny:minuty.');
    if(UI.phBusy)fail('Počkejte, foto se ještě zpracovává.');const ph=phMeta();
    const LL=v('f-crsleg')?S.legs[v('f-crsleg')]:null;
    const base=Object.assign({acId:ac.acId,legId:LL?LL.legId:null,page:LL?LL.page:null,wo,scope:v('f-scope'),org:v('f-org'),acAir:air,acCyc:parseInt(v('f-cyc'),10)||0},ph.length?{photos:ph}:{});
    if(!auth){await checkPin();emit([['crs.prep',Object.assign({prepId:rid('prep'),kind:'crs'},base)]]);phCommit();UI.tab='crs';closeSheet();toast('Uvolnění připraveno – čeká na podpis osvědčujícího personálu');return}
    if(!v('f-lic'))fail('Vyplňte číslo licence.');if(!chk('f-stmt'))fail('Potvrďte prohlášení CRS.');
    if(pr&&(pr.used||pr.dropped))fail('Tato příprava už byla podepsaná nebo zrušená.');
    await checkPin();emit([['crs.issue',Object.assign({crsId:rid('crs')},base,{licence:v('f-lic')},pr?{prepId:pr.prepId,prepBy:pr.who.name}:{})]]);phCommit();UI.tab='crs';closeSheet();toast('CRS podepsáno');
  }});
}
function openGround(){
  const ac=S.ac[UI.acId];
  openSheet('Uzemnit '+ac.reg,`<div class="warnline warn">Letadlo bude vedeno jako neprovozuschopné, dokud mechanik nevydá CRS.</div>${F.area('f-reason','Důvod','','např. plánovaná 600 FH inspekce, AOG – čeká na díl')}${F.text('f-wo','Číslo WO (nepovinné)','')}`,{submit:'Podepsat uzemnění',sign:true,onSubmit:async()=>{
    const reason=v('f-reason');if(reason.length<4)fail('Napište důvod.');await checkPin();emit([['ac.ground',{acId:ac.acId,reason,wo:v('f-wo')}]]);closeSheet();toast(ac.reg+' uzemněno');
  }});
}
function openDaily(){
  const ac=S.ac[UI.acId];const u=me();
  openSheet('Prohlídka – '+ac.reg,`<div class="fgrid">${F.date('f-date','Datum (UTC)',todayISO())}${F.sel('f-kind','Druh',Object.entries(DAILY),has(u,'mech')?'DAILY':'PRE')}</div>
    <fieldset><legend class="label">Měření (nepovinné)</legend><div class="fgrid">
    ${F.text('f-tn','Pneu příďová (psi)','',{attrs:'inputmode="numeric"'})}${F.text('f-tl','Pneu hlavní L (psi)','',{attrs:'inputmode="numeric"'})}${F.text('f-tr','Pneu hlavní P (psi)','',{attrs:'inputmode="numeric"'})}
</div>${oilFields('f-oil','','')}
    ${F.check('f-brk','Indikátory opotřebení brzd v limitu',false)}</fieldset>
    ${F.area('f-notes','Poznámka','','')}`,{submit:'Podepsat prohlídku',sign:true,onSubmit:async()=>{
    const date=parseDate(v('f-date'));if(!date)fail('Datum musí být ve tvaru dd/mm/rrrr.');
    const ty=[v('f-tn'),v('f-tl'),v('f-tr')];
    const po=parseOil(oilJoin(v('f-oill'),v('f-oilr')));
    await checkPin();emit([['daily.sign',{acId:ac.acId,date,kind:v('f-kind'),tyres:ty.some(Boolean)?ty.map(x=>x||'–').join('/'):'',oil:'',brakes:chk('f-brk'),notes:v('f-notes')}]].concat(po?[['oil.add',{svcId:rid('oil'),acId:ac.acId,date,time:nowHM(),l:po.l,r:po.r,note:'při '+(DAILY[v('f-kind')]||'prohlídce')}]]:[]));closeSheet();toast('Prohlídka podepsána');
  }});
}

/* --- ground inspection by maintenance (before / after flight) – made for a phone while walking round the aircraft ---
   One record (daily.sign, kind SVC_PRE / SVC_POST, insId) with the checklist, measurements and notes; added oil also as oil.add,
   so the next crew gets it prefilled as before. A shortfall flagged for CAMO stays open until CAMO marks it solved (svc.resolve). */
const SVC_ITEMS=[
  {k:'ext_clean',t:'Čištění exteriéru',s:'Okna, křídla, klapky'},
  {k:'ext_check',t:'Vnější kontrola stavu',s:'Drak, podvozek, světla'},
  {k:'int_clean',t:'Kontrola a úklid interiéru',s:'Kokpit, kabina'},
  {k:'toilet',t:'Toilet service',s:'Vyprázdnění a naplnění'},
  {k:'supplies',t:'Doplnění potřeb',s:'Propisky, bloky s dokumenty, vesty, olej v cargu, nářadí'},
  {k:'covers',t:{SVC_PRE:'Krytky a zátky sejmuty',SVC_POST:'Krytky a zátky nasazeny'},s:'Pitot, statiky, motory'},
  {k:'fod',t:'Okolí letadla',s:'Bez FOD, podložky pod koly'},
  {k:'docs',t:'Dokumenty a vybavení na palubě',s:'Osvědčení, lékárnička, hasicí přístroj',only:'SVC_PRE'}];
const SVC_MEAS=[['tn','Pneu příďová','mm'],['tl','Pneu hlavní L','mm'],['tr','Pneu hlavní P','mm'],['bl','Brzda L','mm'],['br','Brzda P','mm'],['o2','Kyslík','psi']];
function svcItems(kind){return SVC_ITEMS.filter(i=>!i.only||i.only===kind)}
function svcItemTitle(k,kind){const i=SVC_ITEMS.find(x=>x.k===k);if(!i)return k;return typeof i.t==='string'?i.t:(i.t[kind]||i.t.SVC_PRE)}
function svcOpenFlags(r){return Object.entries(r.items||{}).filter(([k,x])=>x&&x.flag&&!S.svcRes[r.insId+'|'+k]).map(([k,x])=>({k,note:x.note||'',r}))}
function svcFlagTxt(p){const n=Object.values(p.items||{}).filter(x=>x&&x.flag).length;return n?` · nedostatky: ${n}`:''}
// An inspection in progress is saved on every change, one draft per user (another mechanic on the same iPad
// does not overwrite it). It survives going back to the log, a reload, the app being closed and logging out and in.
// Kept for INSP_KEEP after the last change.
const INSP_KEEP=24*3600e3;
function inspAll(){const m=store.get('etl.inspd',null);if(m&&typeof m==='object')return m;
  const old=store.get('etl.insp',null);const o={};if(old&&old.uid)o[old.uid]=Object.assign({saved:Date.now()},old);return o}
function inspDraft(u){
  if(!u)return null;const uid=u.userId||u.id;
  if(UI.insp&&UI.insp.uid===uid)return S.ac[UI.insp.acId]?UI.insp:null;
  const m=inspAll();let d=m[uid]||null;
  if(d&&Date.now()-(d.saved||0)>INSP_KEEP){delete m[uid];store.set('etl.inspd',m);d=null}
  UI.insp=d;return d&&S.ac[d.acId]?d:null}
function inspSave(){
  const m=inspAll();const d=UI.insp;
  if(d){d.saved=Date.now();m[d.uid]=d}else{const u=me();if(u)delete m[u.userId||u.id]}
  store.set('etl.inspd',m);if(store.get('etl.insp',null))store.set('etl.insp',null);
  const el=document.getElementById('insp-saved');if(el&&d)el.textContent=inspSavedTxt(d)}
function inspDrop(){const u=me();const m=inspAll();if(u)delete m[u.userId||u.id];UI.insp=null;store.set('etl.inspd',m)}
function inspSavedTxt(d){return 'Průběžně ukládáno · '+new Date(d.saved||Date.now()).toISOString().slice(11,16)+'Z'}
function inspNew(acId,kind){const u=me();UI.insp={uid:u.userId||u.id,acId,kind,date:todayISO(),items:{},meas:{},oilL:'',oilR:'',notes:'',open:{},started:Date.now()};inspSave();render();window.scrollTo(0,0)}
function inspCount(d){const items=svcItems(d.kind);return [items.filter(i=>(d.items[i.k]||{}).done).length,items.length]}
// banner while the inspection is put aside (mechanic went back to the log)
function inspAwayNote(u){
  const d=inspDraft(u);if(!d||!d.away)return '';const ac=S.ac[d.acId];const [n,all]=inspCount(d);
  const t=new Date(d.saved||Date.now()).toISOString().slice(11,16);
  return `<div class="warnline info insp-away"><span><b>Rozdělaná prohlídka</b> – ${esc(ac.reg)} · ${esc(SVC_KIND[d.kind])} · ${n}/${all} provedeno <span class="muted">· uloženo ${t}Z</span></span><span class="chips"><button type="button" class="btn sm primary" data-act="insp-resume">Pokračovat v prohlídce</button><button type="button" class="btn sm" data-act="insp-discard">Zahodit</button></span></div>`}
function openInspDiscard(){
  const d=UI.insp;if(!d)return;const [n,all]=inspCount(d);
  openSheet('Zahodit rozdělanou prohlídku?',`<p class="txt">${esc(S.ac[d.acId].reg)} · ${esc(SVC_KIND[d.kind])} · ${n}/${all} provedeno. Zapsané údaje se smažou a prohlídka se nepodepíše.</p>`,{submit:'Zahodit prohlídku',onSubmit:async()=>{
    inspDrop();closeSheet();render();window.scrollTo(0,0);toast('Prohlídka zahozena')}});
}
function openInspStart(){
  const ac=S.ac[UI.acId];if(!ac)return;
  {const d=inspDraft(me());if(d){d.away=false;inspSave();UI.acId=d.acId;render();window.scrollTo(0,0);toast('Pokračujete v rozdělané prohlídce');return}}
  openSheet('Provést prohlídku – '+ac.reg,`<div class="insp-kinds">
      <button type="button" class="btn big primary" data-act="insp-kind" data-id="SVC_PRE">Před letem</button>
      <button type="button" class="btn big primary" data-act="insp-kind" data-id="SVC_POST">Po letu</button></div>
    <div class="links"><button type="button" class="linkbtn" data-act="insp-oil">Jen doplnění oleje</button><button type="button" class="linkbtn" data-act="insp-daily">Denní / jiná prohlídka</button></div>`,{focus:false});
}
function viewInsp(d,ac,u){
  const items=svcItems(d.kind);const it=k=>d.items[k]||{};
  const done=items.filter(i=>it(i.k).done).length,flags=items.filter(i=>it(i.k).flag).length;
  const defs=ac.open.concat(ac.deferred);
  const num=(id,label,val,unit,mode)=>`<label class="fld"><span>${label}${unit?` <small class="lim">${unit}</small>`:''}</span><input type="text" id="${id}" data-in="${id}" value="${esc(val||'')}" inputmode="${mode||'decimal'}" autocomplete="off"></label>`;
  return `<div class="insp" data-keep>
    <div class="chips"><button type="button" class="btn" data-act="insp-away">‹ Deník</button><span class="ann ${ac.status}">${esc(ac.reg)} · ${STATUS_LABEL[ac.status]}</span></div>
    <div><p class="label">${esc(ac.reg)} · ${esc(u.name)}</p><h1>${esc(SVC_KIND[d.kind])}</h1></div>
    <div class="seg">${Object.entries(SVC_KIND).map(([k,t])=>`<button type="button" class="${d.kind===k?'on':''}" data-act="insp-switch" data-id="${k}">${k==='SVC_PRE'?'Před letem':'Po letu'}</button>`).join('')}</div>
    <div class="fgrid"><label class="fld"><span>Datum (UTC)</span><input type="text" id="insp-date" data-in="date" value="${esc(fmtDate(d.date))}" inputmode="numeric" autocomplete="off"></label></div>
    <section class="panel insp-defs"><div class="row"><p class="label">Otevřené závady${defs.length?` (${defs.length})`:''}</p><button type="button" class="btn sm" data-act="insp-defect" data-id="">${ICON.alert}Zapsat závadu do ATL</button></div>
      ${defs.length?`<div class="list">${defs.map(x=>`<button type="button" class="line-item tap" data-act="defect-detail" data-id="${esc(x.defId)}"><span class="ann ${x.status==='open'?'warn':'caution'}">${x.status==='open'?'Otevřená':'Odložená'}</span><span><b class="mono">${esc(x.no)}</b> ${esc(x.text)}</span>${x.deferral?`<span class="muted">MEL ${esc(x.deferral.melItem)} · do ${fmtDate(x.deferral.due)}</span>`:''}</button>`).join('')}</div>`:'<p class="muted">Bez otevřených závad.</p>'}</section>
    <section class="panel"><p class="label">Olej doplněn (litry)</p><div class="fgrid insp-num">${num('insp-oill','Motor L',d.oilL)}${num('insp-oilr','Motor P',d.oilR)}</div>
      <p class="label">Měření</p><div class="fgrid insp-num">${SVC_MEAS.map(([k,t,un])=>num('insp-m-'+k,t,d.meas[k],un,k==='o2'?'numeric':'decimal')).join('')}</div></section>
    <section class="insp-list">${items.map(i=>{const x=it(i.k);const showN=x.flag||x.note||d.open[i.k];return `<div class="insp-item ${x.done?'done':''} ${x.flag?'flag':''}">
      <button type="button" class="insp-main" data-act="insp-done" data-id="${i.k}" aria-pressed="${!!x.done}"><span class="insp-box">${x.done?ICON.check:''}</span><span class="insp-t"><b>${esc(svcItemTitle(i.k,d.kind))}</b><small>${esc(i.s)}</small></span></button>
      <div class="insp-acts"><button type="button" class="btn sm" data-act="insp-note" data-id="${i.k}">Poznámka</button><button type="button" class="btn sm ${x.flag?'warnbtn on':''}" data-act="insp-flag" data-id="${i.k}" aria-pressed="${!!x.flag}">⚠ Nedostatek</button><button type="button" class="btn sm" data-act="insp-defect" data-id="${i.k}">Závada do ATL</button></div>
      ${showN?`<textarea id="insp-n-${i.k}" data-in="note:${i.k}" rows="2" placeholder="${x.flag?'Co je potřeba řešit (upozornění pro CAMO)':'Poznámka'}">${esc(x.note||'')}</textarea>`:''}</div>`}).join('')}</section>
    <label class="fld"><span>Poznámka k prohlídce</span><textarea id="insp-notes" data-in="notes" rows="2">${esc(d.notes||'')}</textarea></label>
    <div class="insp-bar"><span><b>${done}/${items.length}</b> provedeno${flags?` · <b class="warn-t">nedostatky: ${flags}</b>`:''}</span><button type="button" class="btn primary" data-act="insp-sign">Podepsat prohlídku</button></div>
    <div class="insp-foot"><span class="muted" id="insp-saved">${esc(inspSavedTxt(d))}</span><button type="button" class="linkbtn" data-act="insp-discard">Zahodit prohlídku</button></div>
  </div>`;
}
function inspInput(t){
  const d=UI.insp;if(!d)return;const k=t.dataset.in,v=t.value;
  if(k==='date')d.date=v;else if(k==='notes')d.notes=v;else if(k==='insp-oill')d.oilL=v;else if(k==='insp-oilr')d.oilR=v;
  else if(k.startsWith('insp-m-'))d.meas[k.slice(7)]=v;else if(k.startsWith('note:')){const ik=k.slice(5);(d.items[ik]=d.items[ik]||{}).note=v}
  clearTimeout(inspInput.t);inspInput.t=setTimeout(()=>{inspInput.t=null;inspSave()},400);
}
function inspAct(a,id){
  const d=UI.insp;if(!d)return;const x=()=>d.items[id]=d.items[id]||{};
  if(a==='insp-done'){x().done=!x().done}
  else if(a==='insp-flag'){x().flag=!x().flag;if(x().flag)d.open[id]=true;setTimeout(()=>{const n=document.getElementById('insp-n-'+id);if(n&&x().flag)n.focus()},40)}
  else if(a==='insp-note'){d.open[id]=!d.open[id]||!!x().note||!!x().flag;setTimeout(()=>{const n=document.getElementById('insp-n-'+id);if(n)n.focus()},40)}
  else if(a==='insp-switch'){d.kind=id}
  inspSave();render();
}
function inspSign(){
  const d=UI.insp;const ac=S.ac[d.acId];const items=svcItems(d.kind);
  const date=/^\d{4}-\d\d-\d\d$/.test(d.date)?d.date:parseDate(d.date);
  const flagged=items.filter(i=>(d.items[i.k]||{}).flag);const notDone=items.filter(i=>!(d.items[i.k]||{}).done);
  const meas={};for(const [k,t,un] of SVC_MEAS){const v=String(d.meas[k]||'').replace(',','.').trim();if(v==='')continue;if(!/^\d+(\.\d+)?$/.test(v)){toast(t+': zadejte číslo ('+un+').');return}const n=+v;if(un==='mm'&&n>60||un==='psi'&&n>3000){toast(t+': hodnota '+v+' '+un+' je mimo rozsah.');return}meas[k]=n}
  const err=!date?'Datum musí být ve tvaru dd/mm/rrrr.':flagged.find(i=>!String((d.items[i.k]||{}).note||'').trim())?'U nedostatku napište, co je potřeba řešit.':'';
  if(err){toast(err);if(flagged.length){const f=flagged.find(i=>!String((d.items[i.k]||{}).note||'').trim());if(f){d.open[f.k]=true;render();const n=document.getElementById('insp-n-'+f.k);if(n){n.scrollIntoView({block:'center'});n.focus()}}}return}
  let oil=null;try{oil=parseOil(oilJoin(d.oilL,d.oilR))}catch(e){toast(e.message||String(e));return}
  const out={};for(const i of items){const x=d.items[i.k]||{};out[i.k]={done:!!x.done,flag:!!x.flag,note:String(x.note||'').trim()}}
  const mt=Object.entries(meas).map(([k,v])=>{const m=SVC_MEAS.find(z=>z[0]===k);return `${m[1]} ${v} ${m[2]}`}).join(' · ');
  openSheet('Podpis prohlídky – '+ac.reg,`<dl class="kvgrid"><dt>Prohlídka</dt><dd>${esc(SVC_KIND[d.kind])} · ${fmtDate(date)}</dd>
      <dt>Provedeno</dt><dd>${items.length-notDone.length}/${items.length}${notDone.length?` <span class="muted">(neprovedeno: ${notDone.map(i=>esc(svcItemTitle(i.k,d.kind))).join(', ')})</span>`:''}</dd>
      ${oil?`<dt>Olej</dt><dd>L ${oil.l} l · P ${oil.r} l <span class="muted">– předvyplní se další posádce</span></dd>`:''}
      ${mt?`<dt>Měření</dt><dd>${esc(mt)}</dd>`:''}
      ${flagged.length?`<dt>Nedostatky pro CAMO</dt><dd>${flagged.map(i=>`<div><b>${esc(svcItemTitle(i.k,d.kind))}</b> – ${esc(out[i.k].note)}</div>`).join('')}</dd>`:''}</dl>`,{submit:'Podepsat prohlídku',sign:true,onSubmit:async()=>{
    await checkPin();const insId=rid('ins');
    emit([['daily.sign',{insId,acId:ac.acId,date,kind:d.kind,time:nowHM(),items:out,meas,tyres:'',oil:oil?`${oil.l} / ${oil.r}`:'',brakes:false,notes:String(d.notes||'').trim()}]].concat(oil?[['oil.add',{svcId:rid('oil'),acId:ac.acId,date,time:nowHM(),l:oil.l,r:oil.r,note:d.kind==='SVC_PRE'?'při prohlídce před letem':'při prohlídce po letu'}]]:[]));
    inspDrop();closeSheet();render();window.scrollTo(0,0);toast(flagged.length?'Prohlídka podepsána – nedostatky vidí CAMO':'Prohlídka podepsána');
  }});
}
// latest maintenance inspections of the aircraft (Releases tab) – CAMO sees them at once, also before any flight
function svcPanel(ac){
  const list=Object.values(S.svc).filter(r=>r.acId===ac.acId).sort((a,b)=>a.at<b.at?1:-1).slice(0,10);if(!list.length)return '';
  return `<div class="panel"><p class="label">Prohlídky údržby</p><div class="list">${list.map(r=>{const it=Object.values(r.items||{});const nf=svcOpenFlags(r).length;
    return `<div class="line-item tap" data-act="svc-detail" data-id="${esc(r.insId)}" role="button" tabindex="0"><span class="ann ${nf?'caution':'ok'}">${esc(DLAB(r.kind))}</span><span>${fmtDate(r.date)} ${esc(r.time||'')}Z · ${esc(r.name)}</span><span class="muted">${it.filter(x=>x.done).length}/${it.length} provedeno${nf?` · nedostatky: ${nf}`:''}${r.oil?` · olej ${esc(r.oil)} l`:''}</span></div>`}).join('')}</div></div>`;
}
function svcFlagsNote(acId,u){
  const list=Object.values(S.svc).filter(r=>r.acId===acId).flatMap(svcOpenFlags);if(!list.length)return '';
  return `<div class="warnline caution insp-flags"><b>Nedostatky z prohlídek (${list.length})</b>${list.map(f=>`<div class="item"><span><b>${esc(svcItemTitle(f.k,f.r.kind))}</b> – ${esc(f.note)} <span class="muted">· ${esc(DLAB(f.r.kind))} ${fmtDate(f.r.date)} · ${esc(f.r.name)}</span></span>${can.svcResolve(u)?`<button type="button" class="btn sm" data-act="svc-resolve" data-id="${esc(f.r.insId)}|${esc(f.k)}">Vyřešeno</button>`:''}</div>`).join('')}</div>`;
}
function openSvcResolve(id){
  const [insId,key]=id.split('|');const r=S.svc[insId];if(!r)return;const x=(r.items||{})[key]||{};
  openSheet('Nedostatek vyřešen – '+svcItemTitle(key,r.kind),`<p class="txt">${esc(x.note||'')}</p><p class="muted">${esc(DLAB(r.kind))} ${fmtDate(r.date)} · ${esc(r.name)}</p>${F.area('f-note','Jak bylo vyřešeno (nepovinné)','','')}`,{submit:'Podepsat',sign:true,onSubmit:async()=>{
    await checkPin();emit([['svc.resolve',{insId,key,note:v('f-note')}]]);closeSheet();toast('Nedostatek označen jako vyřešený');}});
}
function openSvcDetail(insId){
  const r=S.svc[insId];if(!r)return;const items=svcItems(r.kind);
  openSheet(DLAB(r.kind)+' – '+((S.ac[r.acId]||{}).reg||''),`<dl class="kvgrid"><dt>Provedl</dt><dd>${esc(r.name)} · ${fmtTs(r.at)}</dd>
      ${r.oil?`<dt>Olej doplněn</dt><dd>L / P ${esc(r.oil)} l</dd>`:''}
      ${Object.keys(r.meas||{}).length?`<dt>Měření</dt><dd>${SVC_MEAS.filter(m=>r.meas[m[0]]!=null).map(m=>`${m[1]} <b class="mono">${r.meas[m[0]]}</b> ${m[2]}`).join(' · ')}</dd>`:''}
      ${r.notes?`<dt>Poznámka</dt><dd>${esc(r.notes)}</dd>`:''}</dl>
    <div class="list">${items.map(i=>{const x=(r.items||{})[i.k]||{};const res=S.svcRes[insId+'|'+i.k];return `<div class="line-item"><span class="ann ${x.flag?(res?'ok':'caution'):x.done?'ok':'mute'}">${x.flag?(res?'vyřešeno':'nedostatek'):x.done?'provedeno':'neprovedeno'}</span><span><b>${esc(svcItemTitle(i.k,r.kind))}</b>${x.note?' – '+esc(x.note):''}</span>${res?`<span class="muted">${esc(res.name)} ${fmtTs(res.at)}${res.note?' – '+esc(res.note):''}</span>`:''}</div>`}).join('')}</div>`,{focus:false});
}

function openOfpRules(){
  const rules=(S.cfg.ofpRules||[]).filter(r=>r&&OFP_FL[r.k]);const rows=rules.concat(Array(4).fill({k:'',type:'',def:'',max:''}));
  const types=[...new Set(S.acList.map(a=>a.type).filter(Boolean))];
  openSheet('OFP – předvyplnění a limity',`<p class="muted">Pro každé pole můžete nastavit hodnotu, která se v OFP předvyplní, a maximum, nad kterým OFP pole zvýrazní a upozorní při uzavření. Pravidlo pro konkrétní typ má přednost před pravidlem pro všechny. Řádek s prázdným polem se smaže; další řádky přibudou po uložení.</p>
    <div class="scroll-x"><table class="plain rules"><thead><tr><th>Pole</th><th>Typ letadla</th><th>Předvyplnit</th><th>Max</th></tr></thead><tbody>${rows.map((r,i)=>`<tr>
      <td><select id="rk-${i}"><option value="">–</option>${OFP_FIELDS.map(f=>`<option value="${f[0]}" ${r.k===f[0]?'selected':''}>${esc(f[1])}</option>`).join('')}</select></td>
      <td><select id="rt-${i}"><option value="">všechny</option>${types.concat(r.type&&!types.includes(r.type)?[r.type]:[]).map(t=>`<option ${r.type===t?'selected':''}>${esc(t)}</option>`).join('')}</select></td>
      <td><input type="text" id="rd-${i}" value="${esc(r.def||'')}" style="max-width:110px"></td>
      <td><input type="text" id="rm-${i}" value="${esc(r.max||'')}" inputmode="numeric" style="max-width:110px"></td></tr>`).join('')}</tbody></table></div>`,{submit:'Uložit',sign:true,onSubmit:async()=>{
    const out=[];const seen=new Set();
    rows.forEach((_,i)=>{const k=v('rk-'+i);if(!k)return;const type=v('rt-'+i),def=v('rd-'+i),max=v('rm-'+i).replace(/[\s ]/g,'');
      if(seen.has(k+'|'+type))fail(`${OFP_FL[k][1]} (${type||'všechny'}) je v seznamu dvakrát.`);seen.add(k+'|'+type);
      if(max&&!OFP_FL[k][2])fail(`${OFP_FL[k][1]}: maximum jde nastavit jen u číselných polí.`);
      if(max&&num(max)==null)fail(`${OFP_FL[k][1]}: maximum musí být celé číslo.`);
      if(!def&&!max)fail(`${OFP_FL[k][1]}: vyplňte hodnotu nebo maximum, nebo pole nastavte na –.`);
      out.push({k,type,def,max})});
    await checkPin();emit([['cfg.set',{ofpRules:out}]]);closeSheet();toast('Pravidla OFP uložena');
  }});
}

/* --- setup guide: operator, aircraft with their starting state, users --- */
function setupState(){
  const acs=S.acList;const users=Object.values(S.users).filter(x=>x.active!==false);
  const op=!!S.cfgSet,ac=acs.length>0,live=ac&&acs.every(a=>a.isLive),ppl=users.length>1;
  return {op,ac,live,ppl,mech:users.some(x=>has(x,'mech')),done:op&&live&&ppl};
}
function firstPageLabel(a){return S.cfg.pageFmt==='date'?esc(String(a.reg).split('-').pop())+'-rrmmdd (podle data)':esc(a.startPage)}
function viewSetup(u){
  const st=setupState();const c=S.cfg;const acs=S.acList;
  const users=Object.values(S.users).filter(x=>x.active!==false).sort((a,b)=>a.name.localeCompare(b.name));
  const mark=d=>d?'<span class="ann ok">hotovo</span>':'<span class="ann caution">zbývá</span>';
  const step=(n,done,title,body,act)=>`<div class="panel"><div class="panel-head"><div><p class="label">Krok ${n} ${mark(done)}</p><h2>${title}</h2></div>${act||''}</div>${body}</div>`;
  const s1=step(1,st.op,'Provozovatel a provoz',st.op?`<dl class="kvgrid"><dt>Provozovatel</dt><dd>${esc(c.opName)}${c.aoc?' · '+esc(c.aoc):''}</dd>
      <dt>Domovské základny</dt><dd class="mono">${(c.bases||[]).map(esc).join(', ')}</dd>
      <dt>Doba služby</dt><dd>${esc(FTL_RULES[c.ftlRules]||c.ftlRules)}${c.omRef?' · '+esc(c.omRef):' · <span style="color:var(--caution)">chybí odkaz na OM</span>'}</dd>
      <dt>Číslování stránek</dt><dd>${esc(PAGE_FMT[c.pageFmt||'seq'])}</dd>
      <dt>Potvrdil</dt><dd>${esc(S.cfgSet.name)} · ${fmtTs(S.cfgSet.at)}</dd></dl>`
    :`<p class="muted">Název provozovatele, číslo AOC / CAMO, domovské základny, pravidla doby služby s odkazem na OM a způsob číslování stránek deníku. Platí pro všechna letadla a zařízení.</p>`,
    can.settings(u)?`<button class="btn ${st.op?'sm':'primary'}" data-act="settings-form">${st.op?'Upravit':'Vyplnit'}</button>`:'<span class="muted">Vyplní správce</span>');
  const acCard=a=>{const carried=a.defects.filter(d=>d.src==='paper');
    return `<div class="panel" style="margin:0"><div class="panel-head"><div><span class="ac-reg">${esc(a.reg)}</span> <span class="muted">${esc(a.type||'')}${a.msn?' · MSN '+esc(a.msn):''}</span></div>${a.isLive?'<span class="ann ok">v e-deníku</span>':'<span class="ann caution">nastavuje se</span>'}</div>
      <dl class="kvgrid"><dt>Přechod z papíru</dt><dd>${a.openDate?fmtDate(a.openDate):'–'} · poslední papírová str. <span class="mono">${esc(a.lastPaper||'–')}</span></dd>
      <dt>První e-stránka</dt><dd class="mono">${firstPageLabel(a)}</dd>
      <dt>TTAF / cykly při přechodu</dt><dd class="mono">${hm(a.openAir)} / ${esc(a.openCyc)}</dd>
      <dt>Převzaté závady</dt><dd>${carried.length?`<ul class="brief">${carried.map(d=>`<li class="${d.status==='open'?'b-warn':d.status==='deferred'?'b-caution':''}">${d.status==='deferred'?`<b>MEL ${esc(d.deferral.melItem)} kat. ${esc(d.deferral.cat)}, do ${fmtDate(d.deferral.due)}:</b> `:d.status==='open'?'<b>Otevřená:</b> ':''}${esc(d.text)}</li>`).join('')}</ul>`:'žádné'}</dd>
      ${a.isLive&&a.liveWho?`<dt>V e-deníku od</dt><dd>${fmtTs(a.liveWho.at)} · ${esc(a.liveWho.name)}</dd>`:''}</dl>
      ${a.isLive?'':`<div class="chips"><button class="btn sm" data-act="ac-form" data-id="${esc(a.acId)}">Upravit počáteční stav</button><button class="btn sm" data-act="carry-form" data-id="${esc(a.acId)}">${ICON.plus}Převzít závadu z papíru</button><button class="btn sm primary" data-act="golive-form" data-id="${esc(a.acId)}" ${st.op?'':'disabled'}>Potvrdit a uvést do e-deníku</button></div>${st.op?'':'<p class="muted" style="font-size:.86rem">Uvést do e-deníku jde až po potvrzení kroku 1.</p>'}`}</div>`};
  const s2=step(2,st.live,'Letadla a počáteční stav',`<p class="muted">U každého letadla opište z poslední podepsané stránky papírového deníku hodiny a cykly, číslo stránky a všechny otevřené a odložené závady. Posádky letadlo uvidí, až počáteční stav podepíšete.</p>
    ${acs.length?`<div class="grid-list">${acs.map(acCard).join('')}</div>`:''}`,`<button class="btn ${acs.length?'sm':'primary'}" data-act="ac-form">${ICON.plus}Přidat letadlo</button>`);
  const s3=step(3,st.ppl,'Posádky a mechanici',`<p class="muted">Každý pilot a mechanik má vlastní jméno a PIN, kterým podepisuje zápisy. ${st.mech?'':'<span style="color:var(--caution)">Zatím tu není mechanik s licencí – bez něj nejde vydat CRS.</span>'}</p>
    <div class="scroll-x"><table class="plain"><thead><tr><th>Jméno</th><th>Role</th><th>Licence / web</th><th></th></tr></thead><tbody>${users.map(x=>`<tr><td>${esc(x.name)}</td><td>${x.roles.map(r=>ROLE[r]).join(', ')}${x.crsAuth&&has(x,'mech')?' <span class="ann ok">CRS</span>':''}</td><td class="mono">${esc(x.licence||'–')}${x.email?`<br><span class="muted" style="font-size:.84rem">web: ${esc(x.email)}</span>`:''}</td><td><button class="btn sm" data-act="user-form" data-id="${esc(x.userId)}">Upravit</button></td></tr>`).join('')}</tbody></table></div>`,
    `<button class="btn ${st.ppl?'sm':'primary'}" data-act="user-form">${ICON.plus}Přidat</button>`);
  const s4=step(4,st.done,'iPady v letadlech',`<ol class="muted" style="margin:0;padding-left:1.2em"><li>Na iPadu otevřete adresu deníku v Safari (se signálem).</li><li>Sdílet → Přidat na plochu, dál spouštějte jen z ikony.</li><li>Přihlaste zařízení jeho účtem a vyberte letadlo – iPad si ho zapamatuje.</li><li>Zkuste zahájit a uzavřít cvičný let v režimu letadlo.</li></ol>
    ${st.done?'<p style="margin-top:10px"><b>Úvodní nastavení je hotové.</b> Další letadla a uživatele přidáte ve Správě.</p>':''}`);
  return `<div><p class="label">Správce</p><h1>Úvodní nastavení</h1><p class="muted" style="margin-top:6px">Než posádky začnou zapisovat, nastavte provoz a převezměte stav letadel z papírového deníku. Každý krok se podepisuje PINem a zůstává v auditu.</p></div>${s1}${s2}${s3}${s4}${acs.length?'':`<div class="panel"><p class="label">Máte zálohu?</p><p class="muted" style="margin:0">Místo nastavování od začátku jde obnovit úplnou zálohu (JSON) – doplní všechny záznamy, které v ní jsou.</p><label class="fld"><span>Obnovit ze zálohy</span><input type="file" id="import-file" accept=".json,application/json"></label></div>`}`;
}
function openCarryForm(acId){
  const a=S.ac[acId];
  openSheet('Převzít závadu z papíru – '+a.reg,`<div class="warnline info">Opište otevřenou nebo odloženou závadu tak, jak je v papírovém deníku – s původním datem a platností odkladu.</div>
    <div class="fgrid">${F.date('f-date','Datum zápisu v papírovém deníku',a.openDate||todayISO())}${F.text('f-pp','Stránka papírového deníku',a.lastPaper||'',{attrs:'inputmode="numeric"'})}${F.text('f-ata','ATA kapitola (nepovinné)','',{attrs:'inputmode="numeric" maxlength="2"'})}</div>
    ${F.area('f-text','Popis závady','','text z papírového deníku')}
    ${F.sel('f-st','Stav v papírovém deníku',[['deferred','Odložená dle MEL'],['open','Otevřená – letadlo neprovozuschopné']],'deferred')}
    <fieldset id="carry-mel"><legend class="label">Odklad</legend><div class="fgrid">
      ${F.text('f-item','Položka MEL','',{attrs:'placeholder="např. 33-40-01"'})}${F.sel('f-cat','Kategorie',[['C','C'],['B','B'],['D','D'],['A','A']],'C')}${F.date('f-due','Platnost do','')}</div>
      ${F.check('f-o','(O) provozní postup proveden',false)}${F.check('f-m','(M) údržbový postup proveden',false)}${F.check('f-pl','Štítek INOP je na místě',false)}
      ${F.area('f-rem','Poznámka / omezení','','např. let jen VMC')}</fieldset>`,{submit:'Podepsat převzetí',sign:true,
    live:()=>{const fs=document.getElementById('carry-mel');if(fs)fs.hidden=v('f-st')!=='deferred'},
    onSubmit:async()=>{
      const date=parseDate(v('f-date'));if(!date)fail('Datum musí být ve tvaru dd/mm/rrrr.');
      const text=v('f-text');if(text.length<4)fail('Popište závadu.');
      const pp=v('f-pp');if(!pp)fail('Uveďte stránku papírového deníku.');
      const defId=rid('def');const items=[['defect.report',{defId,acId,legId:null,date,text,ata:v('f-ata'),src:'paper',paperPage:pp}]];
      if(v('f-st')==='deferred'){const item=v('f-item');if(!item)fail('Vyplňte položku MEL.');
        const due=parseDate(v('f-due'));if(!due)fail('Platnost odkladu opište z papírového deníku (dd/mm/rrrr).');
        if(!chk('f-pl'))fail('Odložená závada musí mít štítek INOP.');
        items.push(['defect.defer',{defId,melItem:item,cat:v('f-cat'),due,procO:chk('f-o'),procM:chk('f-m'),placard:true,rem:v('f-rem'),carried:true}])}
      await checkPin();emit(items);closeSheet();toast('Závada převzata');
    }});
}
function openGoLive(acId){
  const a=S.ac[acId];
  if(!S.cfgSet){toast('Nejdřív potvrďte nastavení provozovatele (krok 1).');return}
  const carried=a.defects.filter(d=>d.src==='paper');
  openSheet('Uvést '+a.reg+' do elektronického deníku',`<p>Podpisem potvrzujete přechodový bod z papírového deníku. Pak letadlo uvidí posádky na iPadech a mohou zapisovat lety.</p>
    <dl class="kvgrid"><dt>Datum přechodu</dt><dd>${a.openDate?fmtDate(a.openDate):'–'}</dd><dt>Poslední papírová stránka</dt><dd class="mono">${esc(a.lastPaper||'–')}</dd>
    <dt>První elektronická stránka</dt><dd class="mono">${firstPageLabel(a)}</dd><dt>TTAF při přechodu</dt><dd class="mono">${hm(a.openAir)}</dd><dt>Cykly při přechodu</dt><dd class="mono">${esc(a.openCyc)}</dd>
    <dt>Převzaté závady</dt><dd>${carried.length?carried.map(d=>esc(d.no)+' '+esc(d.text)).join('<br>'):'žádné'}</dd></dl>
    ${F.check('f-c1','Hodiny, cykly a čísla stránek odpovídají poslední stránce papírového deníku',false)}
    ${F.check('f-c2',carried.length?'Všechny otevřené a odložené závady z papírového deníku jsou převzaté':'V papírovém deníku nejsou žádné otevřené ani odložené závady',false)}
    <p class="muted">Přechodový bod zapište i do CAME.</p>`,{submit:'Podepsat a uvést do provozu',sign:true,onSubmit:async()=>{
    if(!chk('f-c1')||!chk('f-c2'))fail('Potvrďte obě kontroly.');
    await checkPin();emit([['ac.upsert',{acId,live:true}]]);closeSheet();toast(a.reg+' je v elektronickém deníku');
  }});
}

/* --- handover between iPads without signal: QR codes or a file (AirDrop) ---
   The package is a set of signed records. Records only ever get added and each has its own id,
   so taking over the same data twice, or in both directions, never duplicates or overwrites anything.
   Records taken over are queued for upload here too: whichever iPad gets signal first sends them. */
const HO_TYPES=new Set(['svc.resolve','user.prefs','taxi.route','leg.split','rec.del','rec.reset','crs.prep','crs.prep.drop','oil.add','crew.login','user.upsert','ac.upsert','cfg.set','leg.open','leg.sign','leg.amend','leg.void','defect.report','defect.defer','defect.rectify','crs.issue','ac.ground','daily.sign','sec.sign','ofp.import','ofp.fill','ofp.sign','ofp.void','ofp.close','ofp.reopen']);
const HO_HOURS=36,HO_CHUNK=900;
let hoRun=null;
function hoAcId(){return mode()==='crew'?BIND:UI.acId}
function hoEvents(acId){
  ofpFlush();
  const since=new Date(Date.now()-HO_HOURS*3600e3).toISOString();
  const legs=new Set(),ofps=new Set(),defs=new Set();
  for(const l of Object.values(S.legs))if(!acId||l.acId===acId)legs.add(l.legId);
  for(const o of Object.values(S.ofps))if(!acId||o.acId===acId)ofps.add(o.ofpId);
  for(const d of Object.values(S.defects))if(!acId||d.acId===acId)defs.add(d.defId);
  const mine=e=>{const p=e.p||{};return !acId||p.acId===acId||legs.has(p.legId)||ofps.has(p.ofpId)||defs.has(p.defId)};
  const pick=new Map();
  for(const e of Object.values(EV))if((e.at>=since&&mine(e))||S.out.has(e.id))pick.set(e.id,e);
  // records the picked ones build on (flight opened, OFP imported, defect reported) come along even if older
  const need=new Set();for(const e of pick.values()){const p=e.p||{};if(p.legId)need.add('l'+p.legId);if(p.ofpId)need.add('o'+p.ofpId);if(p.defId)need.add('d'+p.defId)}
  for(const e of Object.values(EV)){const p=e.p||{};
    if((e.type==='leg.open'&&need.has('l'+p.legId))||(e.type==='ofp.import'&&need.has('o'+p.ofpId))||(e.type==='defect.report'&&need.has('d'+p.defId)))pick.set(e.id,e)}
  return [...pick.values()].sort((a,b)=>a.at<b.at?-1:1).map(e=>({id:e.id,type:e.type,p:e.p,at:e.at,n:e.n||0,by:e.by,bn:e.bn,dev:e.dev,seq:e.seq||0}));
}
function hoPackage(){const acId=hoAcId();const ac=acId&&S.ac[acId];
  return {f:'etl-handover',v:1,ac:acId||null,reg:ac?ac.reg:'',dev:DEV,at:new Date().toISOString(),ev:hoEvents(acId)}}
function hoMerge(pkg){
  if(!pkg||pkg.f!=='etl-handover'||!Array.isArray(pkg.ev))throw new Error('Tohle nejsou data z eTechLogu.');
  let added=0;
  for(const e of pkg.ev){
    if(!e||typeof e.id!=='string'||!HO_TYPES.has(e.type)||typeof e.at!=='string'||!e.p||typeof e.p!=='object')continue;
    if(EV[e.id])continue;
    addEv({id:e.id,type:e.type,p:e.p,at:e.at,n:+e.n||0,by:e.by,bn:e.bn,dev:e.dev,seq:+e.seq||0});OUT.push(e.id);added++;
  }
  if(added){persist();rebuild();render();flush()}
  return {added,total:pkg.ev.length,reg:pkg.reg||''};
}
// base45 (RFC 9285): binary as QR "alphanumeric" characters, the densest QR mode
const B45='0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:';
function b45enc(u8){let o='';for(let i=0;i<u8.length;i+=2){if(i+1<u8.length){let n=u8[i]*256+u8[i+1];o+=B45[n%45]+B45[(n/45|0)%45]+B45[n/2025|0]}else{const n=u8[i];o+=B45[n%45]+B45[n/45|0]}}return o}
function b45dec(s){const out=[];for(let i=0;i<s.length;i+=3){const c=B45.indexOf(s[i]),d=B45.indexOf(s[i+1]);if(c<0||d<0)throw new Error('Poškozený QR kód.');
  if(i+2<s.length){const e=B45.indexOf(s[i+2]);if(e<0)throw new Error('Poškozený QR kód.');const n=c+d*45+e*2025;out.push(n>>8,n&255)}else out.push(c+d*45)}return new Uint8Array(out)}
async function zip(u8,dir){const S2=dir?window.CompressionStream:window.DecompressionStream;if(!S2)return null;
  const st=new Blob([u8]).stream().pipeThrough(new S2('deflate'));return new Uint8Array(await new Response(st).arrayBuffer())}
async function hoFrames(pkg){
  const raw=new TextEncoder().encode(JSON.stringify(pkg));const z=await zip(raw,true).catch(()=>null);
  const body=b45enc(z||raw);const sid=Math.random().toString(36).slice(2,6).toUpperCase().padEnd(4,'0');
  const n=Math.max(1,Math.ceil(body.length/HO_CHUNK));const fr=[];
  // header: ETL + Z (deflate) / R (raw), 4-char session, frame index and count (3 digits each)
  for(let i=0;i<n;i++)fr.push('ETL'+(z?'Z':'R')+sid+String(i).padStart(3,'0')+String(n).padStart(3,'0')+body.slice(i*HO_CHUNK,(i+1)*HO_CHUNK));
  return fr;
}
function hoStop(){if(!hoRun)return;clearInterval(hoRun.timer);cancelAnimationFrame(hoRun.raf);if(hoRun.stream)hoRun.stream.getTracks().forEach(t=>t.stop());hoRun=null}
function hoBody(html){const b=document.querySelector('#sheet .sheet-body');if(b)b.innerHTML=html}
function openHandover(){
  hoStop();const acId=hoAcId();const ac=acId&&S.ac[acId];const evs=hoEvents(acId);const pend=evs.filter(e=>S.out.has(e.id)).length;
  openSheet('Druhý iPad'+(ac?' – '+ac.reg:''),`<div class="two">
    <div class="panel" style="margin:0"><p class="label">Předat z tohoto iPadu</p><p><b>${evs.length}</b> záznamů${ac?' letadla '+esc(ac.reg):''} za posledních ${HO_HOURS} h – lety, OFP, závady${pend?`, z toho <b>${pend}</b> ještě neodeslaných`:''}.</p>
      <div class="chips"><button type="button" class="btn primary" data-act="ho-qr" ${evs.length?'':'disabled'}>Ukázat QR kód</button><button type="button" class="btn" data-act="ho-file" ${evs.length?'':'disabled'}>Poslat souborem</button></div>
      <p class="muted" style="font-size:.84rem">Soubor jde poslat přes AirDrop – v režimu letadlo se zapnutou Wi-Fi a Bluetooth.</p></div>
    <div class="panel" style="margin:0"><p class="label">Převzít do tohoto iPadu</p><p>Z druhého iPadu, který ukazuje QR kód nebo poslal soubor.</p>
      <div class="chips"><button type="button" class="btn primary" data-act="ho-scan">Skenovat QR kód</button><label class="btn">Načíst soubor<input type="file" id="ho-in" accept=".json,application/json" hidden></label></div></div></div>
    <p class="muted">Data se jen doplní – nic se nepřepíše ani nezdvojí. Převzaté záznamy odešle na server i tento iPad, jakmile bude signál.</p>`,{focus:false});
}
async function hoShowQr(){
  try{
    if(!window.qrcode)await loadScript('vendor/qrcode.min.js');
    const fr=await hoFrames(hoPackage());
    hoBody(`<div style="text-align:center"><canvas id="ho-cv" style="width:min(100%,560px);aspect-ratio:1;background:#fff;border-radius:10px;image-rendering:pixelated"></canvas>
      <p style="margin:8px 0 0">Kód <b id="ho-i">1</b> / ${fr.length}</p>
      <p class="muted">Na druhém iPadu: <b>Druhý iPad → Skenovat QR kód</b>. Držte kameru nad tímto displejem, dokud druhý iPad neohlásí <b>Převzato</b>.</p>
      <div class="chips" style="justify-content:center"><button type="button" class="btn" data-act="close-sheet">Hotovo</button></div></div>`);
    const cv=document.getElementById('ho-cv');const ctx=cv.getContext('2d');
    const imgs=fr.map(t=>{const q=qrcode(0,'L');q.addData(t,'Alphanumeric');q.make();return q});
    const mc=Math.max(...imgs.map(q=>q.getModuleCount()));const sc=Math.max(3,Math.floor(560/(mc+8)));cv.width=cv.height=(mc+8)*sc;
    let i=0;const draw=()=>{const q=imgs[i];const m=q.getModuleCount();const off=Math.floor((cv.width-m*sc)/2);
      ctx.fillStyle='#fff';ctx.fillRect(0,0,cv.width,cv.height);ctx.fillStyle='#000';
      for(let r=0;r<m;r++)for(let c=0;c<m;c++)if(q.isDark(r,c))ctx.fillRect(off+c*sc,off+r*sc,sc,sc);
      const el=document.getElementById('ho-i');if(el)el.textContent=i+1;i=(i+1)%imgs.length};
    draw();hoRun={timer:imgs.length>1?setInterval(draw,320):0,raf:0,frames:fr.length};
  }catch(e){hoBody(`<p class="form-err">QR kód se nepodařilo vytvořit: ${esc(e.message||e)}</p>`)}
}
async function hoScan(){
  hoStop();
  hoBody(`<video id="ho-v" playsinline muted autoplay style="width:100%;max-height:60vh;background:#000;border-radius:10px"></video>
    <p id="ho-st" style="margin:8px 0 4px">Namiřte kameru na QR kód na druhém iPadu…</p><div style="height:8px;background:var(--line,#ccd);border-radius:4px;overflow:hidden"><div id="ho-bar" style="height:100%;width:0;background:var(--ok,#2a7)"></div></div>`);
  try{
    if(!window.jsQR)await loadScript('vendor/jsqr.min.js');
    if(!navigator.mediaDevices||!navigator.mediaDevices.getUserMedia)throw new Error('Kamera tu není k dispozici.');
    const stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:'environment',width:{ideal:1280},height:{ideal:720}},audio:false});
    const v=document.getElementById('ho-v');if(!v){stream.getTracks().forEach(t=>t.stop());return}
    v.srcObject=stream;await v.play().catch(()=>{});
    const cv=document.createElement('canvas');const ctx=cv.getContext('2d',{willReadFrequently:true});
    const got={};let sid=null,n=0,last=0;
    hoRun={timer:0,raf:0,stream};
    const tick=async t=>{
      if(!hoRun||hoRun.stream!==stream)return;
      hoRun.raf=requestAnimationFrame(tick);
      if(t-last<90||v.readyState<2)return;last=t;
      const w=Math.min(1024,v.videoWidth),h=Math.round(v.videoHeight*w/v.videoWidth);if(!w||!h)return;
      cv.width=w;cv.height=h;ctx.drawImage(v,0,0,w,h);
      const code=jsQR(ctx.getImageData(0,0,w,h).data,w,h,{inversionAttempts:'dontInvert'});
      if(!code||!/^ETL[ZR][0-9A-Z]{4}\d{6}/.test(code.data))return;
      const d=code.data,s2=d.slice(3,8),i=+d.slice(8,11),cnt=+d.slice(11,14);
      if(s2!==sid){sid=s2;n=cnt;for(const k in got)delete got[k]}
      if(got[i]==null){got[i]=d.slice(14);const k=Object.keys(got).length;
        const bar=document.getElementById('ho-bar'),st=document.getElementById('ho-st');if(bar)bar.style.width=Math.round(k/n*100)+'%';if(st)st.textContent=`Načteno ${k} z ${n} kódů…`}
      if(Object.keys(got).length===n){
        cancelAnimationFrame(hoRun.raf);stream.getTracks().forEach(x=>x.stop());hoRun=null;
        let body='';for(let k=0;k<n;k++)body+=got[k];
        let bytes=b45dec(body);if(s2[0]&&d[3]==='Z'){const u=await zip(bytes,false);if(!u)throw new Error('Tento iPad neumí rozbalit data – aktualizujte iPadOS.');bytes=u}
        hoDone(JSON.parse(new TextDecoder().decode(bytes)));
      }
    };
    hoRun.raf=requestAnimationFrame(tick);
  }catch(e){hoStop();const denied=e&&(e.name==='NotAllowedError'||e.name==='SecurityError');
    hoBody(`<p class="form-err">${denied?'Aplikace nemá povolenou kameru. Povolte ji v Nastavení iPadu (Soukromí → Kamera) a zkuste to znovu.':esc(e.message||String(e))}</p><div class="chips"><button type="button" class="btn" data-act="ho-scan">Zkusit znovu</button></div>`)}
}
function hoDone(pkg){
  try{const r=hoMerge(pkg);
    hoBody(`<div class="warnline ${r.added?'ok':'info'}" style="margin:0"><b>${r.added?'Převzato':'Nic nového'}</b> – ${r.added?`${r.added} nových záznamů`:'všech '+r.total+' záznamů už tento iPad má'}${r.reg?' · '+esc(r.reg):''}.</div>
      <div class="chips" style="margin-top:10px"><button type="button" class="btn primary" data-act="close-sheet">Hotovo</button></div>`);
    if(r.added)toast(`Převzato ${r.added} záznamů z druhého iPadu`);
  }catch(e){hoBody(`<p class="form-err">${esc(e.message||String(e))}</p>`)}
}
function hoSendFile(){
  // build synchronously: iOS opens the share sheet only straight from the tap
  const pkg=hoPackage();const json=JSON.stringify(pkg);
  const d=new Date();const stamp=d.toISOString().slice(0,16).replace(/[-:]/g,'').replace('T','-');
  const name=`eTechLog-${(pkg.reg||'data').replace(/[^A-Z0-9-]/gi,'')}-${stamp}.json`;
  let file=null;try{file=new File([json],name,{type:'application/json'})}catch(e){}
  if(file&&navigator.canShare&&navigator.canShare({files:[file]})){
    navigator.share({files:[file],title:name}).then(()=>toast('Soubor odeslán')).catch(e=>{if(e&&e.name!=='AbortError')saveFile(name,json)});
  }else saveFile(name,json);
}
function hoReadFile(file){
  const r=new FileReader();
  r.onload=()=>{let pkg;try{pkg=JSON.parse(r.result)}catch(e){hoBody('<p class="form-err">Soubor nejde přečíst.</p>');return}
    if(pkg&&pkg.format==='silesia-etechlog-backup'&&Array.isArray(pkg.events))pkg={f:'etl-handover',v:1,reg:'',ev:pkg.events};
    hoDone(pkg)};
  r.readAsText(file);
}

/* --- admin forms --- */
function openAcForm(id){
  const a=id?S.ac[id]:{};const hasLegs=id&&a.legs&&a.legs.length;const byDate=S.cfg.pageFmt==='date';
  openSheet(id?'Upravit '+a.reg:'Nové letadlo',`${hasLegs?`<div class="warnline caution">Letadlo už má zapsané lety. Změna počátečních hodin, cyklů${byDate?'':' nebo prvního čísla stránky'} přepočítá všechny navazující součty.</div>`:''}<div class="fgrid wide">
    ${F.text('f-reg','Registrace',a.reg,{attrs:'autocapitalize="characters" placeholder="OK-ABC"'})}${F.text('f-type','Typ',a.type,{attrs:'placeholder="C560XLS+"'})}${F.text('f-msn','Výrobní číslo',a.msn)}
    ${byDate?'':F.text('f-start','Číslo první elektronické stránky',a.startPage,{attrs:'inputmode="numeric"'})}
    ${F.text('f-oair','TTAF při přechodu (h:mm)',a.openAir!=null?hm(a.openAir).replace(/ /g,''):'',{attrs:'inputmode="numeric" placeholder="3412:15"'})}${F.text('f-ocyc','Cykly při přechodu',a.openCyc!=null?String(a.openCyc):'',{attrs:'inputmode="numeric"'})}
    ${F.date('f-odate','Datum přechodu z papíru',a.openDate||todayISO())}${F.text('f-lastpaper','Poslední papírová stránka',a.lastPaper)}</div>
    ${id?F.check('f-arch','Archivovat (letadlo už neprovozujeme)',!!a.archived):''}
    ${byDate?`<p class="muted">Stránky se číslují registrací a datem (např. <span class="mono">${esc(String(a.reg||'OK-ABC').split('-').pop())}-${todayISO().slice(2).replace(/-/g,'')}</span>), číslo první stránky se proto nezadává. Mění se v Nastavení provozovatele.</p>`:''}
    <p class="muted">Přechodový bod z papíru – poslední papírová stránka, TTAF a cykly – je údaj, který patří i do CAME.</p>`,{submit:'Uložit',sign:true,onSubmit:async()=>{
    const reg=v('f-reg').toUpperCase();if(!/^[A-Z0-9]{1,2}-?[A-Z0-9]{2,5}$/.test(reg))fail('Registrace ve tvaru OK-ABC.');
    const start=byDate?(parseInt(a.startPage,10)||1):parseInt(v('f-start'),10);if(!(start>0))fail('Zadejte číslo první stránky.');
    const oa=parseDur(v('f-oair'));if(oa==null)fail('TTAF ve tvaru hodiny:minuty.');const oc=parseInt(v('f-ocyc'),10);if(!(oc>=0))fail('Zadejte cykly.');
    await checkPin();const acId=id||rid('ac');emit([['ac.upsert',{acId,reg,type:v('f-type'),msn:v('f-msn'),startPage:start,openAir:oa,openCyc:oc,openDate:parseDate(v('f-odate'))||todayISO(),lastPaper:v('f-lastpaper'),archived:id?chk('f-arch'):false}]]);if(!id)UI.acId=acId;closeSheet();toast('Letadlo uloženo');
  }});
}
function openSettings(){
  const c=S.cfg;
  openSheet('Nastavení provozovatele',`<div class="warnline info">Platí pro celý deník a všechna zařízení. Každá změna se podepisuje a zůstává v auditu.</div>
    <div class="fgrid wide">${F.text('f-op','Název provozovatele',c.opName,{attrs:'placeholder="např. Silesia Air"'})}${F.text('f-aoc','Číslo AOC / CAMO',c.aoc,{attrs:'placeholder="např. CZ.CAMO.0092"'})}
    ${F.text('f-bases','Domovské základny (ICAO, oddělené čárkou)',(c.bases||[]).join(', '),{attrs:'autocapitalize="characters" placeholder="LKPR, LKTB"'})}</div>
    <fieldset><legend class="label">Doba letu a doba služby posádek</legend>
    <div class="fgrid wide">${F.sel('f-ftlby','Kdo počítá službu',Object.entries(FTL_BY),c.ftlBy)}${F.sel('f-rules','Pravidla',Object.entries(FTL_RULES),c.ftlRules)}
    ${F.text('f-om','Odkaz na provozní příručku',c.omRef,{attrs:'placeholder="např. OM-A 7, rev. 14"'})}
    </div><div class="fgrid wide">${F.text('f-rep','Nástup na základně – před 1. off-blockem (min)',String(c.reportMin),{attrs:'inputmode="numeric"'})}${F.text('f-repaway','Nástup mimo základnu – před 1. off-blockem (min)',String(c.reportMinAway??c.reportMin),{attrs:'inputmode="numeric"'})}${F.text('f-post','Ukončení po posledním on-blocku (min)',String(c.postMin),{attrs:'inputmode="numeric"'})}</div>
    ${F.check('f-split','Provozní příručka povoluje split duty',!!c.splitDuty)}</fieldset>
    <fieldset><legend class="label">Technický deník</legend>${F.sel('f-pfmt','Číslování stránek',Object.entries(PAGE_FMT),c.pageFmt||'seq')}<p class="muted" style="font-size:.88rem">Změna formátu přečísluje zobrazení všech stránek – udělejte ji jen při přechodu z papíru a zapište ji do CAME.</p>
    <label class="fld full"><span>Rychlé volby pro CRS (jedna na řádek, nepovinné)</span><textarea id="f-crsq" placeholder="Daily check&#10;50 FH">${esc((c.crsQuick||[]).join('\n'))}</textarea></label></fieldset>
    <div class="fgrid wide">${F.text('f-splitpp','Split duty – poletové + předletové povinnosti a přesun během přerušení (min, celkem)',String(c.splitPrePost??30),{attrs:'inputmode="numeric"'})}</div>
    <label class="fld full"><span>Časová pásma letišť – výjimky (ICAO=pásmo, jedno na řádek; nepovinné)</span><textarea id="f-tzover" placeholder="KTEB=America/New_York">${esc(c.tzOver||'')}</textarea></label>
    <p class="muted" style="font-size:.86rem">Doba služby se počítá z letů v ATL podle ORO.FTL / CS FTL.1. Evropská a blízká letiště mají časové pásmo zabudované; u ostatních (USA, Kanada, Rusko…) ho doplňte sem, jinak se počítá v čase základny.</p>`,{submit:'Uložit nastavení',sign:true,onSubmit:async()=>{
    const op=v('f-op');if(op.length<2)fail('Vyplňte název provozovatele.');
    const bases=v('f-bases').toUpperCase().split(/[\s,;]+/).filter(Boolean);
    if(!bases.length||bases.some(b=>!/^[A-Z]{4}$/.test(b)))fail('Domovské základny zadejte jako 4písmenné ICAO kódy, např. LKPR.');
    const rep=num(v('f-rep')),repA=num(v('f-repaway')),post=num(v('f-post'));if(rep==null||repA==null||post==null||rep>240||repA>240||post>240)fail('Nástup a ukončení zadejte v minutách (0–240).');
    const spp=num(v('f-splitpp'));if(spp==null||spp<30||spp>180)fail('Čas na povinnosti během split duty zadejte v minutách (30–180, CS FTL.1.220 počítá s nejméně 30 min).');
    const tzBad=v('f-tzover').split(/\n+/).map(x=>x.trim()).filter(Boolean).filter(x=>!Object.keys(ETL_FTL.parseOverrides(x)).length);if(tzBad.length)fail('Neznámé časové pásmo: '+tzBad[0]+' (zadejte např. KTEB=America/New_York).');
    await checkPin();
    emit([['cfg.set',{opName:op,aoc:v('f-aoc'),bases,ftlBy:v('f-ftlby'),ftlRules:v('f-rules'),omRef:v('f-om'),reportMin:rep,reportMinAway:repA,postMin:post,splitPrePost:spp,tzOver:v('f-tzover'),splitDuty:chk('f-split'),pageFmt:v('f-pfmt')||'seq',crsQuick:v('f-crsq').split(/\n/).map(x=>x.trim()).filter(Boolean).slice(0,20)}]]);closeSheet();toast('Nastavení uloženo');
  }});
}
function openUserForm(id){
  const x=id?S.users[id]:{roles:['crew']};
  openSheet(id?'Upravit uživatele':'Nový uživatel',`<div class="fgrid wide">${F.text('f-name','Jméno',x.name)}${F.text('f-lic','Licence / oprávnění (mechanik)',x.licence)}
    ${F.text('f-email','Osobní e-mail pro přihlášení z webu (nepovinné)',x.email||'',{attrs:'inputmode="email" autocapitalize="off" autocomplete="off" placeholder="jmeno@firma.cz"'})}
    <label class="fld"><span>${id?'Nový PIN (nepovinné)':'PIN (4–6 číslic)'}</span><input type="password" id="f-upin" inputmode="numeric" autocomplete="off"></label></div>
    <fieldset><legend class="label">Role</legend>${F.check('r-crew','Posádka – zápis letů, závad a odkladů',x.roles.includes('crew'))}${F.check('r-mech','Mechanik – závady, olej, příprava uvolnění, uzemnění',x.roles.includes('mech'))}<div class="sub-check">${F.check('f-crsauth','Oprávnění k uvolnění do provozu (osvědčující personál – podepisuje CRS)',!!x.crsAuth)}</div>${F.check('r-camo','CAMO – opravy zápisů, správa, zálohy',x.roles.includes('camo'))}${F.check('r-cabin','Palubní průvodčí – jen výběr do OFP, bez přihlášení a PINu',x.roles.includes('cabin'))}${F.check('r-ops','OPS – přehled doby služby všech posádek, čtení deníku',x.roles.includes('ops'))}${F.check('r-safety','Safety manažer – přehled doby služby všech posádek, čtení deníku',x.roles.includes('safety'))}${can.settings(me())?F.check('r-admin','Správce – nastavení provozovatele, pravidla služby, základny',x.roles.includes('admin')):''}</fieldset>
    ${(S.cfg.bases||[]).length>1?F.sel('f-hb','Domovská základna',S.cfg.bases.map(b=>[b,b]),x.homeBase||S.cfg.bases[0]):''}
    ${id?F.check('f-active','Aktivní',x.active!==false):''}`,{submit:'Uložit',sign:true,onSubmit:async()=>{
    const name=v('f-name');if(name.length<3)fail('Vyplňte jméno.');const roles=['admin','crew','mech','camo','cabin','ops','safety'].filter(r=>chk('r-'+r)||(r==='admin'&&!can.settings(me())&&x.roles.includes('admin')));if(!roles.length)fail('Vyberte alespoň jednu roli.');
    const pin=v('f-upin');const cabinOnly=roles.every(r=>r==='cabin');if(!id&&!cabinOnly&&!/^\d{4,6}$/.test(pin))fail('PIN musí mít 4–6 číslic.');if(id&&!cabinOnly&&!x.pinHash&&!pin)fail('Pro tuto roli nastavte PIN (4–6 číslic).');if(pin&&!/^\d{4,6}$/.test(pin))fail('PIN musí mít 4–6 číslic.');
    const crsAuth=roles.includes('mech')&&chk('f-crsauth');if(chk('f-crsauth')&&!roles.includes('mech'))fail('Oprávnění k CRS má jen role Mechanik.');
    if(crsAuth&&!v('f-lic'))fail('Osvědčující personál potřebuje číslo licence / oprávnění.');
    const email=v('f-email').toLowerCase();
    if(email&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))fail('E-mail není ve správném tvaru.');
    if(email&&Object.values(S.users).some(y=>y.userId!==id&&y.email===email))fail('Tento e-mail už má jiný uživatel.');
    if(email&&BIND&&email===acctEmail())fail('Tohle je účet iPadu v letadle – osobní e-mail musí být jiný, jinak by se iPady přihlašovaly jako tento uživatel.');
    if(id===me().id&&!roles.includes('camo')&&!roles.includes('admin'))fail('Sám sobě správu neodebírejte – zůstali byste bez přístupu.');
    if(id===me().id&&has(me(),'admin')&&!roles.includes('admin')&&!Object.values(S.users).some(y=>y.userId!==id&&y.active!==false&&has(y,'admin')))fail('Jste poslední správce – nejdřív přidělte roli správce někomu dalšímu.');
    await checkPin();const userId=id||rid('usr');const p={userId,name,licence:v('f-lic'),email,roles,crsAuth,active:id?chk('f-active'):true};if(v('f-hb'))p.homeBase=v('f-hb');if(pin)p.pinHash=await sha(userId+':'+pin);
    emit([['user.upsert',p]]);closeSheet();toast('Uživatel uložen');
  }});
}
// the company list of named taxi routes (Můj účet and Správa). A change is saved at once (taxi.route), not with the sheet's Uložit.
// Only saved routes are offered by the keypad; names typed in OFPs are listed per airport with "uložit".
function rtBox(u){
  const boss=has(u,'camo')||has(u,'admin'),A=self.ETL_ATIS;
  const L=Object.values(S.taxiRt),used=A&&A.rtUsedAll?A.rtUsedAll():{};
  const mark=t=>A&&A.rtMark?A.rtMark(t):'';
  const mine=r=>boss||(!!u&&!!r.who&&r.who.id===u.id);
  const it=r=>`<span class="rt-it"><span class="rt-n">${mark(rtTok(r))}${esc(rtTok(r))}</span>${mine(r)?`<button type="button" class="rt-x" data-act="rt-off" data-id="${esc(r.id)}" aria-label="Odebrat ${esc(rtTok(r))}" title="Odebrat">×</button>`:''}</span>`;
  const hist=(a,t)=>{const n=t.replace(/^ROUTE /,'').replace(/ LINE$/,''),f=/ LINE$/.test(t)?'L':'R';return `<span class="rt-it used"><span class="rt-n">${mark(t)}${esc(t)}</span><small>z OFP</small><button type="button" class="linkbtn" data-act="rt-save" data-id="${esc(a+'|'+n+'|'+f)}">uložit</button></span>`};
  const offIt=r=>`<span class="rt-it off"><span class="rt-n">${esc(rtTok(r))}</span><button type="button" class="linkbtn" data-act="rt-on" data-id="${esc(r.id)}">vrátit</button></span>`;
  const byName=(a,b)=>a.name.localeCompare(b.name);
  const grp=(apt,lab)=>{
    const on=L.filter(r=>r.apt===apt&&r.on).sort(byName),off=L.filter(r=>r.apt===apt&&!r.on).sort(byName);
    const hs=apt?(used[apt]||[]).filter(t=>{const n=t.replace(/^ROUTE /,'').replace(/ LINE$/,'');return !L.some(r=>r.apt===apt&&r.name===n)}):[];
    if(!on.length&&!hs.length&&!(boss&&off.length))return '';
    return `<div class="rt-grp"><p class="label">${lab}</p><div class="rt-list">${on.map(it).join('')}${hs.map(t=>hist(apt,t)).join('')}${boss?off.map(offIt).join(''):''}</div></div>`};
  const apts=[...new Set(L.filter(r=>r.apt).map(r=>r.apt).concat(Object.keys(used)))].sort();
  const groups=grp('','Všechna letiště – nabídne se po prvním písmenu')+apts.map(a=>grp(a,a)).join('');
  return `<div class="rt-box">
    <div class="rt-add"><label class="fld"><span>Letiště</span><input type="text" class="icao rt-apt" maxlength="4" value="${esc(UI.rtApt||'')}" placeholder="všechna" autocapitalize="characters" autocomplete="off" spellcheck="false"></label>
      <label class="fld"><span>Název</span><input type="text" class="rt-name" maxlength="22" placeholder="VENUS" autocapitalize="characters" autocomplete="off" spellcheck="false"></label>
      <label class="fld"><span>Tvar</span><select class="rt-form"><option value="R">ROUTE …</option><option value="L">… LINE</option></select></label>
      <button type="button" class="btn sm primary" data-act="rt-add">${ICON.plus}Přidat</button></div>
    ${groups||'<p class="muted">Seznam je prázdný.</p>'}
    <p class="muted adm-note">Společné pro všechny uživatele a iPady, ukládá se hned. TAXI DEP nabízí trasy letiště odletu, TAXI ARR letiště přistání (při divertu letiště divertu). Nabízejí se jen uložené trasy; „z OFP“ jsou názvy napsané v OFP, které ještě nikdo neuložil.${boss?' Odebrat jde kterákoli trasa.':' Odebrat jde trasa, kterou jste přidali; ostatní CAMO nebo správce.'}</p>
  </div>`;
}
function rtRefresh(){document.querySelectorAll('#sheet .rt-box').forEach(el=>{el.outerHTML=rtBox(me())})}
function rtAdd(btn){
  const box=btn.closest('.rt-box');if(!box)return;const u=me();if(!u){toast('Nejdřív se přihlaste.');return}
  const q=c=>box.querySelector(c);const ai=q('.rt-apt'),ni=q('.rt-name'),fi=q('.rt-form');
  const aRaw=String(ai.value||'').trim().toUpperCase(),apt=rtApt(aRaw);
  if(aRaw&&!apt){toast('Letiště jako 4 písmena ICAO, nebo prázdné = všechna letiště.');ai.focus();return}
  // "BLUE LINE" or "ROUTE VENUS" typed whole: the form comes with it
  let raw=String(ni.value||'').trim().toUpperCase(),form=fi.value==='L'?'L':'R';
  let m=/^ROUTE\s*(.+)$/.exec(raw);if(m){raw=m[1];form='R'}else{m=/^(.+?)\s*LINE$/.exec(raw);if(m){raw=m[1];form='L'}}
  const name=rtNm(raw);if(!name){toast('Vyplňte název trasy (písmena a číslice).');ni.focus();return}
  const x=S.taxiRt[(apt||'*')+'|'+name];
  if(x&&x.on&&x.form===form){toast(`${rtTok(x)} už v seznamu je`);return}
  UI.rtApt=apt;emit([['taxi.route',{apt,name,form,on:true}]]);rtRefresh();
  toast(`${rtTok({name,form})} – ${apt||'všechna letiště'}`);
  const n2=document.querySelector('#sheet .rt-box .rt-name')||document.querySelector('.rt-box .rt-name');if(n2&&matchMedia('(pointer:fine)').matches)n2.focus();
}
function rtOff(id,hide){
  const u=me();if(!u)return;
  if(hide){const i=id.indexOf('|'),apt=id.slice(0,i),name=id.slice(i+1);emit([['taxi.route',{apt,name,on:false}]]);rtRefresh();toast(`${name} se na ${apt} přestane nabízet`);return}
  const r=S.taxiRt[id];if(!r)return;
  emit([['taxi.route',{apt:r.apt,name:r.name,form:r.form,on:false}]]);rtRefresh();toast(`${rtTok(r)} odebráno`);
}
function rtOn(id){const r=S.taxiRt[id];if(!r)return;emit([['taxi.route',{apt:r.apt,name:r.name,form:r.form,on:true}]]);rtRefresh()}
// personal settings of the signed-in pilot: ATIS / clearance fields and quick notes (user.prefs), own PIN (user.upsert)
function openAccount(){
  const u=me();if(!u)return;
  const ul=(u.prefs&&u.prefs.lang)==='en'?'en':'cs';
  openSheet('Můj účet',`<p class="muted">${esc(u.name)} · ${u.roles.map(r=>ROLE[r]).join(', ')}</p>
    <section class="acct-sec"><h3>Jazyk aplikace / Language</h3><div class="fgrid"><label class="fld"><span>Jazyk</span><select id="ac-lang" data-notr><option value="cs" ${ul==='cs'?'selected':''}>Čeština</option><option value="en" ${ul==='en'?'selected':''}>English</option></select></label></div></section>
    <section class="acct-sec"><h3>Boční lišta za letu</h3><div class="fgrid"><label class="fld"><span>Strana lišty v OFP</span><select id="ac-rail"><option value="right" ${railSide()==='R'?'selected':''}>Vpravo</option><option value="left" ${railSide()==='L'?'selected':''}>Vlevo</option></select></label></div><p class="muted">Lišta s časem, ATC, „Nad bodem teď“, palivem a poznámkou ve fázi Let. Na užším displeji je dole.</p></section>
    ${self.ETL_ATIS?`<section class="acct-sec"><h3>Zápis ATIS a clearance</h3><p class="muted">Pořadí a výběr polí na klávesnici eTechLogu. Volitelná pole („přes tlačítko“) se v řádku objeví, až je použijete. Platí jen pro vás, na každém iPadu.</p>${ETL_ATIS.cfgEditor()}</section>`:''}
    ${self.ETL_ATIS?`<section class="acct-sec"><h3>Taxi – pojmenované trasy</h3>${F.check('ac-rtpred','Nabízet trasy nad klávesnicí (predikce)',!((u.prefs||{}).rtPred===false))}<p class="muted">Vypínač platí jen pro vás. Seznam tras je společný pro celou firmu.</p>${rtBox(u)}</section>`:''}
    <section class="acct-sec"><h3>Změna PINu</h3><p class="muted">Vyplňte jen když PIN měníte.</p><div class="fgrid">
      <label class="fld"><span>Současný PIN</span><input type="password" id="ac-pin0" inputmode="numeric" autocomplete="off"></label>
      <label class="fld"><span>Nový PIN (4–6 číslic)</span><input type="password" id="ac-pin1" inputmode="numeric" autocomplete="off"></label>
      <label class="fld"><span>Nový PIN znovu</span><input type="password" id="ac-pin2" inputmode="numeric" autocomplete="off"></label></div></section>`,
  {submit:'Uložit',focus:false,onSubmit:async()=>{
    const uid=u.userId||u.id,items=[];
    const p0=v('ac-pin0'),p1=v('ac-pin1'),p2=v('ac-pin2');
    if(p0||p1||p2){
      if(!u.pinHash||await sha(uid+':'+p0)!==u.pinHash){const el=document.getElementById('ac-pin0');if(el){el.value='';el.classList.add('bad')}fail('Současný PIN nesouhlasí.')}
      if(!/^\d{4,6}$/.test(p1))fail('Nový PIN musí mít 4–6 číslic.');if(p1!==p2)fail('Nový PIN a jeho zopakování se liší.');
      items.push(['user.upsert',{userId:uid,pinHash:await sha(uid+':'+p1)}]);
    }
    const prefs={};
    if(self.ETL_ATIS){const c=ETL_ATIS.cfgResult();if(JSON.stringify(c)!==JSON.stringify((u.prefs||{}).atis||null))prefs.atis=c}
    {const l=v('ac-lang');if((l==='cs'||l==='en')&&l!==((u.prefs||{}).lang==='en'?'en':'cs'))prefs.lang=l}
    {const r=v('ac-rail');if((r==='left'||r==='right')&&r!==((u.prefs||{}).rail==='left'?'left':'right'))prefs.rail=r}
    if(document.getElementById('ac-rtpred')){const on=chk('ac-rtpred');if(on!==((u.prefs||{}).rtPred!==false))prefs.rtPred=on}
    if(Object.keys(prefs).length)items.unshift(['user.prefs',{userId:uid,prefs}]);
    closeSheet();if(!items.length){toast('Beze změny');return}
    emit(items);toast(items.some(x=>x[0]==='user.upsert')?'Uloženo, PIN změněn':'Nastavení uloženo');
  }});
}
function openSyncPanel(){openSheet('Synchronizace',`<div id="syncbody">${syncDetails()}</div><p class="muted">Každý zápis se nejdřív uloží v tomto zařízení. Odešle se hned, jak je spojení. Zápisy z ostatních iPadů se sem stáhnou automaticky.</p>`,{focus:false})}

/* --- exports --- */
async function saveFile(name,text){
  try{const type=/\.json$/.test(name)?'application/json':'text/csv';const url=URL.createObjectURL(new Blob([text],{type:type+';charset=utf-8'}));
    const a=document.createElement('a');a.href=url;a.download=name;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);toast('Soubor připraven ke stažení');return}catch(e){}
  openSheet('Export – '+name,`<p class="muted">Stažení tady není k dispozici. Obsah zkopírujte a uložte jako <span class="mono">${esc(name)}</span>.</p><div class="chips"><button type="button" class="btn sm" data-act="copy-out">Kopírovat</button></div><pre class="out" id="out-pre">${esc(text)}</pre>`,{focus:false});
}
function csv(rows){return rows.map(r=>r.map(c=>{const s=String(c==null?'':c);return /[",;\n]/.test(s)?'"'+s.replace(/"/g,'""')+'"':s}).join(';')).join('\n')}
function exportLegs(){
  const ac=S.ac[UI.acId];const rows=[['stranka','let','datum','odkud','kam','off_block','vzlet','pristani','on_block','doba_letu','blok','pristani_pocet','druh','cislo_letu','PIC','SIC','podepsal','podepsano_utc','TTAF_po','cykly_po','opravy','zneplatneno','z_papiru','stav','security_cas','security_vysledek','security_podepsal','natankovano_L','palivo_odlet_lbs','min_required_lbs','palivo_po_pristani_lbs','spaleno_lbs','typ_priblizeni','PF','olej_L_litry','olej_P_litry','olej_na_zemi']];
  for(const l of ac.legs){const op=l.state==='open';rows.push([l.page,l.idx,fmtDate(l.date),l.from,l.to,l.out,l.off,l.on,l.in,op?'':hm(l.air).replace(/ /g,''),op?'':hm(l.block).replace(/ /g,''),op?'':l.ldg,KIND[l.kind]||l.kind,l.fno,(S.users[l.pic]||{}).name,(S.users[l.sic]||{}).name,legBy(l).name,legAt(l),hm(l.ttaf).replace(/ /g,''),l.tcyc,l.history.length,l.void?'ano':'',l.paper?l.paper.page:'',op?'před odletem':'podepsáno',l.sec?l.sec.time:'',l.sec?(l.sec.result==='FOUND'?'nález':'bez nálezu'):'',l.sec?l.sec.byName:'',l.fuelUp??'',l.fuelBlk??'',l.fuelMin??'',l.fuelRem??'',l.fuelBurn??'',l.app??'',(S.users[l.pf]||{}).name||'',...(()=>{const po=parseOil(l.oil);return [po?po.l:'',po?po.r:'']})(),(l.oilSvc||[]).map(id=>S.oilAdds[id]).filter(Boolean).map(x=>`${x.who.name} ${fmtDate(x.date)} ${x.time}Z L${x.l}/P${x.r}`).join('; ')])}
  saveFile(`ATL_${ac.reg}_lety_${todayISO()}.csv`,'﻿'+csv(rows));
}
function exportMonth(){
  const ac=S.ac[UI.acId];const rows=[['mesic','lety','doba_letu','blok','pristani','TTAF_konec','cykly_konec']];
  for(const r of monthly(ac))rows.push([r.k,r.legs,hm(r.air).replace(/ /g,''),hm(r.block).replace(/ /g,''),r.ldg,hm(r.ttaf).replace(/ /g,''),r.tcyc]);
  saveFile(`ATL_${ac.reg}_vykaz_${todayISO()}.csv`,'﻿'+csv(rows));
}
function exportJson(){
  const data={format:'silesia-etechlog-backup',version:1,exportedAt:new Date().toISOString(),device:DEV,events:S.all};
  saveFile(`ATL_zaloha_${todayISO()}.json`,JSON.stringify(data,null,1));
}
function importJson(file){
  const r=new FileReader();
  r.onload=()=>{try{const d=JSON.parse(r.result);if(d.format!=='silesia-etechlog-backup'||!Array.isArray(d.events))throw 0;let n=0;
    for(const e of d.events){if(e&&typeof e.id==='string'&&typeof e.type==='string'&&typeof e.at==='string'&&e.p&&typeof e.p==='object'&&!EV[e.id]){addEv({id:e.id,type:e.type,p:e.p,at:e.at,n:+e.n||0,by:e.by,bn:e.bn,dev:e.dev,seq:+e.seq||0});OUT.push(e.id);n++}}
    persist();rebuild();render();flush();toast(n?`Obnoveno ${n} záznamů`:'Záloha neobsahuje nic nového');
  }catch(e){toast('Soubor není záloha eTechLogu')}};
  r.readAsText(file);
}

/* ---------- events ---------- */
document.addEventListener('click',e=>{
  const t=e.target.closest('[data-act]');if(!t)return;
  const act=t.dataset.act,id=t.dataset.id;
  if(['tab','crew-view','pick-ac','change-ac','logout','crew-logout','crew-end','office-on','office-off','page'].includes(act))ofpFlush();
  // a choice in the phone menu: the menu closes first, the choice then opens its own sheet or page
  if(t.closest('.who-menu'))closeSheet();
  switch(act){
    case 'close-sheet':closeSheet();break;
    case 'who-menu':openWhoMenu();break;
    case 'pick-ac':UI.acId=id;UI.page=null;store.set('etl.ac',id);render();break;
    case 'tab':UI.tab=id;render();break;
    case 'page':if(id){UI.page=id;render()}break;
    case 'page-cal':openPageCal(id);break;
    case 'pcal-m':{const [a,ym]=id.split('|');openPageCal(a,ym);break}
    case 'pcal-go':pageGo(id);break;
    case 'pcal-day':{const [a,d]=id.split('|');const ac=S.ac[a];const ps=ac?ac.pages.filter(p=>p.date===d):[];
      if(ps.length===1)pageGo(ps[0].key);else if(ps.length){const r=document.querySelector(`.pcal-row[data-id="${CSS.escape(ps[ps.length-1].key)}"]`);document.querySelectorAll('.pcal-row.hl').forEach(x=>x.classList.remove('hl'));ps.forEach(p=>{const e=document.querySelector(`.pcal-row[data-id="${CSS.escape(p.key)}"]`);if(e)e.classList.add('hl')});if(r)r.scrollIntoView({block:'nearest'})}break}
    case 'def-filter':UI.defFilter=id;render();break;
    case 'pick-user':UI.loginUser=id;render();setTimeout(()=>{const p=document.getElementById('lg-pin');if(p)p.focus()},30);break;
    case 'logout':openLogout('office');break;
    case 'crew-logout':openLogout('crew');break;
    case 'logout-confirm':doLogout(id);break;
    case 'goto-close':{const l=S.legs[id];if(!l)break;closeSheet();
      if(mode()==='crew'){if(BIND!==l.acId){UI.draft={who:UI.draft.who};}BIND=l.acId;store.set('etl.bind',BIND);saveDraft();UI.crewView='today';render();setTimeout(()=>{const c=document.querySelector('.step.next');if(c)c.scrollIntoView({block:'start',behavior:'smooth'})},40)}
      else{UI.acId=l.acId;store.set('etl.ac',l.acId);render();openCloseFlight()}break}
    case 'sync-panel':openSyncPanel();break;
    case 'sync-now':if(db&&net.state!=='auth'){pull();flush()}break;
    case 'dev-login':openSheet('Přihlásit zařízení',`<p class="muted">Zápisy v tomto zařízení zůstávají a po přihlášení se odešlou.</p><div class="fgrid wide">${F.text('dl-email','E-mail účtu zařízení',store.get('etl.lastEmail','')||'',{attrs:'autocomplete="username" inputmode="email" autocapitalize="off"'})}<label class="fld"><span>Heslo</span><input type="password" id="dl-pass" autocomplete="current-password"></label></div>`,{submit:'Přihlásit',onSubmit:async()=>{
      const email=v('dl-email'),pass=document.getElementById('dl-pass').value;if(!email||!pass)fail('Vyplňte e-mail a heslo.');
      const {data,error}=await db.auth.signInWithPassword({email,password:pass});
      if(error)fail(/Invalid login/i.test(String(error.message))?'Nesprávný e-mail nebo heslo.':navigator.onLine===false?'Přihlášení potřebuje internet.':sbErr(error));
      store.set('etl.lastEmail',email);store.set('etl.acct',data.user.email);store.set('etl.needLogin',false);net.email=data.user.email;net.err=null;closeSheet();startSync();toast('Zařízení přihlášeno')}});break;
    case 'dev-logout':openSheet(personal()?'Odhlásit se?':'Odhlásit zařízení?',`<p>${personal()?'Účet '+esc(acctEmail())+' se v tomto prohlížeči odhlásí.':'Zařízení se odpojí od serveru.'} Data v něm zůstanou${OUT.length?`, ale <b>${OUT.length} neodeslaných záznamů</b> se odešle až po novém přihlášení`:''}.</p><div class="chips"><button type="button" class="btn" data-act="close-sheet">Zpět</button><button type="button" class="btn danger" data-act="dev-logout-ok">${personal()?'Odhlásit':'Odhlásit zařízení'}</button></div>`,{focus:false});break;
    case 'dev-logout-ok':{const was=personal();const sesU=SESSION&&S.users[SESSION.userId];closeSheet();store.set('etl.acct','');store.set('etl.needLogin',true);if(was||(sesU&&sesU.email)){SESSION=null;store.set('etl.session',null)}Promise.resolve().then(()=>db.auth.signOut()).catch(()=>{}).finally(()=>{net.email=null;net.state='auth';stopSync();render()});break}
    case 'leg-form':openLegForm();break;
    case 'predep-form':openPredep();break;
    case 'ofp-pick':{const f=document.getElementById('ofp-file');if(f)f.click();break}
    case 'ofp-goto':{const [ph2,st2]=String(id).split('|');if(UI.ofpId){UI.ofpPh={id:UI.ofpId,ph:ph2};render()}setTimeout(()=>{const t=document.getElementById('ofps-'+st2);if(t)t.scrollIntoView({block:'start',behavior:'smooth'})},40);break}
    case 'ofp-ph':{ofpFlush();const [oid,ph3]=String(id).split('|');UI.ofpPh={id:oid,ph:ph3};render();requestAnimationFrame(()=>ofpScrollToPhase(ph3));break}
    case 'no-ofp':UI.noOfp=true;if(UI.draft.ofpId){UI.draft={};saveDraft()}render();setTimeout(()=>{const c=document.querySelector('.step.next');if(c)c.scrollIntoView({block:'start',behavior:'smooth'})},40);break;
    case 'no-ofp-off':UI.noOfp=false;render();break;
    case 'close-no-ofp':UI.closeNoOfp=true;render();setTimeout(()=>{const c=document.querySelector('.step.next');if(c)c.scrollIntoView({block:'start',behavior:'smooth'})},40);break;
    case 'ofp-open':ofpFlush();UI.ofpId=id;closeSheet();if(mode()==='crew'){const o=ofpOf(id);if(o&&o.acId!==BIND){BIND=o.acId;store.set('etl.bind',BIND)}UI.crewView='ofp'}else{const o=ofpOf(id);if(o){UI.acId=o.acId;store.set('etl.ac',o.acId)}UI.tab='ofp'}render();window.scrollTo(0,0);
      UI.ofpPh=null;render();setTimeout(()=>{const nx=document.querySelector('.ophase:not([hidden]) .ostep:not(.done)');const first=document.querySelector('.ophase:not([hidden]) .ostep');if(nx&&nx!==first)nx.scrollIntoView({block:'start',behavior:'smooth'})},60);break;
    case 'ofp-ontime':{
      // a tap on the ETO: the point was passed on time – ATO = ETO, without the keypad
      const [oid,ii]=id.split('|');const o=ofpOf(oid);const i=+ii;if(!o||ofpVal(o,'w'+i+'_ato'))break;const b=document.querySelector(`[data-act="ofp-ontime"][data-id="${CSS.escape(id)}"]`);
      const e=b&&b.textContent.trim();if(!e||parseHM(e)==null)break;ofpSet(oid,'w'+i+'_ato',normHM(e));ofpFlush();render();break}
    case 'ofp-xpt-add':openXptAdd(id);break;
    case 'ofp-xpt-del':{const [oid,xid]=String(id).split('|');const o=ofpOf(oid);if(!o)break;const x=ofpXpts(o).find(q=>q.id===xid);if(!x)break;const k='u'+xid;
      const has=['_ato','_fuel','_note','_eto'].some(sf=>ofpVal(o,k+sf));
      const go=()=>{ofpSet(oid,'xpts',JSON.stringify(ofpXpts(o).filter(q=>q.id!==xid)));for(const sf of ['_ato','_fuel','_note','_eto',...DCT_SF])if(ofpVal(o,k+sf))ofpSet(oid,k+sf,'');ofpFlush();closeSheet();render()};
      if(!has){go();break}
      openSheet('Odebrat bod '+x.wpt+'?',`<p>U bodu je zapsané ATO, palivo nebo poznámka. Odebráním se smažou.</p>`,{submit:'Odebrat bod',onSubmit:async()=>go()});break}
    case 'dct-go':{const [oid,ts,os]=String(id).split('|');const o=ofpOf(oid);if(!o)break;const S=ofpSeq(o);const t=seqOf(S,ts),org=seqOf(S,os);if(!t||!org)break;
      dctSet(oid,t,org);ofpFlush();closeSheet();render();break}
    case 'ofp-xdct':{const [oid,xid]=String(id).split('|');openDct(oid,'x:'+xid);break}
    case 'ofp-dct':case 'ofp-dct-undo':case 'ofp-xdct-undo':{const [oid,ix]=String(id).split('|');const o=ofpOf(oid);if(!o)break;const i=+ix;
      if(act==='ofp-dct'){openDct(oid,'w:'+i);break}
      {const pre=act==='ofp-xdct-undo'?'u'+ix:'w'+i;const ato=ofpVal(o,pre+'_ato');const undo=()=>{for(const sf of DCT_SF)ofpSet(oid,pre+sf,'')};
        // a direct already flown: cancelling it also clears the ATO of its target point – ask first
        if(parseHM(ato)!=null){const w=act==='ofp-xdct-undo'?((ofpXpts(o).find(q=>q.id===ix)||{}).wpt||''):o.wpts[i].wpt;openSheet('Zrušit DCT '+w,`<p>Direct na <b class="mono">${esc(w)}</b> je už přeletěný – bod má ATO <b class="mono">${esc(ato)}</b>. Zrušením directu se smaže i toto ATO.</p>`,{submit:'Zrušit DCT a smazat ATO',focus:false,onSubmit:async()=>{ofpSet(oid,pre+'_ato','');undo();ofpFlush();closeSheet();render();toast('DCT zrušen')}});break}
        undo()}
      ofpFlush();render();break}
    case 'ofp-back':ofpFlush();UI.ofpId=null;render();window.scrollTo(0,0);break;
    case 'ofp-start':ofpFlush();startFromOfp(id);break;
    case 'ofp-unlink':UI.draft.ofpId=null;saveDraft();render();break;
    case 'ofp-sign':{ofpFlush();const o=ofpOf(id);if(!o)break;openSheet('Podpis OFP – '+o.flt,`<div class="statement">Velitel letadla potvrzuje převzetí OFP pro let ${esc(o.flt)} ${esc(o.dep)} → ${esc(o.des)}.</div>`,{submit:'Podepsat OFP',sign:true,onSubmit:async()=>{await checkPin();emit([['ofp.sign',{ofpId:o.ofpId}]]);closeSheet();toast('OFP podepsán')}});break}
    case 'ofp-close':openOfpClose(id);break;
    case 'ofp-reopen':{const o=ofpOf(id);if(!o)break;openSheet('Znovu otevřít OFP '+o.flt,`${F.area('f-reason','Důvod','','např. oprava ATO, doplnění přistávacích dat')}<p class="muted">Let v ATL se tím nemění – opravuje se přes Opravit zápis.</p>`,{submit:'Otevřít OFP',sign:true,onSubmit:async()=>{const r=v('f-reason');if(r.length<4)fail('Napište důvod.');const l=o.leg;if(!(has(me(),'camo')||(l&&l.pic===me().id)))fail('Znovu otevřít smí jen PIC letu nebo CAMO.');await checkPin();emit([['ofp.reopen',{ofpId:o.ofpId,reason:r}]]);closeSheet();toast('OFP otevřen')}});break}
    case 'ofp-void':{const o=ofpOf(id);if(!o)break;openSheet('Zrušit OFP '+o.flt,`${F.area('f-reason','Důvod','','např. nahrán nový OFP, let zrušen')}`,{submit:'Zrušit OFP',sign:true,onSubmit:async()=>{const r=v('f-reason');if(r.length<4)fail('Napište důvod.');await checkPin();emit([['ofp.void',{ofpId:o.ofpId,reason:r}]]);UI.ofpId=null;closeSheet();toast('OFP zrušen')}});break}
    /* crew mode */
    case 'start-pic':UI.startPic=id;UI.startSic=null;render();setTimeout(()=>{const p=document.getElementById('st-pin');if(p){p.focus();p.scrollIntoView({block:'center',behavior:'smooth'})}},30);break;
    case 'start-sic':UI.startSic=id;render();setTimeout(()=>{const p=document.getElementById('st-pin');if(p){p.focus();p.scrollIntoView({block:'center',behavior:'smooth'})}},30);break;
    case 'crew-view':UI.crewView=id;UI.page=null;render();window.scrollTo(0,0);break;
    case 'crew-end':openCrewEnd();break;
    case 'crew-end-confirm':CREW=null;store.set('etl.crew',null);UI.draft={};saveDraft();UI.crewView='today';closeSheet();render();toast('Odhlášeno');break;
    case 'crew-pre':emit([['daily.sign',{acId:BIND,date:todayISO(),kind:'PRE',tyres:'',oil:'',brakes:false,notes:''}]],whoId());toast('Předletová prohlídka podepsána');break;
    case 'sec-found':UI.draft.secFound=id==='1';saveDraft();render();if(id==='1')setTimeout(()=>{const ta=document.querySelector('[data-k="secNote"]');if(ta)ta.focus()},30);break;
    case 'who':UI.draft.who=id;saveDraft();render();break;
    case 'from-edit':UI.draft.fromEdit=true;saveDraft();render();break;
    case 'date-edit':UI.draft.dateEdit=true;saveDraft();render();break;
    case 'fuel-open':UI.draft.fuelOpen=!UI.draft.fuelOpen;saveDraft();render();break;
    case 'def-on':UI.draft.defOn=id==='1';saveDraft();render();if(id==='1')setTimeout(()=>{const ta=document.querySelector('[data-k="defText"]');if(ta)ta.focus()},30);break;
    case 'pick-to':{UI.draft.to=id;saveDraft();const el=document.getElementById('c-to');if(el)el.value=id;crewLive();const o=document.getElementById('c-out');if(o&&!o.value)o.focus();break}
    case 'ldg':{const el=document.getElementById('c-ldg');const n=Math.min(20,Math.max(1,(parseInt(el&&el.value,10)||1)+parseInt(id,10)));UI.draft.ldg=String(n);saveDraft();if(el)el.value=n;break}
    case 'crew-start':crewStart();break;
    case 'ofp-sec':ofpSecSign(id);break;
    case 'oil-form':openOilForm();break;
    case 'prep-sign':{const x=S.preps[id];if(x){if(x.kind==='rect')openRectify(null,id);else openCrs(null,id)}break}
    case 'prep-drop':openPrepDrop(id);break;
    case 'crs-detail':openCrsDetail(id);break;
    case 'split-form':openSplitForm(id);break;
    case 'theme':themeNext();break;
    case 'acct':openAccount();break;
    case 'deice':openSheet('Odmrazování (DEICE)',`<p>Záznam o odmrazování do ATL – okno je zatím připravené jen jako místo. Které údaje sem patří, upřesníme.</p>`,{focus:false});break;
    case 'ftl-user':UI.ftlUser=id||null;UI.ftlPer=UI.ftlPer||'28';render();window.scrollTo(0,0);break;
    case 'ftl-per':UI.ftlPer=id;render();break;
    case 'ftl-export':exportFtl();break;
    case 'ofp-all':UI.ofpAll=true;render();break;
    case 'ofp-note':{const [oid,key,...w]=id.split('|');const wp=w.join('|');if(self.ETL_ATIS&&ETL_ATIS.openAtc){ETL_ATIS.openAtc(oid,key,wp,atcPts(ofpOf(oid),key),wp);break}openNoteEditor(oid,key,wp);break}
    case 'rail-atc':railAtc(id,false);break;
    case 'rail-note':railAtc(id,true);break;
    case 'rail-ato':railAto(id);break;
    case 'rail-fuel':railFuel(id);break;
    case 'rail-go':railGo(id);break;
    case 'rail-undo':railUndo(id);break;
    case 'fn-open':openNotes(id);break;
    case 'fn-add':fnAdd(id);break;
    case 'fn-del':fnDel(id);break;
    case 'ofp-atc':{let [oid,key,wp,...lb]=id.split('|');let lbl=lb.join('|');const o=ofpOf(oid);
      if(o&&/^w\d+_note$/.test(key)){const i=ofpNowIdx(o);if(i>=0&&'w'+i+'_note'!==key){key='w'+i+'_note';wp=o.wpts[i].wpt;lbl=ofpNowLbl(o,i);render()}}
      if(self.ETL_ATIS&&ETL_ATIS.openAtc)ETL_ATIS.openAtc(oid,key,lbl,atcPts(o,key),wp);else openNoteEditor(oid,key,wp);break}
    case 'note-tab':case 'note-fl':case 'note-add':case 'note-del':noteAction(act,id);break;
    case 'rec-del':openRecDel(id);break;
    case 'rec-del-ac':openRecDelAc(id);break;
    case 'rec-reset':openRecReset(id);break;
    case 'test-toggle':openTestToggle();break;
    case 'dev-wipe':openDevWipe();break;
    case 'paper-seed':openPaperSeed(id);break;
    case 'crew-close':crewClose();break;
    case 'cdate-edit':UI.draft.cdateEdit=true;saveDraft();render();break;
    case 'pf':UI.draft.pf=id;saveDraft();render();break;
    case 'divert':UI.draft.divert=true;saveDraft();render();break;
    case 'start-flight':openStartChoice();break;
    case 'start-noofp':closeSheet();if(mode()==='crew'){UI.crewView='today';UI.noOfp=true;if(UI.draft.ofpId){UI.draft={};saveDraft()}render();setTimeout(()=>{const c=document.querySelector('.step.next');if(c)c.scrollIntoView({block:'start',behavior:'smooth'})},40)}else openStartFlight();break;
    case 'log-add':openStartChoice();break;
    case 'adm-go':{const el=document.getElementById(id);if(el){const hdr=document.querySelector('.top');const off=(hdr?hdr.getBoundingClientRect().height:0)+10;window.scrollTo({top:Math.max(0,el.getBoundingClientRect().top+window.scrollY-off),behavior:'smooth'})}break}
    case 'close-flight':openCloseFlight();break;
    case 'sheet-to':{const el=document.getElementById('f-to');if(el){el.value=id;if(sheetLive)sheetLive()}break}
    case 'sldg':{const el=document.getElementById('s-ldg');if(el)el.value=Math.min(20,Math.max(1,(parseInt(el.value,10)||1)+parseInt(id,10)));break}
    case 'pick-crew-ac':BIND=id;store.set('etl.bind',BIND);UI.draft={};saveDraft();UI.crewView='today';render();window.scrollTo(0,0);break;
    case 'change-ac':BIND=null;store.set('etl.bind',null);UI.crewView='today';render();window.scrollTo(0,0);break;
    case 'settings-form':openSettings();break;
    case 'ph-rm':phRemove(id);break;
    case 'crs-quick':{const el=document.getElementById('f-scope');if(el){el.value=el.value?el.value+' + '+id:id}break}
    case 'lang-dev':devLangSet(devLang()==='en'?'cs':'en');render();break;
    case 'office-on':UI.afterLogin=null;setOffice(true);SESSION=null;store.set('etl.session',null);render();window.scrollTo(0,0);break;
    case 'oil-quick':UI.afterLogin='oil';setOffice(true);SESSION=null;store.set('etl.session',null);render();window.scrollTo(0,0);toast('Přihlaste se svým jménem a PINem – pak se otevře prohlídka');break;
    case 'office-off':setOffice(false);SESSION=null;store.set('etl.session',null);render();window.scrollTo(0,0);break;
    case 'bind':{const sel=document.getElementById('bind-sel');if(sel&&sel.value){BIND=sel.value;store.set('etl.bind',BIND);UI.office=false;UI.draft={};saveDraft();CREW=null;store.set('etl.crew',null);closeSheet();render();window.scrollTo(0,0)}break}
    case 'unbind':openSheet('Odpojit iPad od letadla?',`<p>iPad přestane být iPadem letadla ${esc((S.ac[BIND]||{}).reg||'')} a vrátí se k přihlášení jménem. Zapsané záznamy zůstávají.</p><div class="chips"><button type="button" class="btn" data-act="close-sheet">Zpět</button><button type="button" class="btn danger" data-act="unbind-confirm">Odpojit</button></div>`,{focus:false});break;
    case 'unbind-confirm':BIND=null;store.set('etl.bind',null);CREW=null;store.set('etl.crew',null);UI.draft={};UI.office=false;closeSheet();render();break;
    case 'complete-leg':{const l=S.legs[id];if(!l)break;closeSheet();
      if(mode()==='crew'){if(BIND!==l.acId){UI.draft={who:UI.draft.who};saveDraft()}BIND=l.acId;store.set('etl.bind',BIND);UI.closeLeg=id;UI.crewView='today';render();setTimeout(()=>{const c=document.querySelector('.step.next');if(c)c.scrollIntoView({block:'start',behavior:'smooth'})},40)}
      else{UI.acId=l.acId;store.set('etl.ac',l.acId);render();openCloseFlight(id)}break}
    case 'copy-sec':{const l=S.legs[id];if(!l||!l.sec)break;const txt=secText(l);
      const fallback=()=>{openSheet('Potvrzení bezpečnostní prohlídky',`<p class="muted">Text je připravený ke zkopírování.</p><pre class="out" id="out-pre">${esc(txt)}</pre>`,{focus:false});selectPre(document.getElementById('out-pre'))};
      try{navigator.clipboard.writeText(txt).then(()=>toast('Potvrzení zkopírováno'),fallback)}catch(err){fallback()}break}
    case 'leg-detail':openLegDetail(id);break;
    case 'amend-form':openAmend(id);break;
    case 'void-form':openVoid(id);break;
    case 'defect-form':openDefectForm();break;
    case 'defer-form':openDefer(id);break;
    case 'rectify-form':openRectify(id);break;
    case 'defect-detail':openDefectDetail(id);break;
    case 'crs-form':openCrs();break;
    case 'crs-leg':{const l=S.legs[id];if(l){UI.acId=l.acId;closeSheet();openCrs(id)}break}
    case 'ground-form':openGround();break;
    case 'daily-form':openDaily();break;
    case 'insp-start':openInspStart();break;
    case 'insp-kind':closeSheet();inspNew(UI.acId,id);break;
    case 'insp-oil':closeSheet();openOilForm();break;
    case 'insp-daily':closeSheet();openDaily();break;
    case 'insp-done':case 'insp-flag':case 'insp-note':case 'insp-switch':inspAct(act,id);break;
    case 'insp-defect':{const d=UI.insp;const x=d&&id&&d.items[id];openDefectForm(id?(svcItemTitle(id,d.kind)+(x&&x.note?' – '+x.note:'')):'');break}
    case 'insp-away':{const d=UI.insp;if(d){clearTimeout(inspInput.t);d.away=true;inspSave()}render();window.scrollTo(0,0);toast('Prohlídka uložena – pokračovat můžete kdykoli');break}
    case 'insp-resume':openInspStart();break;
    case 'insp-discard':openInspDiscard();break;
    case 'insp-sign':inspSign();break;
    case 'svc-detail':openSvcDetail(id);break;
    case 'svc-resolve':openSvcResolve(id);break;
    case 'ac-form':openAcForm(id);break;
    case 'ho':openHandover();break;
    case 'ofp-pdf':openOfpPdf(id);break;
    case 'ofp-rules':openOfpRules();break;
    case 'rt-add':rtAdd(t);break;
    case 'rt-off':rtOff(id,false);break;
    case 'rt-hide':rtOff(id,true);break;
    case 'rt-save':{const [a,n,f]=String(id).split('|');if(!me()){toast('Nejdřív se přihlaste.');break}emit([['taxi.route',{apt:a,name:n,form:f==='L'?'L':'R',on:true}]]);rtRefresh();toast(`${rtTok({name:rtNm(n),form:f==='L'?'L':'R'})} – ${a}`);break}
    case 'rt-on':rtOn(id);break;
    case 'ofp-dv-add':ofpSet(id,'m_n',String(Math.max(3,+ofpVal(ofpOf(id),'m_n')||0)+1));ofpFlush();render();break;
    case 'ofp-divert':{const [oid,r,to]=String(id).split('|');ofpSet(oid,'dv','1');ofpSet(oid,'dv_r',r||'0');if(to)ofpSet(oid,'dv_to',to);ofpFlush();render();setTimeout(()=>{const el=document.querySelector(r==='x'&&!to?'[data-of="dv_to"]':'[data-of="dv_start"]');if(el){el.scrollIntoView({block:'center'});el.focus()}},50);break}
    case 'ofp-divert-undo':ofpSet(id,'dv','');ofpFlush();render();toast('Divert zrušen – vyplněné údaje zůstávají uložené');break;
    case 'pdf-share':sharePdf();break;
    case 'ho-qr':hoShowQr();break;
    case 'ho-scan':hoScan();break;
    case 'ho-file':hoSendFile();break;
    case 'carry-form':openCarryForm(id);break;
    case 'golive-form':openGoLive(id);break;
    case 'user-form':openUserForm(id);break;
    case 'export-json':exportJson();break;
    case 'export-legs':exportLegs();break;
    case 'export-month':exportMonth();break;
    case 'export-insp':exportInsp();break;
    case 'insp-per':UI.inspPer=id;render();break;
    case 'today':{const el=document.getElementById(id);if(el){el.value=fmtDate(todayISO());el.dispatchEvent(new Event('input',{bubbles:true}))}break}
    case 'add-defrow':{const box=document.getElementById('def-rows');box.insertAdjacentHTML('beforeend',defRowHtml());const n=document.getElementById('nil-note');if(n)n.hidden=true;const ta=box.lastElementChild.querySelector('textarea');if(ta)ta.focus();break}
    case 'del-defrow':{t.closest('.def-row').remove();const n=document.getElementById('nil-note');if(n)n.hidden=!!document.querySelector('.def-row');break}
    case 'copy-out':{const pre=document.getElementById('out-pre');const txt=pre?pre.textContent:'';
      try{navigator.clipboard.writeText(txt).then(()=>toast('Zkopírováno'),()=>selectPre(pre))}catch(err){selectPre(pre)}break}
  }
});
function selectPre(pre){if(!pre)return;const r=document.createRange();r.selectNodeContents(pre);const s=getSelection();s.removeAllRanges();s.addRange(r);toast('Text je označený – zkopírujte ho')}

// notes window: where a note belongs; Enter adds a note
document.addEventListener('change',e=>{const t=e.target;if(t&&t.matches&&t.matches('select[data-fn-to]'))fnTo(t.dataset.fnTo,t.value)});
document.addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.isComposing&&e.target&&e.target.id==='fn-in'){e.preventDefault();fnAdd(e.target.dataset.fnO)}});
document.addEventListener('change',e=>{
  const t=e.target;
  if(t.matches&&t.matches('[data-ph-in]')){const fs=[...(t.files||[])];t.value='';phAdd(fs);return}
  if(t.id==='pcal-msel'){openPageCal(t.dataset.id,t.value)}
  if(t.id==='f-app'){const o2=document.getElementById('f-appother-l');if(o2){o2.hidden=t.value!=='OTHER';if(t.value==='OTHER'){const i2=document.getElementById('f-appother');if(i2)i2.focus()}}}
  else if(t.id==='simoff'){SIMOFF=t.checked;store.set('etl.simoff',SIMOFF);if(!SIMOFF){pull();flush()}render();const sb=document.getElementById('syncbody');if(sb)sb.innerHTML=syncDetails()}
  else if(t.id==='audit-all'){UI.auditAll=t.checked;render()}
  else if(t.id==='q-all'){UI.qAll=t.checked;const r=document.getElementById('q-res');if(r)r.innerHTML=searchResults(S.ac[UI.acId])}
  else if(t.id==='ofp-file'&&t.files&&t.files[0]){importOfp(t.files[0]);t.value=''}
  else if(t.id==='ofp-file-s'&&t.files&&t.files[0]){const f=t.files[0];closeSheet();UI.ofpAfter=true;importOfp(f)}
  else if(t.id==='import-file'&&t.files&&t.files[0]){importJson(t.files[0]);t.value=''}
  else if(t.type==='checkbox'&&t.dataset&&t.dataset.of==='nonRvsm'){const c=t.closest('[data-ofp]');if(c){ofpSet(c.dataset.ofp,'nonRvsm',t.checked?'1':'');c.querySelectorAll('.rvsm-only').forEach(x=>x.hidden=t.checked)}}
  else if(t.id==='ho-in'&&t.files&&t.files[0]){hoReadFile(t.files[0]);t.value=''}
  else if(t.classList.contains('d-mel')){const f=t.closest('.def-row').querySelector('.d-melf');if(f)f.hidden=!t.checked}
  else if(t.dataset&&t.dataset.k&&(t.type==='checkbox'||t.type==='radio'||t.tagName==='SELECT')){UI.draft[t.dataset.k]=t.type==='checkbox'?t.checked:t.value;saveDraft();if(t.dataset.k==='pic'&&t.tagName==='SELECT')sicSync(null,t,t.closest('form')||document);if(t.dataset.k==='defMel'||t.dataset.k==='secRes'||t.dataset.k==='split')render();else if(t.dataset.k==='app'){const o=document.getElementById('c-app-other');if(o)o.hidden=t.value!=='OTHER';crewLive()}else crewLive()}
  if(sheetLive&&t.closest('#sf'))sheetLive();
});
document.addEventListener('input',e=>{
  const t=e.target;
  if(t.dataset&&t.dataset.in&&t.closest('.insp')){inspInput(t);return}
  if(t.classList.contains('icao'))t.value=t.value.toUpperCase().replace(/[^A-Z]/g,'');
  // flight number / call sign: always capitals, the cursor stays where it was
  if(t.dataset&&t.dataset.caps){const u=t.value.toUpperCase();if(u!==t.value){const c0=t.selectionStart;t.value=u;try{t.setSelectionRange(c0,c0)}catch(e){}}}
  const ofpC=t.closest&&t.closest('[data-ofp]');
  if(ofpC&&t.dataset.of){
    if(t.classList.contains('t4')){const dg=t.value.replace(/\D/g,'').slice(0,4);if(dg.length===4){t.value=dg.slice(0,2)+':'+dg.slice(2);t.classList.toggle('bad',parseHM(t.value)==null)}else t.classList.remove('bad')}
    ofpSet(ofpC.dataset.ofp,t.dataset.of,t.type==='checkbox'?(t.checked?'1':''):t.value);
    if(t.dataset.of==='f_up')fuelFromPrev(ofpC,t.value);else if(t.dataset.of==='f_blk')delete FUEL_AUTO[ofpC.dataset.ofp];
    if(/^f_(up|blk|min)$/.test(t.dataset.of))fuelLowCheck(ofpC);
    if(t.dataset.max){const f2=t.closest('.fld');if(f2)f2.classList.toggle('over',num(t.value)!=null&&num(t.value)>+t.dataset.max)}
    if(t.dataset.of==='c_pic')sicSync(ofpC,t);
    if(/^u\d+_eto$/.test(t.dataset.of)){const a=ofpC.querySelector(`[data-of="${t.dataset.of.replace('_eto','_ato')}"]`);if(a){if(/^\d{2}:?\d{2}$/.test(t.value)&&parseHM(normHM(t.value))!=null)a.dataset.eto=normHM(t.value);else delete a.dataset.eto}}
    if(t.dataset.of==='c_sic'){const f3=ofpC.querySelector('.sic-txt');if(f3){f3.hidden=t.value!=='?';if(t.value==='?')setTimeout(()=>{const i3=f3.querySelector('input');if(i3)i3.focus()},30)}}
    if(t.dataset.of==='c_ca'){const f4=ofpC.querySelector('.ca-txt');if(f4){f4.hidden=t.value!=='?';if(t.value==='?')setTimeout(()=>{const i4=f4.querySelector('input');if(i4)i4.focus()},30)}}
    if(t.dataset.of==='x_app')ofpC.querySelectorAll('.app-other').forEach(x=>x.hidden=t.value!=='OTHER');
    if(t.dataset.of==='x_split'){const b=t.closest('.split-box');if(b)b.querySelectorAll('.split-acc').forEach(x=>x.hidden=!t.checked)}
    if(t.dataset.of==='nonRvsm')ofpC.querySelectorAll('.rvsm-only').forEach(x=>x.hidden=t.checked);
    if(t.dataset.pair){const ot=document.getElementById(t.dataset.pair);const dep=num(t.dataset.dep),vv=num(t.value);if(ot&&dep!=null){ot.value=vv==null?'':String(dep-vv);ot.classList.toggle('bad',vv!=null&&dep-vv<0);ofpSet(ofpC.dataset.ofp,ot.dataset.of,ot.value)}}
    if(t.classList.contains('t4')&&!t.classList.contains('npad')&&/^\d{2}:\d{2}$/.test(t.value)&&/^x_/.test(t.dataset.of)){const nxt={x_out:'x_off',x_off:'x_on',x_on:'x_in'}[t.dataset.of];const scope=t.closest('.ostep')||ofpC;const nx=nxt&&scope.querySelector(`[data-of="${nxt}"]`);if(nx)nx.focus();else t.blur()}
    if(t.classList.contains('icao'))ofpSet(ofpC.dataset.ofp,t.dataset.of,t.value);
    const mm=t.dataset.of.match(/^w(\d+)_fuel$/);if(mm){const o=ofpOf(ofpC.dataset.ofp);const p=o&&o.wpts[+mm[1]];const c=document.getElementById('wd-'+mm[1]);const a=num(t.value);if(c&&p){const df=a==null?null:a-p.mreq;c.textContent=df==null?'':(df>0?'+':'')+fmtN(df);c.style.color=df==null?'inherit':df<0?'var(--warn)':'var(--ok)'}}
    return;
  }
  if(t.id==='f-pin'||t.id==='lg-pin')t.classList.remove('bad');
  if(t.id==='f-due')t.dataset.touched='1';
  if(t.id==='q'){UI.q=t.value;const r=document.getElementById('q-res');if(r)r.innerHTML=searchResults(S.ac[UI.acId]);return}
  if(t.id==='st-pin'){t.classList.remove('bad');const er=document.getElementById('st-err');if(er)er.hidden=true}
  if(t.classList.contains('t4')){
    const dg=t.value.replace(/\D/g,'').slice(0,4);
    if(dg.length===4){t.value=dg.slice(0,2)+':'+dg.slice(2);const ok=parseHM(t.value)!=null;t.classList.toggle('bad',!ok);
      if(ok){const pre=t.id.slice(0,2);const order=['out','off','on','in'].map(k=>pre+k);const oi=order.indexOf(t.id);const nx=oi>=0?document.getElementById(order[oi+1]):null;if(t.dataset.k){UI.draft[t.dataset.k]=t.value;saveDraft();crewLive()}if(sheetLive&&t.closest('#sf'))sheetLive();if(nx)nx.focus();else if(!t.classList.contains('npad'))t.blur();return}}
    else t.classList.remove('bad');
  }
  // manual entry: departure fuel is typed in the same form – the live value counts, not the one known when the form opened
  const depIn=t.closest&&t.closest('#sf')?document.querySelector('#sf #f-fuelblk'):null;
  if(depIn&&t===depIn){const rem=document.getElementById('f-frem'),brn=document.getElementById('f-fburn'),dv=num(depIn.value);
    if(rem&&brn&&dv!=null){if(num(rem.value)!=null){brn.value=String(dv-num(rem.value));brn.classList.toggle('bad',dv-num(rem.value)<0)}else if(num(brn.value)!=null)rem.value=String(dv-num(brn.value))}}
  if(t.dataset&&t.dataset.pair){const o=document.getElementById(t.dataset.pair);const dep=num(depIn&&depIn.value!==''?depIn.value:t.dataset.dep),val=num(t.value);
    if(o&&dep!=null){o.value=val==null?'':String(dep-val);o.classList.toggle('bad',val!=null&&dep-val<0);if(o.dataset.k){UI.draft[o.dataset.k]=o.value}}}
  if(t.dataset&&t.dataset.k&&t.type!=='checkbox'&&t.type!=='radio'&&t.tagName!=='SELECT'){UI.draft[t.dataset.k]=t.value;saveDraft();const er=document.getElementById('c-err');if(er)er.hidden=true;crewLive()}
  if(sheetLive&&t.closest('#sf'))sheetLive();
});
// a time field is finished (left by focus, or by the eTechLog keypad – Další ›, ON TIME, Hotovo, another field):
// "1040" / "10.40" → 10:40, minutes only "40" → hour from the point's ETO
function t4Commit(t){
  if(!(t&&t.classList&&t.classList.contains('t4')&&t.value))return;let n=normHM(t.value);
  if(t.dataset.of&&/_ato$/.test(t.dataset.of)&&/^\d{1,2}$/.test(t.value.trim())){const c=t.closest('[data-ofp]');const full=c&&atoFromMin(ofpOf(c.dataset.ofp),t.dataset.of,+t.value,t);if(full)n=full}
  // a point from ATC has no planned time: the hour comes from its typed ETO, else from the clock (nearest such time)
  if(t.dataset.of&&/^u\d+_ato$/.test(t.dataset.of)&&/^\d{1,2}$/.test(t.value.trim())&&+t.value<60){const ref=parseHM(t.dataset.eto||nowHM());const mm=+t.value;let best=null;for(const dh of [-1,0,1]){const h=(Math.floor(ref/60)+dh+24)%24,c2=h*60+mm,d=Math.min(Math.abs(c2-ref),1440-Math.abs(c2-ref));if(!best||d<best.d)best={d,c2}}n=pad(Math.floor(best.c2/60))+':'+pad(best.c2%60)}
  if(n===t.value&&!t.classList.contains('bad')&&parseHM(n)!=null)return;
  t.value=n;t.classList.toggle('bad',parseHM(n)==null);if(t.dataset.k){UI.draft[t.dataset.k]=n;saveDraft();crewLive()}else if(t.dataset.of){const c=t.closest('[data-ofp]');if(c)ofpSet(c.dataset.ofp,t.dataset.of,n)}else if(sheetLive)sheetLive()}
document.addEventListener('focusout',e=>{
  const t=e.target;
  if(t.classList&&t.classList.contains('t-hm')&&t.value){t.value=normHM(t.value);t.classList.toggle('bad',parseHM(t.value)==null);if(sheetLive)sheetLive()}
  if(t.classList&&t.classList.contains('t-date')&&t.value){const d=parseDate(t.value);t.classList.toggle('bad',!d);if(d){t.value=fmtDate(d);if(t.dataset.k){UI.draft[t.dataset.k]=t.value;saveDraft()}}}
  t4Commit(t);if(t.dataset&&/_ato$/.test(t.dataset.of||''))railSync();
  if(renderPending)setTimeout(()=>{if(renderPending)softRender()},60);
});
// Enter in an ordinary field goes to the next one (the iPad keyboard says "další"/next); after the last field of a form
// Enter still sends it, elsewhere the keyboard closes. Textareas keep their new line; ATIS notes are skipped as targets.
const TYPE_NO=['checkbox','radio','file','button','submit','reset','range','color','hidden','image'];
const isTyping=el=>!!el&&el.tagName==='INPUT'&&!TYPE_NO.includes(el.type);
function nextField(t){
  // the next field to type in, in page order (both keyboards); a prefilled 'skipfilled' field is jumped over
  const scope=t.form||t.closest('#sheet')||t.closest('.ophase')||t.closest('.panel')||document.getElementById('app');if(!scope)return null;
  const all=[...scope.querySelectorAll('input,textarea')].filter(el=>el===t||((isTyping(el)||el.tagName==='TEXTAREA')&&!el.disabled&&!el.readOnly&&!el.closest('.atf')&&!el.closest('[hidden]')&&el.getClientRects().length>0&&!(el.dataset.skipfilled&&String(el.value).trim()!=='')));
  const i=all.indexOf(t);return i>=0?all[i+1]||null:null}
document.addEventListener('focusin',e=>{const t=e.target;if(!isTyping(t))return;const nx=nextField(t);
  if(nx)t.setAttribute('enterkeyhint','next');else if(t.form)t.removeAttribute('enterkeyhint');else t.setAttribute('enterkeyhint','done')});
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!$('#sheet').hidden)closeSheet();
  if((e.key==='Enter'||e.key===' ')&&e.target&&e.target.getAttribute&&e.target.getAttribute('role')==='button'&&e.target.tagName!=='BUTTON'&&e.target.dataset.act){e.preventDefault();e.target.click();return}
  // note editor: Enter adds the entry instead of closing the sheet
  if(e.key==='Enter'&&!e.defaultPrevented&&!e.isComposing&&isTyping(e.target)&&!(UI.noteEd&&/^n-(alt|freq|hdg|txt)$/.test(e.target.id))){
    const t=e.target,nx=nextField(t);if(nx){e.preventDefault();nx.focus();return}if(!t.form){e.preventDefault();t.blur();return}}
  if(e.key==='Enter'&&UI.noteEd&&e.target&&/^n-(alt|freq|hdg|txt)$/.test(e.target.id)){e.preventDefault();const k=e.target.id.slice(2);if(k==='alt'){const er=document.getElementById('n-err');if(er){er.textContent='Vyberte CLB ↑ nebo DESC ↓.';er.hidden=false}}else noteAction('note-add',k+'|')}});

document.addEventListener('keydown',e=>{if(e.key!=='Enter'||e.isComposing||!e.target||!e.target.closest)return;const b=e.target.closest('.rt-box');if(!b||!e.target.matches('.rt-name,.rt-apt'))return;
  e.preventDefault();if(e.target.matches('.rt-apt')){const n=b.querySelector('.rt-name');if(n)n.focus();return}const btn=b.querySelector('[data-act="rt-add"]');if(btn)rtAdd(btn)},true);
document.addEventListener('submit',async e=>{
  const f=e.target;e.preventDefault();
  if(f.id==='sf'&&sheetSubmit){
    const err=document.getElementById('ferr');err.hidden=true;const btn=f.querySelector('button[type=submit]');if(btn)btn.disabled=true;
    try{await sheetSubmit(f)}catch(x){if(err){err.textContent=x&&x.message?x.message:'Uložení se nepovedlo.';err.hidden=false;err.scrollIntoView({block:'nearest'})}}
    finally{if(btn&&document.body.contains(btn))btn.disabled=false}
  }else if(f.id==='dev-login'){
    const email=v('dl-email'),pass=document.getElementById('dl-pass').value;const err=document.getElementById('dl-err');const btn=f.querySelector('button[type=submit]');
    if(!email||!pass){err.textContent='Vyplňte e-mail a heslo.';err.hidden=false;return}
    btn.disabled=true;
    try{const {data,error}=await db.auth.signInWithPassword({email,password:pass});if(error)throw error;store.set('etl.lastEmail',email);store.set('etl.acct',data.user.email);store.set('etl.needLogin',false);net.email=data.user.email;net.err=null;startSync()}
    catch(x){err.textContent=/Invalid login/i.test(String(x&&x.message))?'Nesprávný e-mail nebo heslo.':navigator.onLine===false?'Přihlášení potřebuje internet.':sbErr(x);err.hidden=false;btn.disabled=false}
  }else if(f.id==='start-form'){
    const u=S.users[UI.startPic];const pin=v('st-pin');const err=document.getElementById('st-err');
    if(u&&pin&&await sha(u.userId+':'+pin)===u.pinHash){CREW={acId:BIND,user:u.userId,at:Date.now()};store.set('etl.crew',CREW);UI.startPic=null;UI.startSic=null;UI.crewView='today';UI.draft={};saveDraft();emit([['crew.login',{acId:BIND,date:todayISO()}]]);window.scrollTo(0,0)}
    else{err.textContent='Nesprávný PIN.';err.hidden=false;const p=document.getElementById('st-pin');if(p){p.value='';p.classList.add('bad')}}
  }else if(f.id==='login-form'){
    const u=S.users[UI.loginUser];const pin=v('lg-pin');const err=document.getElementById('lg-err');
    if(u&&pin&&await sha(u.userId+':'+pin)===u.pinHash){SESSION={userId:u.userId,at:Date.now()};store.set('etl.session',SESSION);UI.loginUser=null;UI.tab='log';UI.ftlUser=null;
      const oilNext=UI.afterLogin==='oil'&&BIND&&S.ac[BIND];UI.afterLogin=null;if(oilNext)UI.acId=BIND;render();if(oilNext){if(can.svc(me()))openInspStart();else openOilForm()}}
    else{err.textContent='Nesprávný PIN.';err.hidden=false;const p=document.getElementById('lg-pin');p.value='';p.classList.add('bad')}
  }else if(f.id==='setup-form'){
    const name=v('su-name'),pin=v('su-pin');const err=document.getElementById('su-err');
    if(name.length<3||!/^\d{4,6}$/.test(pin)){err.textContent='Vyplňte jméno a PIN o 4–6 číslicích.';err.hidden=false;return}
    const userId=rid('usr');const pinHash=await sha(userId+':'+pin);
    SEQ++;const ev={id:rid('ev'),type:'user.upsert',p:{userId,name,roles:['admin','camo','crew'],licence:'',pinHash,active:true},at:new Date().toISOString(),n:0,by:userId,bn:name,dev:DEV,seq:SEQ};
    addEv(ev);OUT.push(ev.id);SESSION={userId,at:Date.now()};store.set('etl.session',SESSION);setOffice(true);persist();rebuild();UI.tab='setup';render();flush();
  }
});

/* ---------- boot ---------- */
if(self.ETL_ATIS)ETL_ATIS.bind({nextField,fnAt,commit:t=>{t4Commit(t);if(t&&t.dataset&&/_ato$/.test(t.dataset.of||''))railSync()},prefs:()=>{const u=me();return u&&u.prefs||null},ofpOf,ofpVal,ofpSet,ofps:()=>Object.values((S&&S.ofps)||{}),taxiRoutes:()=>Object.values((S&&S.taxiRt)||{}),rtSave:(apt,name,form)=>{const u=me(),nm=rtNm(name),a=rtApt(apt);if(!u||!nm)return false;emit([['taxi.route',{apt:a,name:nm,form:form==='L'?'L':'R',on:true}]]);toast(`${rtTok({name:nm,form})} – ${a||'všechna letiště'}`);return true},arrApt:o=>ofpVal(o,'dv')?divTo(o):o.des,noteBtn,atcDone,noteSheet:(oid,key,wpt)=>{openNoteEditor(oid,key,wpt);noteAction('note-tab','txt')}});
if(PH())PH().bind({db:()=>db,online:()=>!!db&&!SIMOFF&&navigator.onLine!==false&&net.state!=='auth'&&net.state!=='local',onChange:()=>{renderPill();const sb=document.getElementById('syncbody');if(sb)sb.innerHTML=syncDetails()}});
themeApply(themeGet());try{window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change',()=>{if(themeGet()==='auto')themeApply('auto')})}catch(e){}
rebuild();render();initDb();
checkOffline();if('serviceWorker' in navigator){navigator.serviceWorker.ready.then(()=>setTimeout(checkOffline,500)).catch(()=>{});navigator.serviceWorker.addEventListener('controllerchange',()=>setTimeout(checkOffline,500))}
setInterval(()=>{if(off.ready!==true)checkOffline()},15000);
setInterval(()=>{const r=document.querySelector('.orail');if(!r||document.hidden)return;const c=r.querySelector('.r-clk');if(c)c.innerHTML=nowHM()+'<small>Z</small>';
  const o=ofpOf(r.dataset.rail);if(o&&r.querySelector('[data-act="rail-undo"]')&&!railUndoOn(o))railSync()},5000);
setInterval(()=>{const b=document.querySelector('.nowrow [data-act="ofp-atc"]');if(!b||document.hidden)return;
  const ae=document.activeElement;if(ae&&ae.matches&&ae.matches('textarea,select,input:not(.npad):not([type=checkbox]):not([type=radio]):not([type=button])'))return;
  if(document.querySelector('#sheet:not([hidden])'))return;const dk=document.getElementById('akdock');if(dk&&!dk.hidden)return;
  const [oid,key]=b.dataset.id.split('|');if(!/^w\d+_note$/.test(key))return;const o=ofpOf(oid);if(!o)return;
  const i=ofpNowIdx(o);if(i>=0&&'w'+i+'_note'!==key)render()},30000);
})();
