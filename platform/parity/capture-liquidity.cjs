// Parity capture for liquidity: the current tool's liquidity tiers (tierCalc) and "all pools together in
// one bad year" (omTogether), for every reference client, every stress, current and recommended.
// Usage: node capture-liquidity.cjs <standalone.html> <testorgs dir> <out dir>   → <out>/_liquidity.json
const {chromium}=require('playwright');const fs=require('fs');const path=require('path');
const [SRC,ORGS,OUT]=process.argv.slice(2);
const tmp=path.join(OUT,'_capture-liq.html');
let html=fs.readFileSync(SRC,'utf8');const hook='IAM.info=k=>D[k];';if(html.split(hook).length!==2)throw new Error('hook point not found');
html=html.replace(hook,hook+`IAM._liq=(ri,stress,ov)=>{const d=D[S.client],keepS=JSON.parse(JSON.stringify(S));Object.assign(S,ov||{});d.tiers=d.tiers||{};const keep=d.tiers.stress;if(stress)d.tiers.stress=stress;
 try{const M=model(),T=tierCalc(M,ri),strip=({d,r,rs,Ms,P,...x})=>({...x,P:P.map(p=>({id:p.q.id,t:p.t,bal:p.bal,liq:p.liq,cap:p.cap,mx:p.mx})),rOpen:r.open,rName:r.p.n});
  return{T:strip(T),head:tierHead(T),calls:tierCalls(M,ri)}}finally{d.tiers.stress=keep;for(const k in S)delete S[k];Object.assign(S,keepS)}};
 IAM._omTog=w=>{const o=omTogether(S.client,w);if(!o)return null;return JSON.parse(JSON.stringify({...o,rows:o.rows.map(({q,...r})=>({...r,qid:q&&q.id}))}))};
 IAM._tstress=()=>TSTRESS();IAM._combos=()=>COMBOS;IAM._S2=()=>S;IAM._D2=()=>D;`);
fs.writeFileSync(tmp,html);
const clean=o=>JSON.parse(JSON.stringify(o,(k,v)=>typeof v==='number'&&!isFinite(v)?String(v):v));
(async()=>{const b=await chromium.launch();const p=await b.newPage();const errs=[];p.on('pageerror',e=>errs.push(e.message));
 const fresh=async()=>{await p.goto('file://'+path.resolve(tmp)+'#intake');await p.evaluate(()=>localStorage.clear());await p.reload();await p.waitForTimeout(500)};
 const out={combos:null,clients:[]};
 const dump=async id=>{out.clients.push(await p.evaluate(id=>{const S=IAM._S2(),k=S.client,d=IAM._D2()[k],o={id,key:k,tiers:d.tiers||null,cases:[],together:{cur:IAM._omTog('cur'),rec:IAM._omTog('rec')}};
   if(!d.port&&!(d.pools||[]).length)return o;
   for(const st of IAM._tstress())for(const ri of [0,1])o.cases.push({stress:st,ri,ov:null,...IAM._liq(ri,st)});
   for(const [n,ov] of [['down',{case:'down'}],['wb',{meth:'workbook'}],['floor150',{floor:150,sweep:200}],['h10',{horizon:10}]])o.cases.push({stress:'gfc',ri:1,ov,name:n,...IAM._liq(1,'gfc',ov)});
   return o},id))};
 await fresh();await p.click('#in-demo');await p.waitForTimeout(900);out.combos=await p.evaluate(()=>IAM._combos());await dump('larkspur');
 await fresh();await p.click('#in-sample');await p.waitForTimeout(900);await dump('caldwell');
 for(const f of fs.readdirSync(ORGS).filter(f=>f.endsWith('.json')).sort()){const j=JSON.parse(fs.readFileSync(path.join(ORGS,f),'utf8'));
  await p.evaluate(j=>{if(j.linked)Object.keys(j.linked).forEach(x=>IAM.putClient(x,j.linked[x]));IAM.putClient(j.key,j.data);IAM.pick(j.key)},j);await p.waitForTimeout(300);
  await dump(f.replace('-studio-client.json','').toLowerCase())}
 fs.unlinkSync(tmp);out.errors=errs;fs.writeFileSync(path.join(OUT,'_liquidity.json'),JSON.stringify(clean(out)));
 console.log('liquidity captured',out.clients.length,'clients,',out.clients.reduce((a,c)=>a+c.cases.length,0),'cases; page errors:',errs.length,errs.slice(0,3));await b.close()})();
