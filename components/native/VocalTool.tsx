"use client";

import {useEffect, useRef, useState} from 'react';
import {peakEnvelope, SEPARATION_RATE, wavBlob, type Stereo} from '@/lib/audio/wav';
import type {uiStringsFor} from '@/lib/ui-strings';

type Track = 'original'|'voice'|'backing';
type Song = {name:string; pcm:Stereo};
type Result = Record<Track, {url:string; peaks:number[]}>;
const tracks:Track[] = ['original','voice','backing'];
const formatTime = (seconds:number) => `${Math.floor(seconds/60)}:${String(Math.floor(seconds)%60).padStart(2,'0')}`;

export default function VocalTool({s}:{s:ReturnType<typeof uiStringsFor>}) {
  const [song,setSong] = useState<Song>();
  const [stage,setStage] = useState('');
  const [progress,setProgress] = useState<number>();
  const [error,setError] = useState('');
  const [drag,setDrag] = useState(false);
  const [result,setResult] = useState<Result>();
  const [playing,setPlaying] = useState<Track>();
  const [position,setPosition] = useState(0);
  const [muted,setMuted] = useState(false);
  const exampleRequest = useRef<AbortController | null>(null);
  const retryExample = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const picker = useRef<HTMLButtonElement>(null);
  const worker = useRef<Worker|null>(null);
  const audio = useRef<HTMLAudioElement>(null);
  const active = useRef<Track | undefined>(undefined);
  const generation = useRef(0);
  const duration = song ? song.pcm[0].length/SEPARATION_RATE : 0;
  const busy = Boolean(stage);
  useEffect(() => () => { exampleRequest.current?.abort(); worker.current?.terminate(); generation.current++; },[]);
  useEffect(() => () => { if(result) tracks.forEach(track=>URL.revokeObjectURL(result[track].url)); },[result]);

  function reset() {
    exampleRequest.current?.abort();
    generation.current++;
    worker.current?.terminate(); worker.current=null;
    audio.current?.pause(); audio.current?.removeAttribute('src'); audio.current?.load();
    active.current=undefined;
    setSong(undefined); setResult(undefined); setStage(''); setPlaying(undefined); setPosition(0); setError(''); setProgress(undefined);
  }
  async function load(file?:File, example=false) {
    if(!file && !example) return;
    retryExample.current=example;
    reset();
    const run=generation.current;
    setStage(example?'example':'reading');
    let started = false;
    try {
      let name=file?.name;
      let bytes: ArrayBuffer;
      if(file) bytes=await file.arrayBuffer();
      else {
        const request=new AbortController();
        exampleRequest.current=request;
        const response=await fetch('/examples/already-there-excerpt.mp3',{signal:request.signal});
        if(!response.ok) throw new Error('Example unavailable');
        bytes=await response.arrayBuffer();
        if(run!==generation.current) return;
        name='Already There（15 秒节选）.mp3';
        setStage('reading');
      }
      const decoder=new OfflineAudioContext(2,1,SEPARATION_RATE);
      const buffer=await decoder.decodeAudioData(bytes);
      if(!buffer.length) throw new Error('Empty audio');
      if(run!==generation.current) return;
      const decoded: Song={name:name!, pcm:[buffer.getChannelData(0),buffer.getChannelData(Math.min(1,buffer.numberOfChannels-1))]};
      setSong(decoded);
      if(example) start(decoded);
    } catch { if(run===generation.current) setError(s.readError); }
    finally { if(run===generation.current) setStage(''); }
  }
  function cancel() {
    exampleRequest.current?.abort();
    generation.current++;
    worker.current?.terminate(); worker.current=null;
    setStage(''); setProgress(undefined); setError(s.canceled);
  }
  function start(decoded?:Song) {
    if(stage && !decoded) return;
    const source=decoded ?? song;
    if(!source) { if(retryExample.current) void load(undefined,true); else picker.current?.focus(); return; }
    audio.current?.pause(); active.current=undefined;
    setPosition(0); setPlaying(undefined); setResult(undefined); setError('');
    setProgress(undefined); setStage('download');
    const run=++generation.current;
    const fail=(message:string)=>{worker.current?.terminate();worker.current=null;setStage('');setError(message);};
    try {
      const job=new Worker('/runtime/demucs/separate.js');
      worker.current=job;
      job.onerror=()=>{if(run===generation.current)fail(s.modelError);};
      job.onmessage=({data})=>{
        if(run!==generation.current) return;
        if(data.type==='download') {setProgress(data.total>0 ? Math.min(20,Math.round(20*data.loaded/data.total)) : undefined);}
        if(data.type==='model') {setStage('init');setProgress(undefined);}
        if(data.type==='separate') {setStage('separate');setProgress(25+Math.round(70*data.done/data.total));}
        if(data.type==='error') fail(data.stage==='download'?s.downloadError:s.modelError);
        if(data.type==='done') {
          job.terminate(); worker.current=null;
          setStage('encode');setProgress(undefined);
          setTimeout(()=>{
            if(run!==generation.current) return;
            const make=(pcm:Stereo)=>({url:URL.createObjectURL(wavBlob(pcm)),peaks:peakEnvelope(pcm)});
            try {
              setResult({original:make(source.pcm),voice:make(data.voice),backing:make(data.backing)});
              setStage('');setProgress(100);
            } catch {fail(s.modelError);}
          },0);
        }
      };
      const [left,right]=source.pcm.map(channel=>channel.slice());
      job.postMessage({left,right},[left.buffer,right.buffer]);
    } catch {fail(s.modelError);}
  }
  async function toggle(track:Track) {
    const node=audio.current;
    if(!node || !result) return;
    if(active.current===track && !node.paused) {node.pause();return;}
    const at=active.current ? node.currentTime : position;
    if(active.current!==track) {
      active.current=track;
      node.src=result[track].url;
      node.currentTime=at>=duration ? 0 : at;
    } else if(node.ended) node.currentTime=0;
    try {await node.play();}
    catch(e) {if(!(e instanceof DOMException && e.name==='AbortError')) setError(s.playbackError);}
  }
  function seek(seconds:number) {
    setPosition(seconds);
    if(active.current && audio.current) audio.current.currentTime=seconds;
  }
  const stageText=stage==='example'?'正在读取示例':stage==='download'?s.downloadModel:stage==='init'?s.init:stage==='separate'?s.separate:stage==='encode'?s.encode:s.reading;

  return <form onSubmit={event=>{event.preventDefault();start();}} className="vocal-tool" data-state={error ? 'error' : busy ? 'working' : result ? 'success' : 'idle'} data-tool="vocal-separation" data-tool-id="vocal-separation" data-capability="vocal-separation" data-operation="separate" aria-label={s.toolName}>
    <p className="tool-note">{s.localNote}</p>
    <div className={`song-drop${drag?' drag-over':''}`} onDragOver={event=>{event.preventDefault();setDrag(!busy);}} onDragLeave={()=>setDrag(false)} onDrop={event=>{event.preventDefault();setDrag(false);if(!busy)void load(event.dataTransfer.files[0]);}}>
      <svg aria-hidden="true" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="M12 16V3m-5 5 5-5 5 5M4 15v5h16v-5"/></svg>
      <div className="song-label">
        <button className="button secondary" type="button" ref={picker} disabled={busy} onClick={()=>input.current?.click()}>{song?s.replace:s.choose}</button>
        <input ref={input} hidden type="file" id="song" name="song" data-tool-input="song" aria-label={s.choose} accept="audio/*,.mp3,.wav" onClick={event=>{event.currentTarget.value='';}} onChange={event=>{const file=event.currentTarget.files?.[0];if(file) void load(file);}}/>
        {song ? <p title={song.name}><strong>{song.name}</strong> <span>{formatTime(duration)}</span></p> : <p>{s.drop}</p>}
        <p className="small">{s.formats}</p>
      </div>
    </div>
    <div className="song-example"><button className="quiet" type="button" data-shipsite-example disabled={busy} onClick={()=>void load(undefined,true)}>本机运行示例</button>
      <small data-shipsite-example-credit><a href="https://www.joshwoodward.com/song/AlreadyThere">Already There</a> · Josh Woodward · <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a> · 15 秒节选（人声与伴奏）</small></div>
    {duration>360 && <p className="small">{s.long}</p>}
    <button className="button primary tool-start" type="submit" data-tool-primary="true" data-jtbd-action aria-disabled={Boolean(stage) || (!song && !error)}>{stage ? stageText : song ? (error ? '重试分离' : s.start) : error && retryExample.current ? '重试示例' : error ? s.reselect : s.missing}</button>
    {busy && <div className="job-state"><progress aria-label={s.progress} value={progress} max={100}/><span aria-hidden="true">{progress===undefined ? "" : `${progress}%`}</span><button type="button" className="quiet" onClick={cancel}>{s.cancel}</button></div>}
    {error && <p role="alert" data-tool-error data-tool-output data-state="error" className="tool-error">{error}</p>}
    {result && <div className="aligned-tracks" data-tool-output data-state="success">
      <h2>{s.tracks}</h2>
      <audio ref={audio} preload="none" muted={muted} onPlaying={()=>setPlaying(active.current)} onPause={()=>setPlaying(undefined)} onEnded={()=>setPlaying(undefined)} onTimeUpdate={()=>{if(audio.current) setPosition(audio.current.currentTime);}}/>
      <div className="transport">
        <output>{formatTime(position)} / {formatTime(duration)}</output>
        <input type="range" aria-label={s.seek} min={0} max={duration} step={0.05} value={Math.min(position,duration)} onChange={event=>seek(Number(event.target.value))}/>
        <button className="quiet" type="button" onClick={()=>setMuted(!muted)}>{muted?s.unmute:s.mute}</button>
      </div>
      {tracks.map(track=>{
        const label=s[track];
        const playLabel=(playing===track?s.pause:s.play).replace('{name}',label);
        return <div key={track} className={`track track-${track}`} data-track={track} data-state={playing===track?'playing':'paused'}>
          <strong>{label}</strong>
          <svg viewBox="0 0 128 24" preserveAspectRatio="none" aria-hidden="true">
            {result[track].peaks.map((peak,index)=><line key={index} x1={index+.5} x2={index+.5} y1={12-peak*11} y2={12+peak*11} stroke="currentColor" strokeWidth=".65"/>)}
            <line x1={128*position/duration} x2={128*position/duration} y1="0" y2="24" className="playhead" vectorEffect="non-scaling-stroke"/>
          </svg>
          <button className="button secondary play" type="button" onClick={()=>void toggle(track)}>{playLabel}</button>
          {track!=='original' && <a className="quiet" href={result[track].url} download={`${song?.name.replace(/\.[^.]+$/,'')}-${track}.wav`}>{s.save.replace('{name}',label)}</a>}
        </div>;
      })}
    </div>}
    {song && !busy && <button className="quiet clear-song" type="button" onClick={()=>{reset();picker.current?.focus();}}>{s.clear}</button>}
  </form>;
}
