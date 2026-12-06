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
 else if(st.type==='ExpressionStatement'){const e=st.expression;if(e.type==='CallExpression'&&!e.arguments.length&&(e.callee.type==='ArrowFunctionExpression'||e.callee.type==='FunctionExpression')&&e.callee.body.type==='BlockStatement')collect(e.callee.body.body,scope+'/'+i+'iife');else exprs.push({scope,st})}})}
collect(ast.body,'');
console.log('blocks:',ast.body.map((b,i)=>b.type+':'+i+':'+(b.end-b.start)).join(' '));
const dup=Object.entries(decls).filter(([k,v])=>v.length>1).map(([k,v])=>k+'('+v.map(x=>x.scope).join(',')+')');console.log('dups',dup.length,dup.slice(0,40).join(' '));
function refs(node){const r=new Set();walk.full(node,n=>{if(n.type==='Identifier')r.add(n.name)});return r}
// scope-aware lookup: the declaration visible from scope `from` (deepest enclosing scope wins)
const inScope=(ds,from)=>from===ds||from.startsWith(ds+'/')||ds==='';
function look(n,from){const c=(decls[n]||[]).filter(d=>inScope(d.scope,from));if(!c.length)return null;return c.sort((a,b)=>b.scope.length-a.scope.length)[0]}
const root=process.argv[2]||'model';const rootDecl=(decls[root]||[]).sort((a,b)=>b.scope.length-a.scope.length)[0];
const seen=new Map();const q=rootDecl?[[root,rootDecl]]:[];let size=0;
const key=(n,d)=>n+'@'+d.scope;const seenK=new Set();
function visit(n,d){if(seenK.has(key(n,d)))return;seenK.add(key(n,d));if(seen.has(n)&&seen.get(n)!==d)console.error('WARNING name clash',n,seen.get(n).scope,d.scope);seen.set(n,d);size+=d.st.end-d.st.start;for(const r of refs(d.st)){const dd=look(r,d.scope);if(dd&&!seenK.has(key(r,dd)))q.push([r,dd])}}
while(q.length){const [n,d]=q.shift();visit(n,d)}
// mutation statements on lifted symbols (X.push(...), X.k=..., Object.assign(X,...))
const rootOf=n=>{while(n&&n.type==='MemberExpression')n=n.object;return n&&n.type==='Identifier'?n.name:null};
const UI=/\b(document|window|localStorage|addEventListener|innerHTML|textContent|classList|setAttribute|appendChild|render\w*)\b/;const extra=[];
for(let changed=true;changed;){changed=false;for(const x of exprs){if(x.used)continue;const e=x.st.expression;let r=null;
 if(e.type==='AssignmentExpression')r=rootOf(e.left);else if(e.type==='CallExpression'){if(e.callee.type==='MemberExpression'){r=rootOf(e.callee.object);if(r==='Object'&&e.arguments[0])r=rootOf(e.arguments[0])}}
 const code=js.slice(x.st.start,x.st.end);if(r&&seen.has(r)&&!UI.test(code)&&x.scope===seen.get(r).scope){x.used=1;changed=true;extra.push(x);size+=code.length;for(const id of refs(x.st)){const dd=look(id,x.scope);if(dd&&!seenK.has(key(id,dd)))q.push([id,dd])}
  while(q.length){const [n,d]=q.shift();visit(n,d)}}}}
console.log('mutation statements included:',extra.length,extra.map(x=>js.slice(x.st.start,x.st.start+40).replace(/\n/g,' ')).join(' | '));
console.log(root,'needs',seen.size,'decls,',size,'chars');console.log([...seen.keys()].join(' '));
fs.writeFileSync('/tmp/claude-0/tools/deps-'+root+'.json',JSON.stringify([...seen.entries()].map(([k,d])=>({k,scope:d.scope,s:d.st.start,e:d.st.end,kind:d.kind||'function'})).concat(extra.map((x,i)=>({k:'_stmt'+i,scope:x.scope,s:x.st.start,e:x.st.end,kind:'stmt'})))));
