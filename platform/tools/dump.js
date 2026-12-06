const fs=require('fs');const {js}=require('./build-js.js');
const L=JSON.parse(fs.readFileSync('deps-'+process.argv[2]+'.json'));L.sort((a,b)=>a.s-b.s);
fs.writeFileSync('src-'+process.argv[2]+'.js',L.map(x=>`// ${x.k} [${x.scope}] ${x.kind}\n`+js.slice(x.s,x.e)).join('\n\n'));
