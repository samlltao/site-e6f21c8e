import { createRemoteJWKSet, jwtVerify } from 'jose';

const jwks = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'));
const encode = new TextEncoder();
const bytes = s => encode.encode(s);
export const sha = async s => new Uint8Array(await crypto.subtle.digest('SHA-256', bytes(s)));
export const hex = a => Array.from(a, b => b.toString(16).padStart(2, '0')).join('');
const b64 = a => btoa(String.fromCharCode(...a)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
export const token = () => b64(crypto.getRandomValues(new Uint8Array(32)));
const cookie = (req, key) => req.headers.get('cookie')?.split(/;\s*/).find(x => x.startsWith(`${key}=`))?.slice(key.length + 1);
const setCookie = (name, value, age) => `${name}=${value}; Path=/; Max-Age=${age}; HttpOnly; Secure; SameSite=Lax`;
export const googleReady = env => Boolean(env.DB && env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
export async function account(req, env) {
  const value = cookie(req, 'shipsite_session');
  if (!env.DB || !value || !/^[A-Za-z0-9_-]{16,160}$/.test(value)) return null;
  return env.DB.prepare('SELECT id,user_sub,user_email FROM shipsite_sessions WHERE token_hash=? AND expires_at>?').bind(hex(await sha(value)), new Date().toISOString()).first();
}
export function localReturn(value, origin) {
  if (value === null) return '/pricing/';
  if (value.length > 1024 || !value.startsWith('/') || value.startsWith('//') || /[\\\s]/.test(value)) return null;
  const u = new URL(value, origin);
  if (u.origin !== origin || !['/', '/pricing', '/pricing/', '/about/', '/contact/', '/privacy/', '/terms/', '/refund/'].includes(u.pathname)) return null;
  for (const k of ['tier', 'plan']) if (u.searchParams.has(k) && !['practice','long'].includes(u.searchParams.get(k))) return null;
  if (u.searchParams.has('period') && !['month','year'].includes(u.searchParams.get('period'))) return null;
  return u.pathname + u.search + u.hash;
}
export async function rate(req, env, operation, max, window, id) {
  const now = Math.floor(Date.now()/1000);
  const visit = (env.SHIPSITE_ENVIRONMENT === 'preview' && req.headers.get('x-shipsite-qa-visit')) || req.headers.get('cf-connecting-ip') || 'unknown';
  const keys = [`visitor:${visit}`, ...(id ? [`account:${id}`] : [])];
  const hashed = await Promise.all(keys.map(async key => hex(await sha(key))));
  const results = await env.DB.batch(hashed.map(key => env.DB.prepare(`INSERT INTO account_rate(bucket,hits,expires_at) VALUES (?,1,?) ON CONFLICT(bucket) DO UPDATE SET hits=CASE WHEN expires_at<=? THEN 1 ELSE hits+1 END, expires_at=CASE WHEN expires_at<=? THEN excluded.expires_at ELSE expires_at END RETURNING hits`).bind(`${operation}:${key}`,now+window,now,now)));
  return results.every(r => r.results[0].hits <= max);
}

export async function authRoute(req, env, url, json) {
  const p=url.pathname;
  const start=p==='/api/auth/google/start', callback=p==='/api/auth/google/callback';
  try {
    if (req.method==='GET' && p==='/api/auth/me') {
      const row=await account(req,env);
      return json({authenticated:Boolean(row),account:row?{id:row.user_sub}:null});
    }
    if (req.method==='POST' && p==='/api/auth/logout') {
      if(req.headers.get('origin')!==url.origin) return json({error:'origin_mismatch'},403);
      const row=await account(req,env);
      if(!row) return json({error:'sign_in_required'},401);
      if(!await rate(req,env,'logout',10,60,row.user_sub)) return json({error:'rate_limited'},429);
      await env.DB.prepare('DELETE FROM shipsite_sessions WHERE id=?').bind(row.id).run();
      return json({ok:true},200,{'Set-Cookie':setCookie('shipsite_session','',0)});
    }
    if(req.method!=='GET' || !(start||callback)) return json({error:'not_found'},404);
    if(!googleReady(env)) return json({error:'google_not_connected'},503);
    const redirectUri=url.origin+'/api/auth/google/callback';
    const now=Math.floor(Date.now()/1000);
    if(!await rate(req,env,start?'oauth_start':'oauth_callback',20,600)) return json({error:'rate_limited'},429);
    const redirect=(location,c)=>new Response(null,{status:303,headers:{Location:location,'Cache-Control':'no-store','Set-Cookie':c,'Referrer-Policy':'no-referrer'}});
    if(start) {
      const next=localReturn(url.searchParams.get('return_to'),url.origin);
      if(!next) return json({error:'invalid_return_path'},400);
      const [state,binding,verifier,nonce]=Array.from({length:4},token);
      await env.DB.batch([
        env.DB.prepare('DELETE FROM oauth_requests WHERE expires_at<=?').bind(now),
        env.DB.prepare('INSERT INTO oauth_requests VALUES (?,?,?,?,?,?)').bind(state,hex(await sha(binding)),verifier,nonce,next,now+600)
      ]);
      const params=new URLSearchParams({client_id:env.GOOGLE_CLIENT_ID,redirect_uri:redirectUri,response_type:'code',scope:'openid email profile',state,nonce,code_challenge:b64(await sha(verifier)),code_challenge_method:'S256'});
      return redirect('https://accounts.google.com/o/oauth2/v2/auth?'+params,setCookie('shipsite_oauth',binding,600));
    }
    const state=url.searchParams.get('state'), code=url.searchParams.get('code'), binding=cookie(req,'shipsite_oauth');
    if(!state || !binding) return json({error:'invalid_oauth_callback'},400);
    const saved=await env.DB.prepare('DELETE FROM oauth_requests WHERE state=? AND binding=? AND expires_at>? RETURNING verifier,nonce,return_to').bind(state,hex(await sha(binding)),now).first();
    if(!saved || !code || url.searchParams.has('error')) return json({error:'invalid_oauth_callback'},400);
    return await exchange(req,env,code,redirectUri,saved,now,redirect,json);
  } catch (err) {
    console.error('Account storage unavailable',err?.name);
    return json({error:'temporarily_unavailable'},503);
  }
}

async function exchange(req,env,code,redirectUri,saved,now,redirect,json) {
  let claims;
  try {
    const res=await fetch('https://oauth2.googleapis.com/token',{method:'POST',body:new URLSearchParams({client_id:env.GOOGLE_CLIENT_ID,client_secret:env.GOOGLE_CLIENT_SECRET,redirect_uri:redirectUri,grant_type:'authorization_code',code,code_verifier:saved.verifier}),signal:AbortSignal.timeout(10000)});
    if(!res.ok) return json({error:'google_exchange_failed',upstream_status:res.status},502);
    claims=(await jwtVerify((await res.json()).id_token,jwks,{issuer:['https://accounts.google.com','accounts.google.com'],audience:env.GOOGLE_CLIENT_ID,requiredClaims:['sub','exp','nonce']})).payload;
    if(claims.nonce!==saved.nonce || claims.email_verified!==true || typeof claims.email!=='string') return json({error:'invalid_oauth_callback'},400);
  } catch { return json({error:'google_exchange_failed'},502); }
  const session=token(), age=30*86400;
  await env.DB.batch([
    env.DB.prepare('DELETE FROM shipsite_sessions WHERE expires_at<=? OR token_hash=?').bind(new Date().toISOString(),hex(await sha(cookie(req,'shipsite_session')||''))),
    env.DB.prepare('INSERT INTO shipsite_sessions VALUES (?,?,?,?,?)').bind(crypto.randomUUID(),hex(await sha(session)),claims.sub,claims.email,new Date((now+age)*1000).toISOString())
  ]);
  const response=redirect(saved.return_to,setCookie('shipsite_session',session,age));
  response.headers.append('Set-Cookie',setCookie('shipsite_oauth','',0));
  return response;
}
