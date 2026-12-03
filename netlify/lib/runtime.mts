import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import { getStore } from '@netlify/blobs';
import type { Context } from '@netlify/functions';

declare const Netlify: { env: { get(name: string): string | undefined } };
export const RATIOS = ['1:1', '3:4', '4:3', '2:3', '3:2', '16:9', '9:16'];
export const SCENES = ['两种都要', '纯商品展示场景', '人机交互场景'];
export const TTL = 24 * 60 * 60 * 1000;
export type StudioEvent = { event: string; [key: string]: unknown };
export type Generation = { fileId: string; ratio: string; scene: string; count: number; prompt: string; conversationId: string };
export type Job = { id: string; uid: string; input: Generation; status: 'queued' | 'running' | 'done' | 'error'; events: StudioEvent[]; createdAt: number; updatedAt: number; taskId?: string };
export const fail = (message: string, status = 400) => Object.assign(new Error(message), { status });
export function variable(name: string) { return typeof Netlify !== 'undefined' ? Netlify.env.get(name) : process.env[name]; }
export function required(name: string) { const value = variable(name); if (!value) throw fail('服务端配置未完成，请联系站点管理员。', 503); return value; }
export function secret() { const value = Buffer.from(required('SESSION_SECRET'), 'base64'); if (value.length !== 32) throw fail('服务端会话配置无效。', 503); return value; }
export function apiKey() {
  if (variable('DIFY_API_KEY')) return required('DIFY_API_KEY');
  const payload = JSON.parse(required('DIFY_KEY_CIPHERTEXT'));
  const decipher = createDecipheriv('aes-256-gcm', Buffer.from(required('DIFY_MASTER_KEY'), 'base64'), Buffer.from(payload.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(payload.tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(payload.data, 'base64')), decipher.final()]).toString();
}
export function seal(purpose: string, data: Record<string, unknown>, ttl = TTL) {
  const iv = randomBytes(12); const cipher = createCipheriv('aes-256-gcm', secret(), iv);
  const body = Buffer.concat([cipher.update(JSON.stringify({ ...data, purpose, exp: Date.now() + ttl })), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url');
}
export function unseal(token: string, purpose: string): Record<string, any> {
  try {
    if (typeof token !== 'string' || token.length > 12000) throw new Error();
    const value = Buffer.from(token, 'base64url');
    const decipher = createDecipheriv('aes-256-gcm', secret(), value.subarray(0, 12)); decipher.setAuthTag(value.subarray(12, 28));
    const payload = JSON.parse(Buffer.concat([decipher.update(value.subarray(28)), decipher.final()]).toString());
    if (payload.purpose !== purpose || payload.exp < Date.now()) throw new Error();
    return payload;
  } catch { throw fail('会话或文件已过期，请刷新页面并重新上传。', 401); }
}
export function session(request: Request, context: Context) {
  if (context.user?.id) return { uid: createHash('sha256').update(`netlify:${context.user.id}`).digest('hex'), cookie: '' };
  const cookie = request.headers.get('cookie')?.match(/(?:^|;\s*)studio_session=([^;]+)/)?.[1];
  if (cookie) { try { const payload = unseal(cookie, 'session'); return { uid: String(payload.uid), cookie: '' }; } catch {} }
  const uid = randomUUID();
  return { uid, cookie: `studio_session=${seal('session', {uid})}; Path=/; HttpOnly; SameSite=Strict; Max-Age=86400${new URL(request.url).protocol === 'https:' ? '; Secure' : ''}` };
}
export function sameOrigin(request: Request) {
  const origin = request.headers.get('origin');
  if (origin && origin !== new URL(request.url).origin) throw fail('请求来源不受支持。', 403);
}
export function cache(context: Context) { return getStore({ name: `studio-${context.deploy.context || 'dev'}`, consistency: 'strong' }); }
export const jobKey = (uid: string, id: string) => `jobs/${uid}/${id}`;
export function safeError(cause: unknown) {
  const message = cause instanceof Error ? cause.message : '请求失败，请稍后重试。';
  return message.replace(/app-[A-Za-z0-9_-]{16,}/g, '[已隐藏]').replace(/https?:\/\/[^\s]+/g, '[上游地址]').slice(0, 600);
}
export function respond(body: unknown, status = 200, cookie = '') {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', ...(cookie ? { 'Set-Cookie': cookie } : {}) } });
}
export function failure(cause: unknown) { return respond({ error: safeError(cause) }, typeof cause === 'object' && cause && 'status' in cause ? Number(cause.status) : 500); }
export async function dify(path: string, options: RequestInit = {}) {
  const headers = new Headers(options.headers); headers.set('Authorization', `Bearer ${apiKey()}`);
  const response = await fetch(`https://api.dify.ai/v1${path}`, { ...options, headers, signal: options.signal || AbortSignal.timeout(40000) });
  if (!response.ok) {
    const body = await response.json().catch(() => ({})) as {message?:string;code?:string};
    throw fail(response.status === 401 ? 'Dify 密钥无效或已失效，请联系管理员。' : `Dify 请求失败（${response.status}）：${safeError(new Error(body.message || body.code || response.statusText))}`, response.status >= 500 ? 502 : response.status);
  }
  return response;
}
export function validate(input: any, uid: string): Generation {
  if (!input || !RATIOS.includes(input.ratio) || !SCENES.includes(input.scene) || !Number.isInteger(input.count) || input.count < 1 || input.count > 4) throw fail('请选择有效的尺寸、场景和 1–4 张数量。');
  if (typeof input.prompt !== 'string' || input.prompt.length > 2000) throw fail('补充要求请控制在 2000 字以内。');
  const upload = unseal(input.fileId, 'upload');
  if (upload.uid !== uid) throw fail('请重新上传本轮商品图。', 403);
  let conversationId = '';
  if (input.conversationId) {
    const conversation = unseal(input.conversationId, 'conversation');
    if (conversation.uid !== uid) throw fail('会话不属于当前用户。', 403);
    conversationId = String(conversation.id);
  }
  return { fileId: String(upload.id), ratio: input.ratio, scene: input.scene, count: input.count, prompt: input.prompt, conversationId };
}
export async function readJob(request: Request, context: Context) {
  const { uid } = session(request, context);
  const id = context.params.id;
  if (!/^[a-f0-9-]{36}$/.test(id || '')) throw fail('任务不存在。', 404);
  const job = await cache(context).get(jobKey(uid, id), { type: 'json' }) as Job | null;
  if (!job) throw fail('任务不存在或不属于当前用户。', 404);
  if (Date.now() - job.createdAt > TTL) throw fail('任务已过期，请重新生成。', 410);
  return { uid, job };
}
