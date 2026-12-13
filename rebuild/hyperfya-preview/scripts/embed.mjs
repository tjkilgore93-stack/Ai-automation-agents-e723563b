import fs from 'node:fs'
const files={}
for(const name of fs.readdirSync('ui',{recursive:true}))if(fs.statSync('ui/'+name).isFile())files['/'+name]=fs.readFileSync('ui/'+name,'utf8')
fs.writeFileSync('worker/index.js','const files='+JSON.stringify(files)+'\n'+fs.readFileSync('handler.mjs','utf8'))
