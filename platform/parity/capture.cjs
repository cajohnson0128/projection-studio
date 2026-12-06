// Parity capture: runs the CURRENT tool (standalone build) in a headless browser and writes its full
// year-by-year results for every reference client to fixtures/*.json. The rebuilt engine must reproduce these.
// Usage: node capture.js <standalone.html> <testorgs dir> <out dir>
const {chromium}=require('playwright');const fs=require('fs');const path=require('path');
const [SRC,ORGS,OUT]=process.argv.slice(2);
const tmp=path.join(OUT,'_capture-page.html');fs.mkdirSync(OUT,{recursive:true});
let html=fs.readFileSync(SRC,'utf8');const hook='IAM.info=k=>D[k];';
if(!html.includes(hook))throw new Error('hook point not found');
html=html.replace(hook,hook+'IAM._M=()=>model();IAM._S=()=>S;IAM._D=()=>D;IAM._ports=()=>ports();IAM._penCF=(d,n)=>penCF(d,shockP(d),n);IAM._mix=(q,k)=>mixOf(q,k);IAM._li=(k)=>linkInFlows(D[k],k,HZ());IAM._inr=k=>linkIn(k).reduce((a,x)=>a+(+x.l.inrcv||0),0);');fs.writeFileSync(tmp,html);
const clean=o=>JSON.parse(JSON.stringify(o,(k,v)=>typeof v==='number'&&!isFinite(v)?String(v):v));
(async()=>{const b=await chromium.launch();const p=await b.newPage();const errs=[];p.on('pageerror',e=>errs.push(e.message));
 await p.goto('file://'+path.resolve(tmp)+'#intake');await p.evaluate(()=>localStorage.clear());await p.reload();await p.waitForTimeout(500);
 const refs=[];
 const VARS={h10:{horizon:10},shock:{shk:{eq:3,rate:2,rev:2,cost:1,give:2,grant:2,debt:1,hit:2}},infl3:{shk:{infl:2},shlen:3},hitc:{shk:{hit:'c',eq:'c'},shkc:{hit:5000,eq:-0.15},hitYr:2028},wb:{meth:'workbook'},nosweep:{sweep:0},bsh:{bshock:0.1},detail:{detail:true},hybrid:{spend:'hybrid'},incomeRule:{spend:'income'},cust:{case:'down',downShare:true,shock:60,floor:150,capex:9000,share:0.4}};
 const dump=async(id,vars)=>{const out={id,cases:{}};const list=['base','down','up'].map(c=>[c,{case:c}]).concat(vars?Object.entries(VARS):[]);for(const [c,ov] of list){out.cases[c]=await p.evaluate(([ov])=>{const S=IAM._S();const keep=JSON.parse(JSON.stringify(S));Object.assign(S,ov);try{const M=IAM._M();
   const PL=IAM._ports(),d=M.d;const settings=JSON.parse(JSON.stringify(S));
   const pools=(d.pools||[]).filter(q=>+q.bal>0).map(q=>({id:q.id,cur:IAM._mix(q,'cur'),rec:IAM._mix(q,'rec')}));
   return{settings,ports:{linked:!!PL.linked,list:PL.map(p=>({n:p.n,w:p.w,st:p.st,stress:p.stress,grp:p.grp,dur:p.dur,fee:p.fee}))},penCF:IAM._penCF(d,M.shlen),poolMixes:pools,linkIn:IAM._li(S.client).a,linkRecv:IAM._inr(S.client),clientKeys:Object.keys(IAM._D()),client:M.d,ops:M.ops,res:M.res.map(r=>({n:r.p.n,st:r.p.st,fee:r.p.fee,rows:r.rows,inc5:r.inc5,breach:r.breach,peak:r.peak,open:r.open}))}}finally{for(const k in ov)delete S[k];Object.assign(S,keep)}},[ov]).catch(e=>({err:String(e)}))}
   await p.evaluate(()=>{IAM._S().case='base'});fs.writeFileSync(path.join(OUT,id+'.json'),JSON.stringify(clean(out)));refs.push(id)};
 // built-in samples
 await p.click('#in-demo');await p.waitForTimeout(900);await dump('larkspur',1);
 await p.goto('file://'+path.resolve(tmp)+'#intake');await p.evaluate(()=>localStorage.clear());await p.reload();await p.waitForTimeout(500);
 await p.click('#in-sample');await p.waitForTimeout(900);await dump('caldwell');
 for(const f of fs.readdirSync(ORGS).filter(f=>f.endsWith('.json')).sort()){const j=JSON.parse(fs.readFileSync(path.join(ORGS,f),'utf8'));
  await p.evaluate(j=>{if(j.linked)Object.keys(j.linked).forEach(x=>IAM.putClient(x,j.linked[x]));IAM.putClient(j.key,j.data);IAM.pick(j.key)},j);await p.waitForTimeout(300);
  await dump(f.replace('-studio-client.json','').toLowerCase(),/01|06|05|09/.test(f))}
 fs.unlinkSync(tmp);fs.writeFileSync(path.join(OUT,'_index.json'),JSON.stringify({source:path.basename(SRC),at:new Date().toISOString(),refs,errors:errs},null,1));
 console.log('captured',refs.length,'clients; page errors:',errs.length);await b.close()})();
