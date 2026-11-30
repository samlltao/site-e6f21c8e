// Demucs v4 ONNX/WebAssembly browser port, pinned and integrity checked.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
const upstream = 'https://raw.githubusercontent.com/bengfarrell/demucs-wasm/35c8bd5b74c56f630082058179cd8f57cb192fb2/';
const assets = [
  {
    "path": "demucs_onnx_simd.js",
    "sha256": "4413ebc766b9b71efc2b73d5efdcd2950072ce56705affdffc4847e736be0226",
    "size": 77511
  },
  {
    "path": "demucs_onnx_simd.wasm",
    "sha256": "8dcb4329b49d1939a6691e008669feffadb40618b65f1bbd9929cea5880e935d",
    "size": 1120550
  },
  {
    "path": "models/htdemucs.ort.gzipped",
    "sha256": "ace5c2fa0e582b70db50b3cf8fc2cde4eff45e29c41ac6a0f1a76af703aa6c7a",
    "size": 54471499
  },
  {
    "path": "LICENSE",
    "sha256": "5b3b582f72b80df3ad01130fbfa53df0a8ae14289134528e19a7f52200c69c5d",
    "size": 1068
  }
];
const output = 'dist/runtime/demucs';
const cache = '.cache/demucs';
const limit = 20 * 1024 * 1024;
await Promise.all([mkdir(output,{recursive:true}),mkdir(cache,{recursive:true})]);
for(const {path,sha256,size} of assets){
  const name = path.split('/').at(-1);
  const matches = data => data.length === size && createHash('sha256').update(data).digest('hex') === sha256;
  let data = await readFile(cache+'/'+name).catch(()=>null);
  if(!data || !matches(data)){
    const response = await fetch(upstream+path,{signal:AbortSignal.timeout(120000)});
    if(!response.ok) throw new Error('Demucs asset fetch failed: '+name+' ('+response.status+')');
    data = Buffer.from(await response.arrayBuffer());
    if(!matches(data)) throw new Error('Demucs asset integrity check failed: '+name);
    await writeFile(cache+'/'+name,data);
  }
  if(data.length <= limit) await writeFile(output+'/'+name,data);
  else for(let start=0,i=0;start<data.length;start+=limit,i++) await writeFile(output+'/'+name+'.'+i,data.subarray(start,start+limit));
}
await writeFile(output+'/manifest.json',JSON.stringify(Object.fromEntries(assets.map(({path,size,sha256})=>[path.split('/').at(-1),{size,sha256,parts:size>limit?Math.ceil(size/limit):0}]))));
