export async function storeContact(request, env, url, json) {
  const origin = request.headers.get('Origin');
  if (origin && origin !== url.origin) return json({error:'origin_mismatch'},403);
  if (!env.DB) return json({error:'temporarily_unavailable'},503);
  let data;
  try {
    const buffer = new Uint8Array(32768);
    const reader = request.body?.getReader();
    if (!reader) return json({error:'invalid_message'},400);
    let length = 0;
    for (;;) {
      const {done,value} = await reader.read();
      if (done) break;
      if (length + value.length > buffer.length) {
        await reader.cancel();
        return json({error:'invalid_message'},400);
      }
      buffer.set(value,length);
      length += value.length;
    }
    data = JSON.parse(new TextDecoder().decode(buffer.subarray(0,length)));
  } catch { return json({error:'invalid_message'},400); }
  const text = (value) => typeof value === 'string' ? value.trim() : '';
  const email = text(data?.email), message = text(data?.message), name = text(data?.name);
  const topic = text(data?.topic) || 'other';
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !message || message.length > 3000 || name.length > 120 || topic.length > 80 || data.consent !== true) return json({error:'invalid_message'},400);
  try {
    const now = new Date();
    const bucket = Math.floor(+now / 3600000);
    const visit = env.SHIPSITE_ENVIRONMENT === 'preview' && request.headers.get('x-shipsite-qa-visit');
    const source = visit ? `qa:${visit.slice(0,128)}` : `ip:${request.headers.get('CF-Connecting-IP') || 'unknown'}`;
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${bucket}:${source}`));
    const visitor = Array.from(new Uint8Array(hash), v => v.toString(16).padStart(2,'0')).join('');
    await env.DB.prepare('DELETE FROM contact_rate WHERE bucket < ?').bind(bucket).run();
    const rate = await env.DB.prepare('INSERT INTO contact_rate (visitor,bucket,count) VALUES (?,?,1) ON CONFLICT(visitor) DO UPDATE SET count=count+1 WHERE count < 5 RETURNING count').bind(visitor,bucket).first();
    if (!rate) return json({error:'rate_limited'},429,{'Retry-After':String(3600 - Math.floor(+now / 1000) % 3600)});
    const id = `msg_${crypto.randomUUID().replaceAll('-','').slice(0,16)}`;
    const date = now.toISOString();
    await env.DB.prepare('INSERT INTO shipsite_contact_messages (id,path,payload,created_at) VALUES (?,?,?,?)').bind(id,'/contact/',JSON.stringify({name,email,message,topic,consent:true,consent_at:date}),date).run();
    return json({ok:true,id},201);
  } catch { return json({error:'temporarily_unavailable'},503); }
}
