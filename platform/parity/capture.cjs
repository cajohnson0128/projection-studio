// Parity capture: runs the CURRENT tool (standalone build) in a headless browser and writes its full
// year-by-year results for every reference client to fixtures/*.json. The rebuilt engine must reproduce these.
// Usage: node capture.js <standalone.html> <testorgs dir> <out dir>
const {chromium}=require('playwright');const fs=require('fs');const path=require('path');
const [SRC,ORGS,OUT]=process.argv.slice(2);
const tmp=path.join(OUT,'_capture-page.html');fs.mkdirSync(OUT,{recursive:true});
let html=fs.readFileSync(SRC,'utf8');const hook='IAM.info=k=>D[k];';
const hook2='IAM.propCmp=k=>';if(!html.includes(hook)||html.split(hook2).length!==2)throw new Error('hook point not found');
html=html.replace(hook2,"IAM._prop=k=>{const st=stateFor(k);return{st,set:{sl:SETS[st.cma].sl,C:SETS[st.cma].C},curOk:mixCalc(st,'cur').ok}};IAM._ref=()=>({blends:BLENDS,baseSet:FC_SLEEVES,stressDefaults:STRESS1});IAM._setSt=(k,st)=>{ALL.by[k]=st};IAM._ws=()=>{const D=IAM._D(),props={},sets={};for(const k in D){const st=stateFor(k);props[k]=JSON.parse(JSON.stringify(st));sets[st.cma]={sl:SETS[st.cma].sl,C:SETS[st.cma].C}}return{proposals:props,sets}};IAM._mcRun=mcRun;IAM._mixCalc=(k,side)=>mixCalc(stateFor(k),side);IAM._stressOf=m=>stressOf(m);IAM._STRESS=()=>STRESS;IAM._WB2FC=WB2FC;"+hook2);
html=html.replace(hook,hook+'IAM._M=()=>model();IAM._S=()=>S;IAM._D=()=>D;IAM._ports=()=>ports();IAM._penCF=(d,n)=>penCF(d,shockP(d),n);IAM._mix=(q,k)=>mixOf(q,k);IAM._li=(k)=>linkInFlows(D[k],k,HZ());IAM._psIx=k=>psIx(k);IAM._P=()=>P;IAM._inr=k=>linkIn(k).reduce((a,x)=>a+(+x.l.inrcv||0),0);');fs.writeFileSync(tmp,html);
const clean=o=>JSON.parse(JSON.stringify(o,(k,v)=>typeof v==='number'&&!isFinite(v)?String(v):v));
(async()=>{const b=await chromium.launch();const p=await b.newPage();const errs=[];p.on('pageerror',e=>errs.push(e.message));
 await p.goto('file://'+path.resolve(tmp)+'#intake');await p.evaluate(()=>localStorage.clear());await p.reload();await p.waitForTimeout(500);
 const refs=[];
 const VARS={h10:{horizon:10},shock:{shk:{eq:3,rate:2,rev:2,cost:1,give:2,grant:2,debt:1,hit:2}},infl3:{shk:{infl:2},shlen:3},hitc:{shk:{hit:'c',eq:'c'},shkc:{hit:5000,eq:-0.15},hitYr:2028},wb:{meth:'workbook'},nosweep:{sweep:0},bsh:{bshock:0.1},detail:{detail:true},hybrid:{spend:'hybrid'},incomeRule:{spend:'income'},cust:{case:'down',downShare:true,shock:60,floor:150,capex:9000,share:0.4}};
 const dump=async(id,vars)=>{const out={id,cases:{}};const list=['base','down','up'].map(c=>[c,{case:c}]).concat(vars?Object.entries(VARS):[]);for(const [c,ov] of list){out.cases[c]=await p.evaluate(([ov])=>{const S=IAM._S();const keep=JSON.parse(JSON.stringify(S));Object.assign(S,ov);try{const M=IAM._M();
   const PL=IAM._ports(),d=M.d;const ht={all:IAM.htAll(),rank:IAM.htRank()};const settings=JSON.parse(JSON.stringify(S));
   const pools=(d.pools||[]).filter(q=>+q.bal>0).map(q=>({id:q.id,cur:IAM._mix(q,'cur'),rec:IAM._mix(q,'rec')}));
   return{ht,settings,ports:{linked:!!PL.linked,list:PL.map(p=>JSON.parse(JSON.stringify(p)))},penCF:IAM._penCF(d,M.shlen),poolMixes:pools,linkIn:IAM._li(S.client).a,linkRecv:IAM._inr(S.client),clientKeys:Object.keys(IAM._D()),client:M.d,ops:M.ops,res:M.res.map(r=>({n:r.p.n,st:r.p.st,fee:r.p.fee,rows:r.rows,inc5:r.inc5,breach:r.breach,peak:r.peak,open:r.open}))}}finally{for(const k in ov)delete S[k];Object.assign(S,keep)}},[ov]).catch(e=>({err:String(e)}))}
   out.ws=await p.evaluate(()=>({clients:IAM._D(),simplePorts:IAM._P(),...IAM._ws()}));
   out.pension=await p.evaluate(()=>{const d=IAM.info(IAM._S().client),pick=R=>R?JSON.parse(JSON.stringify(R)):null;const o={cmaFC:IAM.cmaFC(),pen:d.pen||null,opeb:d.opeb||null,penResult:pick(IAM.penResult(d)),opebResult:pick(IAM.opebResult(d)),contrib:[]};
    for(const sh of [{eq:0,rate:0,shlen:1,N:10},{eq:-.2,rate:.01,shlen:1,N:10},{eq:-.35,rate:.02,shlen:3,N:5}])o.contrib.push({o:sh,net:IAM.penContribNet(d,sh),gross:IAM.penContrib(d,sh)});return o});
   out.prop=await p.evaluate(()=>{const k=IAM._S().client,ix=IAM._psIx(k);return{ix:ix===undefined?null:ix,...IAM._prop(k),out:IAM.prop(k,ix)}});
   await p.evaluate(()=>{IAM._S().case='base'});fs.writeFileSync(path.join(OUT,id+'.json'),JSON.stringify(clean(out)));refs.push(id)};
 // built-in samples
 await p.click('#in-demo');await p.waitForTimeout(900);await dump('larkspur',1);
 await p.goto('file://'+path.resolve(tmp)+'#intake');await p.evaluate(()=>localStorage.clear());await p.reload();await p.waitForTimeout(500);
 await p.click('#in-sample');await p.waitForTimeout(900);await dump('caldwell');
 // proposal variants (pure portfolio math), built from the Larkspur and Caldwell proposals
 await p.evaluate(()=>0);const pv=[];
 for(const who of ['in-demo','in-sample']){await p.goto('file://'+path.resolve(tmp)+'#intake');await p.evaluate(()=>localStorage.clear());await p.reload();await p.waitForTimeout(500);await p.click('#'+who);await p.waitForTimeout(900);
  pv.push(...await p.evaluate((who)=>{const k=IAM._S().client,base=JSON.parse(JSON.stringify(IAM._prop(k).st)),out=[];
   const V={asis:s=>s,weights:s=>{s.basis='weights';if(!(s.W[0].reduce((a,b)=>a+b,0)>0.99)){const n=s.W[0].length;s.W[0]=s.W[1].slice()}},cmp2:s=>{s.cmp=2},curRef:s=>{s.curRef=true;s.basis='weights';s.W[0]=s.W[2].slice()},
    unclass:s=>{s.H.rows=(s.H.rows||[]).concat([{id:'X1',desc:'Mystery fund',mv:250000,sl:'',er:0.01}])},badRow:s=>{s.H.rows=(s.H.rows||[]).concat([{id:'X2',desc:'Bad',mv:-5,sl:'FC-CASH'}])},
    blends:s=>{s.basis='holdings';s.H={stmt:null,rows:[{id:'A',desc:'LC blend',mv:600000,sl:'BL:LC',er:0.0005},{id:'B',desc:'Core',mv:400000,sl:'BL:CORE'},{id:'C',desc:'Pool fund',mv:100000,sl:'FC-CASH',pool:'zz'}]}},
    recHold:s=>{s.rbasis='holdings';s.HR={stmt:null,rows:[{id:'R1',desc:'Rec eq',mv:700000,sl:'FC-LCG',er:0.0004},{id:'R2',desc:'Rec bd',mv:300000,sl:'FC-GOV',er:0.0004}]}},
    stmtOff:s=>{s.H.stmt=12345},noFee:s=>{s.H.rows=(s.H.rows||[]).map(h=>({...h,er:NaN}))},slots:s=>{s.__ix=[0,1,2,3]},badW:s=>{s.W[1]=s.W[1].map(x=>x*1.1)}};
   for(const [vn,f] of Object.entries(V)){const st=JSON.parse(JSON.stringify(base));f(st);const ix=st.__ix||null;delete st.__ix;IAM._setSt(k,st);let o;try{o=IAM.prop(k,ix||undefined)}catch(e){o={err:String(e)}}
    out.push({id:who+'/'+vn,st:JSON.parse(JSON.stringify(IAM._prop(k).st)),ix,curOk:IAM._prop(k).curOk,set:IAM._prop(k).set,out:o})}
   IAM._setSt(k,base);return out},who))}
 const mc=await p.evaluate(()=>{const out=[];const P=[{n:'A',r:.07,v:.12,cost:.004},{n:'B',r:.055,v:.08,cost:.002},{n:'C',r:.09,v:.2,cost:0}];
   const O=[{yrs:10,n:2000,pct:.045,infl:.025,start:1e6},{yrs:5,n:1000,pct:.05,infl:.03,start:2.5e7,h0:[.9,.95,1],nAvg:3},{yrs:20,n:500,pct:.04,infl:.02,start:5e5,h0:[1.1,1],nAvg:5}];
   O.forEach(o=>out.push({ps:P,o,res:IAM._mcRun(P,o).map(r=>({...r}))}));return out});
 fs.writeFileSync(path.join(OUT,'_montecarlo.json'),JSON.stringify(clean(mc)));
 const sx=await p.evaluate(()=>{const out=[];const k=IAM._S().client;for(const side of ['cur','rec']){const m=IAM._mixCalc(k,side);if(m.ok)out.push({side,sub:m.sub.map(x=>({id:x.id,n:x.n,w:x.w})),res:IAM._stressOf(m)})}
   out.push({side:'mixed',sub:[{id:'EQ-LC',n:'wb lc',w:.4},{id:'FC-GOV',n:'gov',w:.3},{id:'PR-EQ',n:'pe',w:.2},{id:'ZZ',n:'none',w:.1}],res:IAM._stressOf({sub:[{id:'EQ-LC',n:'wb lc',w:.4},{id:'FC-GOV',n:'gov',w:.3},{id:'PR-EQ',n:'pe',w:.2},{id:'ZZ',n:'none',w:.1}]})});
   return{table:IAM._STRESS(),wb2fc:IAM._WB2FC,cases:out}});
 fs.writeFileSync(path.join(OUT,'_stress.json'),JSON.stringify(clean(sx)));
 fs.writeFileSync(path.join(OUT,'_proposal-variants.json'),JSON.stringify({ref:await p.evaluate(()=>IAM._ref()),cases:clean(pv)}));
 for(const f of fs.readdirSync(ORGS).filter(f=>f.endsWith('.json')).sort()){const j=JSON.parse(fs.readFileSync(path.join(ORGS,f),'utf8'));
  await p.evaluate(j=>{if(j.linked)Object.keys(j.linked).forEach(x=>IAM.putClient(x,j.linked[x]));IAM.putClient(j.key,j.data);IAM.pick(j.key)},j);await p.waitForTimeout(300);
  await dump(f.replace('-studio-client.json','').toLowerCase(),/01|06|05|09/.test(f))}
 // insurance records (test organizations and their captives) and the built-in pension / captive examples
 const insAll=await p.evaluate(()=>{const D=IAM._D();return Object.keys(D).filter(k=>D[k].ins).map(k=>({key:k,name:D[k].name,ins:D[k].ins,res:JSON.parse(JSON.stringify(IAM.insResult(D[k])))}))});
 await p.goto('file://'+path.resolve(tmp)+'#intake');await p.evaluate(()=>localStorage.clear());await p.reload();await p.waitForTimeout(500);await p.click('#in-demo');await p.waitForTimeout(900);
 await p.goto('file://'+path.resolve(tmp)+'#n-inputs');await p.waitForTimeout(500);let penEx=null;if(await p.$('#pen-ex')){await p.click('#pen-ex');await p.waitForTimeout(1200);penEx=await p.evaluate(()=>{const d=IAM.info(IAM.client());return{pen:d.pen,res:JSON.parse(JSON.stringify(IAM.penResult(d)))}})}
 await p.goto('file://'+path.resolve(tmp)+'#i-decide');await p.waitForTimeout(500);let insEx=null;if(await p.$('[data-insnew=capex]')){await p.click('[data-insnew=capex]');await p.waitForTimeout(1500);insEx=await p.evaluate(()=>{const d=IAM.info(IAM.client());return{key:'capex',ins:d.ins,res:JSON.parse(JSON.stringify(IAM.insResult(d)))}})}
 const cmaFC=await p.evaluate(()=>IAM.cmaFC());
 fs.writeFileSync(path.join(OUT,'_reviews.json'),JSON.stringify(clean({cmaFC,insurance:insAll.concat(insEx?[insEx]:[]),pensionExample:penEx})));
 fs.unlinkSync(tmp);fs.writeFileSync(path.join(OUT,'_index.json'),JSON.stringify({source:path.basename(SRC),at:new Date().toISOString(),refs,errors:errs},null,1));
 console.log('captured',refs.length,'clients; page errors:',errs.length);await b.close()})();
