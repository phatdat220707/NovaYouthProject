import {readFile} from 'node:fs/promises';
import {parseEnv} from 'node:util';
// Read-only diagnostics: never prints credentials or sends the server secret.
const settings=parseEnv(await readFile(new URL('../.dev.vars',import.meta.url),'utf8'));
const url=settings.SUPABASE_URL?.replace(/\/$/,'');
const key=settings.SUPABASE_PUBLISHABLE_KEY;
if(!url||!key){console.error('Missing Supabase URL or publishable key. Fill .dev.vars privately.');process.exit(1);}
if(!/^https:\/\/[a-z0-9]+\.supabase\.co$/.test(url)||!key.startsWith('sb_publishable_')){
 console.error('Expected a Supabase project URL and a publishable key. No request sent.');process.exit(1);
}
for(const [name,path,expected] of [
 ['Email authentication','/auth/v1/settings',[200]],
 ['Public checked facilities','/rest/v1/bc_facilities?select=id&limit=1',[200]],
 ['Pending observations remain private','/rest/v1/bc_observations?select=id&limit=1',[401,403]],
 ['Photo records remain private','/rest/v1/bc_photos?select=id&limit=1',[401,403]],
]){
 try{
  const r=await fetch(url+path,{headers:{apikey:key},signal:AbortSignal.timeout(15000)});
  await r.body?.cancel();const ok=expected.includes(r.status);
  console.log(`${ok?'PASS':'FAIL'} ${name}: HTTP ${r.status}`);if(!ok)process.exitCode=1;
 }catch{console.error(`FAIL ${name}: connection unavailable. Check project status in Supabase Dashboard.`);process.exitCode=1;}
}
