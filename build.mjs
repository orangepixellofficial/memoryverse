import fs from 'node:fs';
import { Script } from 'node:vm';
const html=fs.readFileSync('src/index.html','utf8'),art=JSON.parse(fs.readFileSync('src/art.json','utf8')),server=fs.readFileSync('src/supabase-bucket.mjs','utf8')+'\n'+fs.readFileSync('src/server.mjs','utf8');
new Script(html.split('<script>')[1].split('</script>')[0],{filename:'client.js'});
fs.mkdirSync('dist/server',{recursive:true});
fs.writeFileSync('dist/server/index.js','const HTML='+JSON.stringify(html)+';\nconst ART='+JSON.stringify(art)+';\n'+server);
console.log('Built MemoryVerse.');
