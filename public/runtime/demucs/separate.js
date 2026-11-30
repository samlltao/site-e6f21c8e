/* Adapter for bengfarrell/demucs-wasm (MIT, license beside the runtime).
 * The model takes stereo 44.1 kHz PCM and returns drums, bass, other and vocals. */
const rate = 44100;
const weightsBytes = 54471499;
let started = false;

async function downloadWeights() {
  const bytes = new Uint8Array(weightsBytes);
  let offset = 0;
  for (let part = 0; part < 3; part++) {
    const response = await fetch(`htdemucs.ort.gzipped.${part}`);
    if (!response.ok || !response.body) throw new Error('download');
    const reader = response.body.getReader();
    for (;;) {
      const {value, done} = await reader.read();
      if (done) break;
      bytes.set(value, offset);
      offset += value.length;
      self.postMessage({type:'download', loaded:offset, total:weightsBytes});
    }
  }
  if (offset !== weightsBytes) throw new Error('download');
  return bytes;
}

async function separate(left, right) {
  let stage = 'download';
  try {
    const weights = await downloadWeights();
    stage = 'model';
    self.postMessage({type:stage});
    importScripts('demucs_onnx_simd.js');
    const model = await libdemucs();
    const pointer = model._malloc(weights.length);
    if (!pointer) throw new Error('allocation');
    try {
      model.HEAPU8.set(weights, pointer);
      model._modelInit(pointer, weights.length);
    } finally { model._free(pointer); }
    stage = 'separate';
    const length = left.length;
    const voice = [new Float32Array(length), new Float32Array(length)];
    const backing = [new Float32Array(length), new Float32Array(length)];
    const block = rate * 12;
    const context = rate;
    const capacity = Math.min(length, block + 2 * context);
    const pointers = [];
    try {
      for(let i=0; i<10; i++) {
        const ptr = model._malloc(capacity * 4);
        if (!ptr) throw new Error('allocation');
        pointers.push(ptr);
      }
      self.postMessage({type:stage, done:0, total:length});
      for (let start=0; start<length; start+=block) {
        const end = Math.min(length, start + block);
        const from = Math.max(0, start - context);
        const to = Math.min(length, end + context);
        const count = to - from;
        model.HEAPF32.set(left.subarray(from,to), pointers[0] / 4);
        model.HEAPF32.set(right.subarray(from,to), pointers[1] / 4);
        model._modelDemixSegment(pointers[0], pointers[1], count, ...pointers.slice(2), 0,0,0,0, 0,1,0);
        const heap = model.HEAPF32;
        for (let ch=0; ch<2; ch++) {
          const [drums,bass,other,vocals] = [2,4,6,8].map(i => pointers[i+ch]/4);
          for (let j=start; j<end; j++) {
            const i=j-from;
            const v=heap[vocals+i], b=heap[drums+i]+heap[bass+i]+heap[other+i];
            if (!Number.isFinite(v) || !Number.isFinite(b)) throw new Error('output');
            voice[ch][j]=v;
            backing[ch][j]=b;
          }
        }
        self.postMessage({type:stage, done:end, total:length});
      }
    } finally { for(const ptr of pointers) model._free(ptr); }
    self.postMessage({type:'done', voice, backing}, [...voice,...backing].map(channel=>channel.buffer));
  } catch {
    self.postMessage({type:'error', stage});
  } finally { self.close(); }
}

self.onmessage = ({data:{left,right}}) => {
  if (started || !(left instanceof Float32Array) || !(right instanceof Float32Array) || !left.length || left.length !== right.length) return;
  started = true;
  void separate(left,right);
};
