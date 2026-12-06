// The current build's main script: the largest <script> block of the standalone page (BUILD env var).
const fs=require('fs');const s=fs.readFileSync(process.env.BUILD||'/tmp/claude-0/sa.html','utf8');
let best='';for(const m of s.matchAll(/<script>([\s\S]*?)<\/script>/g))if(m[1].length>best.length)best=m[1];
module.exports={js:best};
