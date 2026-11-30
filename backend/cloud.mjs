// Cloud separation jobs for the paid lanes (练唱版 / 长曲版).
// Drafts only; POST /api/cloud/jobs/:id/submit is the one metered call.
// Every route is honest about what the owner has connected: with no
// REPLICATE_API_TOKEN the job routes answer 503 api_key_missing instead of
// pretending a job exists. The local browser lane never touches this file.
import { account, rate } from './account.mjs';
import { limits, paidEntitlement } from './entitlements.mjs';

const PART_BYTES = 8388608;
const DRAFT_TTL = 3600;
const nowSec = () => Math.floor(Date.now() / 1000);

function gate(env, json) {
  if (!env.DB) return json({ error: 'temporarily_unavailable', detail: 'database_not_connected' }, 503);
  if (!env.REPLICATE_API_TOKEN || !env.REPLICATE_MODEL_VERSION) return json({ error: 'api_key_missing', detail: 'replicate_not_connected' }, 503);
  if (!env.AUDIO) return json({ error: 'temporarily_unavailable', detail: 'storage_not_connected' }, 503);
  return null;
}

async function subscriber(req, env, json) {
  const user = await account(req, env);
  if (!user) return { response: json({ error: 'sign_in_required' }, 401) };
  const entitlement = await paidEntitlement(env, user, nowSec());
  if (!entitlement) return { response: json({ error: 'upgrade_required', detail: 'cloud_plan_required' }, 402), user };
  return { user, entitlement };
}

async function usageOf(env, user, entitlement) {
  const row = entitlement ? await env.DB.prepare('SELECT used_seconds,reserved_seconds FROM cloud_usage WHERE account_id=? AND window_start=?')
    .bind(user.user_sub, entitlement.windowStart).first() : null;
  return { used: row?.used_seconds ?? 0, reserved: row?.reserved_seconds ?? 0 };
}

// Container duration, read from the object itself: WAV by chunks, MP3 by the
// first frame header. The paid lane is metered on this number, never on the
// client's word.
function wavDuration(bytes, total) {
  if (bytes.length < 44) return null;
  const ascii = (p) => String.fromCharCode(bytes[p], bytes[p + 1], bytes[p + 2], bytes[p + 3]);
  if (ascii(0) !== 'RIFF' || ascii(8) !== 'WAVE') return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let p = 12, byteRate = 0, dataSize = 0, dataOffset = 0;
  while (p + 8 <= bytes.length) {
    const id = ascii(p);
    const size = view.getUint32(p + 4, true);
    if (id === 'fmt ' && p + 20 <= bytes.length) byteRate = view.getUint32(p + 16, true);
    if (id === 'data') { dataOffset = p + 8; dataSize = size; break; }
    p += 8 + size + (size % 2);
  }
  if (!byteRate || !dataOffset) return null;
  const payload = dataSize > 0 && dataOffset + dataSize <= total ? dataSize : total - dataOffset;
  return Math.max(0, Math.round(payload / byteRate));
}

const MP3_BITRATES = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
function mp3Duration(bytes, total) {
  let p = 0;
  if (bytes.length > 10 && bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
    p = 10 + ((bytes[6] << 21) | (bytes[7] << 14) | (bytes[8] << 7) | bytes[9]);
  }
  while (p + 4 < bytes.length) {
    if (bytes[p] === 0xff && (bytes[p + 1] & 0xe0) === 0xe0 && ((bytes[p + 1] >> 1) & 3) === 1) {
      const extra = (bytes[p + 1] >> 3) & 3;
      const index = (bytes[p + 2] >> 4) & 0xf;
      if (extra !== 1 && index > 0 && index < 15) return Math.max(0, Math.round((total * 8) / (MP3_BITRATES[index] * 1000)));
    }
    p += 1;
  }
  return null;
}

async function durationOf(env, key, format, size) {
  const probe = await env.AUDIO.get(key, { range: { offset: 0, length: 65536 } });
  if (!probe) return null;
  const bytes = new Uint8Array(await probe.arrayBuffer());
  return format === 'wav' ? wavDuration(bytes, size) : mp3Duration(bytes, size);
}

function detailOf(entitlement, effective) {
  const remaining = Math.max(0, effective.cloud_minutes * 60 - 0);
  return { tier: entitlement.tierId, limit_seconds: effective.cloud_minutes * 60, remaining_seconds: remaining };
}

async function allowance(request, env, json) {
  if (!env.DB) return json({ error: 'temporarily_unavailable' }, 503);
  try {
    const user = await account(request, env);
    if (!user) return json({ error: 'sign_in_required' }, 401);
    const entitlement = await paidEntitlement(env, user, nowSec());
    const tierId = entitlement?.tierId ?? 'free';
    const effective = limits[tierId];
    const { used, reserved } = await usageOf(env, user, entitlement);
    return json({
      tier: tierId,
      limit_seconds: effective.cloud_minutes * 60,
      used_seconds: used,
      reserved_seconds: reserved,
      remaining_seconds: Math.max(0, effective.cloud_minutes * 60 - used - reserved),
      resets_at: entitlement ? new Date(entitlement.windowEnd * 1000).toISOString() : null,
    });
  } catch (error) {
    console.error('allowance lookup failed', error?.name);
    return json({ error: 'temporarily_unavailable' }, 503);
  }
}

async function createJob(request, env, url, json) {
  const blocked = gate(env, json);
  if (blocked) return blocked;
  if (request.headers.get('origin') !== url.origin) return json({ error: 'origin_mismatch' }, 403);
  try {
    const { response, user, entitlement } = await subscriber(request, env, json);
    if (response) return response;
    const key = request.headers.get('idempotency-key');
    if (!key || key.length > 200) return json({ error: 'invalid_draft', detail: 'idempotency_key_required' }, 400);
    if (!(await rate(request, env, 'cloud_draft', 5, 60, user.user_sub))) return json({ error: 'rate_limited' }, 429);
    let body;
    try { body = await request.json(); } catch { return json({ error: 'invalid_draft', detail: 'json_required' }, 400); }
    const format = body?.format;
    const size = Number(body?.size_bytes);
    if (!['mp3', 'wav'].includes(format) || !Number.isInteger(size) || size <= 0) return json({ error: 'invalid_draft', detail: 'format_or_size' }, 400);
    if (body?.rights_confirmed !== true || body?.consent !== true || typeof body?.notice_version !== 'string' || !body.notice_version || body.notice_version.length > 40) {
      return json({ error: 'invalid_draft', detail: 'consent_required' }, 400);
    }
    const effective = limits[entitlement.tierId];
    if (size > effective.max_file_bytes) return json({ error: 'file_too_large', detail: `max_file_bytes=${effective.max_file_bytes}` }, 413);
    const previous = await env.DB.prepare('SELECT id,state,size_bytes FROM cloud_jobs WHERE account_id=? AND idempotency_key=?')
      .bind(user.user_sub, key).first();
    if (previous) {
      if (previous.size_bytes !== size) return json({ error: 'idempotency_conflict' }, 409);
      return json({ id: previous.id, state: previous.state, part_bytes: PART_BYTES }, 200);
    }
    const active = await env.DB.prepare("SELECT id FROM cloud_jobs WHERE account_id=? AND state IN ('draft','validating','queued','running')").bind(user.user_sub).first();
    if (active) return json({ error: 'active_job_exists' }, 409);
    const id = `job_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
    const objectKey = `input/${id}`;
    const upload = await env.AUDIO.createMultipartUpload(objectKey);
    const now = nowSec();
    await env.DB.prepare(`INSERT INTO cloud_jobs
      (id,account_id,state,format,size_bytes,notice_version,idempotency_key,upload_id,part_bytes,created_at,expires_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
      .bind(id, user.user_sub, 'draft', format, size, body.notice_version, key, upload.uploadId, PART_BYTES, now, now + DRAFT_TTL).run();
    return json({ id, state: 'draft', part_bytes: PART_BYTES }, 201);
  } catch (error) {
    console.error('cloud draft failed', error?.name);
    return json({ error: 'temporarily_unavailable' }, 503);
  }
}

async function ownedJob(env, user, id) {
  return env.DB.prepare('SELECT * FROM cloud_jobs WHERE id=? AND account_id=?').bind(id, user.user_sub).first();
}

async function putPart(request, env, url, json, id, partNumber) {
  const blocked = gate(env, json);
  if (blocked) return blocked;
  if (request.headers.get('origin') !== url.origin) return json({ error: 'origin_mismatch' }, 403);
  try {
    const { response, user, entitlement } = await subscriber(request, env, json);
    if (response) return response;
    if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > 10000) return json({ error: 'invalid_part' }, 400);
    if (!(await rate(request, env, 'cloud_part', 60, 60, user.user_sub))) return json({ error: 'rate_limited' }, 429);
    const job = await ownedJob(env, user, id);
    if (!job || job.expires_at <= nowSec()) return json({ error: 'job_not_found' }, 404);
    if (job.state !== 'draft' || !job.upload_id) return json({ error: 'job_not_uploadable' }, 409);
    const length = Number(request.headers.get('content-length') ?? 0);
    const expected = Math.ceil(job.size_bytes / job.part_bytes);
    if (partNumber > expected) return json({ error: 'part_too_large' }, 413);
    const isLast = partNumber === expected;
    const limit = limits[entitlement.tierId].max_file_bytes;
    const allowed = isLast ? Math.min(job.part_bytes, job.size_bytes - (expected - 1) * job.part_bytes) : job.part_bytes;
    if (length <= 0 || length > allowed || job.size_bytes > limit) return json({ error: 'invalid_part' }, 400);
    const digest = request.headers.get('content-digest');
    const existing = await env.DB.prepare('SELECT etag FROM cloud_parts WHERE job_id=? AND part_no=?').bind(id, partNumber).first();
    if (existing) return existing.etag === digest ? new Response(null, { status: 204 }) : json({ error: 'part_conflict' }, 409);
    const upload = env.AUDIO.resumeMultipartUpload(`input/${id}`, job.upload_id);
    const part = await upload.uploadPart(partNumber, request.body);
    await env.DB.prepare('INSERT INTO cloud_parts(job_id,part_no,etag,bytes) VALUES(?,?,?,?)').bind(id, partNumber, part.etag, length).run();
    return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('cloud part failed', error?.name);
    return json({ error: 'temporarily_unavailable' }, 503);
  }
}

async function releaseReservation(env, accountId, windowStart, seconds) {
  await env.DB.prepare('UPDATE cloud_usage SET reserved_seconds=MAX(0,reserved_seconds-?) WHERE account_id=? AND window_start=?')
    .bind(seconds, accountId, windowStart).run();
}

async function submitJob(request, env, url, json, id) {
  const blocked = gate(env, json);
  if (blocked) return blocked;
  if (request.headers.get('origin') !== url.origin) return json({ error: 'origin_mismatch' }, 403);
  try {
    const { response, user, entitlement } = await subscriber(request, env, json);
    if (response) return response;
    if (!request.headers.get('idempotency-key')) return json({ error: 'invalid_draft', detail: 'idempotency_key_required' }, 400);
    if (!(await rate(request, env, 'cloud_submit', 5, 60, user.user_sub))) return json({ error: 'rate_limited' }, 429);
    const job = await ownedJob(env, user, id);
    if (!job || job.expires_at <= nowSec()) return json({ error: 'job_not_found' }, 404);
    if (job.state === 'queued' || job.state === 'running' || job.state === 'ready') return json({ id: job.id, state: job.state }, 202);
    if (job.state !== 'draft' || !job.upload_id) return json({ error: 'job_not_submittable' }, 409);
    const expected = Math.ceil(job.size_bytes / job.part_bytes);
    const parts = await env.DB.prepare('SELECT part_no,etag FROM cloud_parts WHERE job_id=? ORDER BY part_no').bind(id).all();
    if (parts.results.length !== expected || parts.results.some((row, i) => row.part_no !== i + 1)) return json({ error: 'missing_parts', detail: `uploaded=${parts.results.length}/${expected}` }, 400);
    const upload = env.AUDIO.resumeMultipartUpload(`input/${id}`, job.upload_id);
    await upload.complete(parts.results.map((row) => ({ partNumber: row.part_no, etag: row.etag })));
    const head = await env.AUDIO.head(`input/${id}`);
    const size = head?.size ?? job.size_bytes;
    const duration = await durationOf(env, `input/${id}`, job.format, size);
    if (!Number.isInteger(duration) || duration <= 0) {
      await env.DB.prepare("UPDATE cloud_jobs SET state='failed', error='invalid_audio' WHERE id=?").bind(id).run();
      return json({ error: 'invalid_audio' }, 400);
    }
    const effective = limits[entitlement.tierId];
    if (duration > effective.max_file_seconds) return json({ error: 'duration_exceeded', detail: `max_file_seconds=${effective.max_file_seconds}` }, 413);
    const { used, reserved } = await usageOf(env, user, entitlement);
    const limitSeconds = effective.cloud_minutes * 60;
    if (used + reserved + duration > limitSeconds) {
      return json({ error: 'allowance_exceeded', detail: `remaining_seconds=${Math.max(0, limitSeconds - used - reserved)}` }, 402);
    }
    const token = crypto.randomUUID().replace(/-/g, '');
    await env.DB.prepare(`INSERT INTO cloud_usage(account_id,window_start,used_seconds,reserved_seconds) VALUES(?,?,0,?)
      ON CONFLICT(account_id,window_start) DO UPDATE SET reserved_seconds=reserved_seconds+excluded.reserved_seconds`)
      .bind(user.user_sub, entitlement.windowStart, duration).run();
    await env.DB.prepare("UPDATE cloud_jobs SET state='validating', duration_seconds=?, input_token=? WHERE id=?").bind(duration, token, id).run();
    const inputUrl = `${url.origin}/api/cloud/input/${id}/${token}`;
    let upstream;
    try {
      upstream = await fetch('https://api.replicate.com/v1/predictions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${env.REPLICATE_API_TOKEN}`, 'Content-Type': 'application/json', Prefer: 'wait=30' },
        body: JSON.stringify({
          version: env.REPLICATE_MODEL_VERSION,
          input: { audio: inputUrl, model_name: env.REPLICATE_MODEL_NAME || 'htdemucs', stem: 'vocals', output_format: 'wav', mp3_quality: '320' },
        }),
        signal: AbortSignal.timeout(30000),
      });
    } catch (error) {
      await releaseReservation(env, user.user_sub, entitlement.windowStart, duration);
      await env.DB.prepare("UPDATE cloud_jobs SET state='failed', error='provider_unreachable' WHERE id=?").bind(id).run();
      console.error('replicate dispatch failed', error?.name);
      return json({ error: 'provider_unavailable', detail: 'replicate_unreachable' }, 502);
    }
    if (!upstream.ok) {
      await releaseReservation(env, user.user_sub, entitlement.windowStart, duration);
      await env.DB.prepare("UPDATE cloud_jobs SET state='failed', error='provider_rejected' WHERE id=?").bind(id).run();
      return json({ error: 'provider_unavailable', upstream_status: upstream.status }, 502);
    }
    const prediction = await upstream.json();
    await env.DB.prepare("UPDATE cloud_jobs SET state='queued', prediction_id=? WHERE id=?").bind(prediction.id, id).run();
    return json({ id, state: 'queued' }, 202);
  } catch (error) {
    console.error('cloud submit failed', error?.name);
    return json({ error: 'temporarily_unavailable' }, 503);
  }
}

const STEM_KEYS = {
  voice: ['vocals', 'vocal', 'stem'],
  backing: ['no_stem', 'no_vocals', 'accompaniment', 'instrumental'],
};

function stemUrl(output, stem) {
  if (!output) return null;
  if (typeof output === 'string') return stem === 'voice' ? output : null;
  for (const name of STEM_KEYS[stem]) {
    const value = output[name];
    if (typeof value === 'string' && /^https:\/\//.test(value)) return value;
    if (Array.isArray(value) && typeof value[0] === 'string') return value[0];
  }
  return null;
}

async function storeStem(env, jobId, stem, sourceUrl) {
  const res = await fetch(sourceUrl, { redirect: 'follow', signal: AbortSignal.timeout(120000) });
  const host = new URL(res.url || sourceUrl).hostname;
  if (!res.ok || !(host === 'replicate.delivery' || host.endsWith('.replicate.delivery'))) {
    throw new Error(`stem_fetch_${res.status}`);
  }
  const key = `output/${jobId}/${stem}.wav`;
  await env.AUDIO.put(key, res.body, { httpMetadata: { contentType: 'audio/wav' } });
  return key;
}

async function refreshJob(env, job) {
  if (!job.prediction_id || (job.state !== 'queued' && job.state !== 'running' && job.state !== 'validating')) return job;
  const res = await fetch(`https://api.replicate.com/v1/predictions/${job.prediction_id}`, {
    headers: { Authorization: `Bearer ${env.REPLICATE_API_TOKEN}` },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) return job;
  const prediction = await res.json();
  const state = prediction.status;
  if (state === 'failed' || state === 'canceled') {
    await releaseReservation(env, job.account_id, job.window_start ?? 0, job.duration_seconds ?? 0);
    await env.DB.prepare("UPDATE cloud_jobs SET state='failed', error=? WHERE id=?").bind(state === 'canceled' ? 'canceled' : 'provider_error', job.id).run();
    return { ...job, state: 'failed' };
  }
  if (state !== 'succeeded') {
    const next = state === 'starting' ? 'validating' : 'running';
    if (next !== job.state) await env.DB.prepare('UPDATE cloud_jobs SET state=? WHERE id=?').bind(next, job.id).run();
    return { ...job, state: next };
  }
  const voice = stemUrl(prediction.output, 'voice');
  const backing = stemUrl(prediction.output, 'backing');
  if (!voice || !backing) {
    await env.DB.prepare("UPDATE cloud_jobs SET state='failed', error='stem_mapping_unavailable' WHERE id=?").bind(job.id).run();
    return { ...job, state: 'failed' };
  }
  const voiceKey = await storeStem(env, job.id, 'voice', voice);
  const backingKey = await storeStem(env, job.id, 'backing', backing);
  await env.DB.prepare("UPDATE cloud_jobs SET state='ready', output_voice=?, output_backing=? WHERE id=?").bind(voiceKey, backingKey, job.id).run();
  return { ...job, state: 'ready' };
}

async function statusRoute(request, env, url, json, id) {
  if (!env.DB) return json({ error: 'temporarily_unavailable' }, 503);
  try {
    const user = await account(request, env);
    if (!user) return json({ error: 'sign_in_required' }, 401);
    let job = await env.DB.prepare('SELECT j.*, u.window_start FROM cloud_jobs j LEFT JOIN cloud_usage u ON u.account_id=j.account_id WHERE j.id=? AND j.account_id=?')
      .bind(id, user.user_sub).first();
    if (!job) return json({ error: 'job_not_found' }, 404);
    if (job.state === 'queued' || job.state === 'running' || job.state === 'validating') job = { ...job, ...(await refreshJob(env, job)) };
    const ready = job.state === 'ready';
    return json({
      id: job.id,
      state: job.state,
      duration_seconds: job.duration_seconds ?? 0,
      error: job.error ?? null,
      outputs: ready ? { voice: `/api/cloud/jobs/${job.id}/output/voice`, backing: `/api/cloud/jobs/${job.id}/output/backing` } : null,
    });
  } catch (error) {
    console.error('cloud status failed', error?.name);
    return json({ error: 'temporarily_unavailable' }, 503);
  }
}

async function outputRoute(request, env, url, json, id, stem) {
  if (!env.DB) return json({ error: 'temporarily_unavailable' }, 503);
  try {
    const user = await account(request, env);
    if (!user) return json({ error: 'sign_in_required' }, 401);
    const job = await ownedJob(env, user, id);
    if (!job) return json({ error: 'job_not_found' }, 404);
    if (job.state !== 'ready') return json({ error: 'job_not_ready' }, 409);
    const object = await env.AUDIO.get(stem === 'voice' ? job.output_voice : job.output_backing);
    if (!object) return json({ error: 'output_expired' }, 410);
    const headers = {
      'Content-Type': 'audio/wav',
      'Content-Disposition': `attachment; filename="${stem}-${job.id}.wav"`,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    };
    if (request.method === 'HEAD') return new Response(null, { status: 200, headers: { ...headers, 'Content-Length': String(object.size ?? 0) } });
    return new Response(object.body, { status: 200, headers });
  } catch (error) {
    console.error('cloud output failed', error?.name);
    return json({ error: 'temporarily_unavailable' }, 503);
  }
}

// The provider reads the uploaded audio from this short-lived own-host URL;
// the token in the path is the only credential, so it is checked against the
// job and never logged.
async function inputRoute(request, env, json, id, token) {
  if (!env.DB || !env.AUDIO) return json({ error: 'temporarily_unavailable' }, 503);
  try {
    const job = await env.DB.prepare('SELECT id,input_token,expires_at FROM cloud_jobs WHERE id=?').bind(id).first();
    if (!job || !token || job.input_token !== token || job.expires_at + DRAFT_TTL <= nowSec()) return json({ error: 'input_not_available' }, 404);
    if (request.method === 'HEAD') return new Response(null, { status: 200, headers: { 'Cache-Control': 'no-store' } });
    const object = await env.AUDIO.get(`input/${id}`);
    if (!object) return json({ error: 'input_not_available' }, 404);
    return new Response(object.body, {
      status: 200,
      headers: { 'Content-Type': job.format === 'wav' ? 'audio/wav' : 'audio/mpeg', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Length': String(object.size ?? 0) },
    });
  } catch (error) {
    console.error('cloud input failed', error?.name);
    return json({ error: 'temporarily_unavailable' }, 503);
  }
}

export async function cloudRoute(request, env, url, json) {
  const path = url.pathname;
  const method = request.method.toUpperCase();
  const input = path.match(/^\/api\/cloud\/input\/([A-Za-z0-9_-]{1,64})(?:\/([A-Za-z0-9_-]{1,64}))?$/);
  if (input) return inputRoute(request, env, json, input[1], input[2]);
  if (path === '/api/cloud/allowance' && method === 'GET') return allowance(request, env, json);
  if (path === '/api/cloud/jobs' && method === 'POST') return createJob(request, env, url, json);
  const parts = path.match(/^\/api\/cloud\/jobs\/([A-Za-z0-9_-]{1,64})\/parts\/(\d{1,5})$/);
  if (parts) return method === 'PUT' ? putPart(request, env, url, json, parts[1], Number(parts[2])) : json({ error: 'method_not_allowed' }, 405);
  const submit = path.match(/^\/api\/cloud\/jobs\/([A-Za-z0-9_-]{1,64})\/submit$/);
  if (submit) return method === 'POST' ? submitJob(request, env, url, json, submit[1]) : json({ error: 'method_not_allowed' }, 405);
  const output = path.match(/^\/api\/cloud\/jobs\/([A-Za-z0-9_-]{1,64})\/output\/(voice|backing)$/);
  if (output && (method === 'GET' || method === 'HEAD')) return outputRoute(request, env, url, json, output[1], output[2]);
  const job = path.match(/^\/api\/cloud\/jobs\/([A-Za-z0-9_-]{1,64})$/);
  if (job && method === 'GET') return statusRoute(request, env, url, json, job[1]);
  return json({ error: 'not_found' }, 404);
}
