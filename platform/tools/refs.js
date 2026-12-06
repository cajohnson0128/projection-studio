const acorn=require('acorn'),walk=require('acorn-walk'),fs=require('fs');
const src=fs.readFileSync(process.argv[2],'utf8');const model=fs.readFileSync('src-model.js','utf8');
const mk=new Set([...model.matchAll(/^\/\/ (\S+) /gm)].map(m=>m[1]));
const own=new Set([...src.matchAll(/^\/\/ (\S+) /gm)].map(m=>m[1]));
// strip comment headers and parse each decl separately
const used=new Set();src.split(/\n\n(?=\/\/ )/).forEach(p=>{const body=p.replace(/^\/\/[^\n]*\n/,'');let code=body;if(/^\w+=/.test(code))code='var '+code;try{walk.full(acorn.parse(code,{ecmaVersion:'latest'}),n=>{if(n.type==='Identifier')used.add(n.name)})}catch(e){console.error('parse fail',p.slice(0,60),e.message)}});
console.log('from model closure:',[...used].filter(x=>mk.has(x)&&!own.has(x)).join(' '));
