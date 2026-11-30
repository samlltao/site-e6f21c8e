export const SEPARATION_RATE = 44100;
export type Stereo = [Float32Array, Float32Array];

/** Sample-aligned 16-bit stereo PCM. Each result keeps every decoded frame. */
export function wavBlob([left, right]: Stereo, frequency = SEPARATION_RATE): Blob {
  if (left.length !== right.length) throw new RangeError('Unaligned channels');
  const size = left.length * 4;
  const bytes = new ArrayBuffer(44 + size);
  const view = new DataView(bytes);
  const tag = (offset: number, word: string) => {
    for (let i = 0; i < word.length; i++) view.setUint8(offset+i, word.charCodeAt(i));
  };
  tag(0,'RIFF'); view.setUint32(4, size+36, true); tag(8,'WAVE'); tag(12,'fmt ');
  view.setUint32(16,16,true); view.setUint16(20,1,true); view.setUint16(22,2,true);
  view.setUint32(24,frequency,true); view.setUint32(28,frequency*4,true);
  view.setUint16(32,4,true); view.setUint16(34,16,true); tag(36,'data'); view.setUint32(40,size,true);
  for (let i=0; i<left.length; i++) {
    const a = Math.max(-1,Math.min(1,left[i]));
    const b = Math.max(-1,Math.min(1,right[i]));
    view.setInt16(44+i*4,Math.round(a*(a<0?32768:32767)),true);
    view.setInt16(46+i*4,Math.round(b*(b<0?32768:32767)),true);
  }
  return new Blob([bytes],{type:'audio/wav'});
}

/** Aggregate the peak envelope from the computed audio. */
export function peakEnvelope([left,right]: Stereo, columns=128): number[] {
  return Array.from({length:columns},(_,col)=>{
    const from=Math.floor(col*left.length/columns);
    const to=Math.floor((col+1)*left.length/columns);
    let peak=0;
    for(let i=from;i<to;i++) peak=Math.max(peak,Math.abs(left[i]),Math.abs(right[i]));
    return Math.min(1,peak);
  });
}
