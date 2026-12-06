const acorn=require('acorn'),walk=require('acorn-walk'),fs=require('fs');
const {js}=require('./build-js.js');
const ast=acorn.parse(js,{ecmaVersion:'latest',sourceType:'script'});
// top-level statements; blocks are scopes
const decls={};// name -> [{scope,start,end}]
const exprs=[];// top-level expression statements per scope
function collect(body,scope){body.forEach((st,i)=>{
 if(st.type==='FunctionDeclaration')(decls[st.id.name]=decls[st.id.name]||[]).push({scope,st});
 else if(st.type==='VariableDeclaration')st.declarations.forEach(d=>{if(d.id.type==='Identifier')(decls[d.id.name]=decls[d.id.name]||[]).push({scope,st:d,kind:st.kind});else if(d.id.type==='ObjectPattern'||d.id.type==='ArrayPattern'){walk.full(d.id,n=>{if(n.type==='Identifier')(decls[n.name]=decls[n.name]||[]).push({scope,st:d,kind:st.kind})})}});
 else if(st.type==='BlockStatement')collect(st.body,scope+'/'+i);
 else if(st.type==='ExpressionStatement')exprs.push({scope,st})})}
collect(ast.body,'');
console.log('blocks:',ast.body.map((b,i)=>b.type+':'+i+':'+(b.end-b.start)).join(' '));
const dup=Object.entries(decls).filter(([k,v])=>v.length>1).map(([k,v])=>k+'('+v.map(x=>x.scope).join(',')+')');console.log('dups',dup.length,dup.slice(0,40).join(' '));
function refs(node){const r=new Set();walk.full(node,n=>{if(n.type==='Identifier')r.add(n.name)});return r}
const root=process.argv[2]||'model';const seen=new Map();const q=[root];let size=0;
while(q.length){const n=q.shift();if(seen.has(n)||!decls[n])continue;const d=decls[n][0];seen.set(n,d);size+=d.st.end-d.st.start;for(const r of refs(d.st))if(!seen.has(r)&&decls[r])q.push(r)}
// mutation statements on lifted symbols (X.push(...), X.k=..., Object.assign(X,...))
const rootOf=n=>{while(n&&n.type==='MemberExpression')n=n.object;return n&&n.type==='Identifier'?n.name:null};
const UI=/\b(document|window|localStorage|addEventListener|innerHTML|render\w*)\b/;const extra=[];
for(let changed=true;changed;){changed=false;for(const x of exprs){if(x.used)continue;const e=x.st.expression;let r=null;
 if(e.type==='AssignmentExpression')r=rootOf(e.left);else if(e.type==='CallExpression'){if(e.callee.type==='MemberExpression'){r=rootOf(e.callee.object);if(r==='Object'&&e.arguments[0])r=rootOf(e.arguments[0])}}
 const code=js.slice(x.st.start,x.st.end);if(r&&seen.has(r)&&!UI.test(code)&&x.scope===seen.get(r).scope){x.used=1;changed=true;extra.push(x);size+=code.length;for(const id of refs(x.st))if(!seen.has(id)&&decls[id]){q.push(id)}
  while(q.length){const n=q.shift();if(seen.has(n)||!decls[n])continue;const d=decls[n][0];seen.set(n,d);size+=d.st.end-d.st.start;for(const rr of refs(d.st))if(!seen.has(rr)&&decls[rr])q.push(rr)}}}}
console.log('mutation statements included:',extra.length,extra.map(x=>js.slice(x.st.start,x.st.start+40).replace(/\n/g,' ')).join(' | '));
console.log(root,'needs',seen.size,'decls,',size,'chars');console.log([...seen.keys()].join(' '));
fs.writeFileSync('/tmp/claude-0/tools/deps-'+root+'.json',JSON.stringify([...seen.entries()].map(([k,d])=>({k,scope:d.scope,s:d.st.start,e:d.st.end,kind:d.kind||'function'})).concat(extra.map((x,i)=>({k:'_stmt'+i,scope:x.scope,s:x.st.start,e:x.st.end,kind:'stmt'})))));
