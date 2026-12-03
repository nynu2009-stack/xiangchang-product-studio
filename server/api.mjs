import { randomUUID } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { mkdir, writeFile } from 'node:fs/promises';
import { loadApiKey } from './secrets.mjs';

const BASE = 'https://api.dify.ai/v1';
const MAX_IMAGE = 3_000_000;
const RATIOS = ['1:1', '3:4', '4:3', '2:3', '3:2', '16:9', '9:16'];
const SCENES = ['两种都要', '纯商品展示场景', '人机交互场景'];
const sessions = new Map();
const imageCache = new Map();
let apiKey;
const error = (message, status = 400) => Object.assign(new Error(message), { status });
const sanitize = text => String(text || '').replaceAll(apiKey || '\0', '[已隐藏]').replace(/app-[A-Za-z0-9_-]{16,}/g, '[已隐藏]').slice(0, 800);
const json = (res, data, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(data)); };
async function dify(path, options = {}) {
  apiKey ||= await loadApiKey().catch(() => { throw error('服务端密钥尚未配置，请运行 npm run configure。', 503); });
  const response = await fetch(BASE + path, { ...options, headers: { ...options.headers, Authorization: `Bearer ${apiKey}` }, signal: options.signal || AbortSignal.timeout(45000) });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw error(response.status === 401 ? 'Dify API Key 无效或已失效，请重新配置服务端密钥。' : `Dify 请求失败（${response.status}）：${sanitize(body.message || body.code || response.statusText)}`, response.status >= 500 ? 502 : response.status);
  }
  return response;
}
async function body(req, limit = MAX_IMAGE + 65536) {
  let size = 0; const chunks = [];
  for await (const chunk of req) { size += chunk.length; if (size > limit) throw error('图片超过 3 MB，请重新选择图片并等待压缩完成。', 413); chunks.push(chunk); }
  return Buffer.concat(chunks);
}
function session(req, res) {
  const id = /(?:^|;\s*)studio_session=([a-f0-9-]{36})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
  let value = id && sessions.get(id);
  if (!value) {
    const key = randomUUID(); value = { id: key, user: `studio-${key}`, uploads: new Set(), conversations: new Set(), active: false, touched: Date.now() };
    sessions.set(key, value);
    res.setHeader('Set-Cookie', `studio_session=${key}; HttpOnly; SameSite=Strict; Path=/; Max-Age=86400`);
  }
  value.touched = Date.now(); return value;
}
function publicAddress(address) {
  if (isIP(address) === 4) {
    const [a, b] = address.split('.').map(Number);
    return !(a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127));
  }
  // Accept globally routed IPv6 only; reject mapped IPv4 and local ranges.
  return /^[23][0-9a-f]{3}:/i.test(address);
}
async function publicImage(url, redirects = 0) {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || (parsed.port && parsed.port !== '443')) throw error('图片地址格式不受支持。', 502);
  const addresses = await lookup(parsed.hostname, { all: true });
  if (!addresses.length || addresses.some(item => !publicAddress(item.address))) throw error('图片地址无法安全访问。', 502);
  const response = await fetch(parsed, { redirect: 'manual', signal: AbortSignal.timeout(60000) });
  if ([301, 302, 303, 307, 308].includes(response.status)) {
    await response.body?.cancel();
    if (redirects >= 3 || !response.headers.get('location')) throw error('图片下载重定向过多。', 502);
    return publicImage(new URL(response.headers.get('location'), parsed).href, redirects + 1);
  }
  const type = response.headers.get('content-type')?.split(';')[0] || '';
  if (!response.ok || !/^image\/(png|jpeg|webp|gif|avif)$/.test(type)) { await response.body?.cancel(); throw error('图片暂时无法下载，原始链接可能已过期，请重新生成。', 502); }
  const chunks = []; let size = 0;
  for await (const chunk of response.body) { size += chunk.length; if (size > 25_000_000) throw error('生成图片超过下载大小限制。', 502); chunks.push(chunk); }
  return { bytes: Buffer.concat(chunks), type };
}
function collectImages(value, urls, fileContext = false, depth = 0) {
  if (depth > 12 || value == null) return;
  if (typeof value === 'string') {
    for (const match of value.matchAll(/!\[[^\]]*\]\(\s*(https?:\/\/[^\s)]+)(?:\s+[^)]*)?\)/g)) urls.add(match[1]);
    for (const match of value.matchAll(/https:\/\/[^\s<>"'\\)]+/g)) {
      const candidate = match[0].replace(/[。,;]+$/, '');
      if (fileContext || /\.(png|jpe?g|webp|gif|avif)(?:\?|$)|\/files\/.*(?:preview|image)|\/image(?:s)?\//i.test(candidate)) urls.add(candidate);
    }
    if (/^[\[{]/.test(value.trim())) { try { collectImages(JSON.parse(value), urls, fileContext, depth + 1); } catch {} }
  } else if (Array.isArray(value)) value.forEach(item => collectImages(item, urls, fileContext, depth + 1));
  else if (typeof value === 'object') {
    const image = value.type === 'image' || String(value.mime_type || '').startsWith('image/');
    for (const [key, item] of Object.entries(value)) if (!['inputs', 'prompt', 'product_image'].includes(key)) collectImages(item, urls, image || /^(images?|image_urls?|files)$/.test(key), depth + 1);
  }
}
async function generate(req, res, current) {
  const input = JSON.parse((await body(req, 12000)).toString());
  if (!RATIOS.includes(input.ratio) || !SCENES.includes(input.scene) || !Number.isInteger(input.count) || input.count < 1 || input.count > 4) throw error('请选择有效的尺寸、场景和 1–4 张生成数量。');
  if (!current.uploads.has(input.fileId)) throw error('请先上传一张商品图。');
  if (input.conversationId && !current.conversations.has(input.conversationId)) throw error('会话已过期，请开始新的创作。');
  if (typeof input.prompt !== 'string' || input.prompt.length > 2000) throw error('补充要求请控制在 2000 字以内。');
  if (current.active) throw error('当前图片还在生成，请等待完成。', 409);
  current.active = true;
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  const emit = (event, data) => { if (!res.destroyed) res.write(`data: ${JSON.stringify({ event, ...data })}\n\n`); };
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(new Error('生成超过 10 分钟，请检查 Dify 运行记录后重试。')), 600000);
  const heartbeat = setInterval(() => { if (!res.destroyed) res.write(': heartbeat\n\n'); }, 12000);
  let taskId, ended = false, completed = false, failure = null, answer = '', conversationId = input.conversationId || '';
  const urls = new Set(); const registered = new Set(); const images = [];
  const publishImages = () => {
    for (const url of urls) {
      if (registered.has(url) || images.length >= 16) continue;
      try { if (new URL(url).protocol !== 'https:') continue; } catch { continue; }
      registered.add(url);
      const id = randomUUID(); imageCache.set(id, { owner: current.id, url, createdAt: Date.now() });
      const image = { id, url: `/api/images/${id}`, download: `/api/images/${id}?download=1` };
      images.push(image); emit('image', { image });
    }
  };
  const close = () => { if (!ended) controller.abort(new Error('客户端已断开连接。')); };
  res.on('close', close);
  try {
    emit('status', { title: '正在连接商品图 Agent', detail: '已上传商品图，正在启动创作流程。' });
    const file = { type: 'image', transfer_method: 'local_file', upload_file_id: input.fileId };
    const response = await dify('/chat-messages', { method: 'POST', signal: controller.signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
      inputs: { product_image: file, ratio: input.ratio, scene: input.scene, count: input.count },
      query: input.prompt.trim() || `请根据上传的商品图生成 ${input.count} 张商品场景图，图片比例 ${input.ratio}，场景类型：${input.scene}。保持商品外观、颜色与品牌标识一致。`,
      response_mode: 'streaming', user: current.user, conversation_id: conversationId, auto_generate_name: false,
    }) });
    if (!response.headers.get('content-type')?.includes('text/event-stream')) throw error('Dify 未返回流式响应，请检查应用发布状态。', 502);
    let buffer = ''; const decoder = new TextDecoder();
    const handle = raw => {
      const data = raw.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
      if (!data || data === '[DONE]') return;
      const event = JSON.parse(data);
      taskId ||= event.task_id;
      if (event.conversation_id) { conversationId = event.conversation_id; current.conversations.add(conversationId); }
      if (event.event === 'workflow_started') emit('status', { title: '创作流程已启动', detail: 'Agent 正在读取商品信息。' });
      if (['node_started', 'node_finished'].includes(event.event)) {
        const node = event.data || {};
        emit('node', { id: node.id || node.node_id, title: sanitize(node.title || '处理商品图'), state: event.event === 'node_started' ? 'running' : (node.status === 'failed' ? 'failed' : 'done'), elapsed: node.elapsed_time });
        // Only tool output files and final output are image candidates; never echo node inputs or prompts.
        if (event.event === 'node_finished' && ['tool', 'http-request'].includes(node.node_type)) { collectImages(node.outputs, urls); publishImages(); }
      }
      if (['message', 'agent_message', 'message_replace'].includes(event.event)) {
        answer = event.event === 'message_replace' ? event.answer || '' : answer + (event.answer || '');
      }
      if (event.event === 'message_file' && event.type === 'image' && event.belongs_to !== 'user') { collectImages(event, urls, true); publishImages(); }
      if (event.event === 'message_end') completed = true;
      if (event.event === 'workflow_finished') {
        const status = event.data?.status;
        if (status && status !== 'succeeded') failure = sanitize(event.data?.error || `流程状态：${status}`);
        else completed = true;
        collectImages(event.data?.outputs, urls); publishImages();
      }
      if (event.event === 'error') throw error(sanitize(event.message || 'Dify 生成失败。'), 502);
      if (['workflow_paused', 'human_input_required'].includes(event.event)) throw error('Dify 流程等待人工审批，请在 Dify 中处理后继续。', 409);
    };
    for await (const chunk of response.body) {
      buffer += decoder.decode(chunk, { stream: true }); buffer = buffer.replace(/\r\n/g, '\n');
      let index;
      while ((index = buffer.indexOf('\n\n')) >= 0) { const raw = buffer.slice(0, index); buffer = buffer.slice(index + 2); handle(raw); }
      if (buffer.length > 4_000_000) throw error('Dify 响应过大，请检查流程输出。', 502);
    }
    buffer += decoder.decode(); if (buffer.trim()) handle(buffer);
    collectImages(answer, urls); publishImages();
    if (failure) throw error(failure, 502);
    if (!completed) throw error('与 Dify 的连接中断，尚未收到完成信号。请检查运行记录后重试。', 502);
    const cleanAnswer = sanitizeAnswer(answer);
    emit('done', { conversationId, answer: cleanAnswer, imageCount: images.length, requestedCount: input.count, warning: images.length !== input.count ? (images.length ? `本次请求 ${input.count} 张，流程实际返回 ${images.length} 张。` : '流程已结束，但没有返回可展示的图片。请查看回复或检查 Dify 出图节点。') : null });
  } catch (cause) {
    emit('error', { message: sanitize(controller.signal.aborted ? controller.signal.reason?.message : cause.message) || '生成失败，请稍后重试。', conversationId });
    if (taskId && !completed) await dify(`/chat-messages/${encodeURIComponent(taskId)}/stop`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ user: current.user }), signal: AbortSignal.timeout(5000) }).catch(() => {});
  } finally { ended = true; clearTimeout(timeout); clearInterval(heartbeat); res.off('close', close); current.active = false; res.end(); }
}
function sanitizeAnswer(value) {
  return String(value).replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/https?:\/\/[^\s<>"')]+/g, '[图片链接]').replaceAll(apiKey || '\0', '[已隐藏]').trim().slice(0, 12000);
}
export function difyApiPlugin() {
  const middleware = async (req, res, next) => {
    let pathname;
    try { pathname = decodeURIComponent((req.url || '').split('?')[0]); } catch { return json(res, { error: '无效的请求地址。' }, 400); }
    if (/(?:^|\/)\.secrets(?:\/|$)/.test(pathname) || pathname.startsWith('/server/') || pathname.includes(`${process.cwd()}/server/`)) return json(res, { error: '禁止访问服务端私有文件。' }, 403);
    if (!req.url?.startsWith('/api/')) return next();
    res.setHeader('Cache-Control', 'no-store'); res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Referrer-Policy', 'no-referrer');
    try {
      const host = req.headers.host || '';
      if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host)) throw error('仅允许本机访问。', 403);
      if (req.headers.origin && req.headers.origin !== `http://${host}`) throw error('请求来源不受支持。', 403);
      const url = new URL(req.url, `http://${host}`);
      const current = session(req, res);
      if (url.pathname === '/api/health' && req.method === 'GET') {
        const [info, parameters] = await Promise.all([dify('/info').then(r => r.json()), dify('/parameters').then(r => r.json())]);
        if (info.mode !== 'advanced-chat') throw error('当前 API Key 不属于 Chatflow 应用。', 503);
        const fields = parameters.user_input_form.flatMap(item => Object.values(item).map(v => v.variable));
        if (!['product_image', 'ratio', 'scene', 'count'].every(name => fields.includes(name))) throw error('Dify 输入变量已变更，请检查流程参数。', 503);
        return json(res, { ready: true, name: info.name, ratios: RATIOS, scenes: SCENES });
      }
      if (url.pathname === '/api/upload' && req.method === 'POST') {
        const bytes = await body(req);
        const request = new Request('http://localhost/upload', { method: 'POST', headers: { 'Content-Type': req.headers['content-type'] || '' }, body: bytes });
        const form = await request.formData(); const file = form.get('file');
        if (!(file instanceof File) || file.size === 0 || file.size > MAX_IMAGE || !['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) throw error('请上传压缩后不超过 3 MB 的 JPG、PNG 或 WebP 图片。');
        const signature = new Uint8Array(await file.slice(0, 12).arrayBuffer());
        const valid = (signature[0] === 0xff && signature[1] === 0xd8) || (signature[0] === 137 && signature[1] === 80 && signature[2] === 78 && signature[3] === 71) || (Buffer.from(signature).toString('ascii', 0, 4) === 'RIFF' && Buffer.from(signature).toString('ascii', 8, 12) === 'WEBP');
        if (!valid) throw error('图片文件损坏或格式不受支持。');
        const payload = new FormData(); payload.append('file', file, 'product.' + (file.type === 'image/jpeg' ? 'jpg' : file.type.split('/')[1])); payload.append('user', current.user);
        const result = await (await dify('/files/upload', { method: 'POST', body: payload })).json();
        current.uploads.add(result.id); return json(res, { id: result.id, size: file.size });
      }
      if (url.pathname === '/api/generate' && req.method === 'POST') return await generate(req, res, current);
      const id = /^\/api\/images\/([a-f0-9-]{36})$/.exec(url.pathname)?.[1];
      if (id && req.method === 'GET') {
        const item = imageCache.get(id);
        if (!item || item.owner !== current.id) throw error('图片已过期，请重新生成。', 404);
        item.pending ||= publicImage(item.url).then(async data => {
          item.data = data;
          await mkdir(new URL('../local-results/', import.meta.url), { recursive: true });
          const extension = data.type === 'image/jpeg' ? 'jpg' : data.type.split('/')[1];
          await writeFile(new URL(`../local-results/${id}.${extension}`, import.meta.url), data.bytes);
          return data;
        }).catch(cause => { item.pending = null; throw cause; });
        const { bytes, type } = item.data || await item.pending;
        const extension = type === 'image/jpeg' ? 'jpg' : type.split('/')[1];
        res.writeHead(200, { 'Content-Type': type, 'Content-Length': bytes.length, 'Content-Disposition': `${url.searchParams.has('download') ? 'attachment' : 'inline'}; filename="product-${id.slice(0, 8)}.${extension}"` });
        return res.end(bytes);
      }
      throw error('接口不存在。', 404);
    } catch (cause) { if (!res.headersSent) json(res, { error: sanitize(cause.message) }, cause.status || 500); else res.end(); }
  };
  const configure = server => { server.middlewares.use(middleware); };
  const cleanup = setInterval(() => {
    for (const [id, value] of sessions) if (!value.active && Date.now() - value.touched > 86400000) sessions.delete(id);
    for (const [id, value] of imageCache) if (!sessions.has(value.owner) || Date.now() - value.createdAt > 86400000) imageCache.delete(id);
  }, 600000); cleanup.unref();
  return { name: 'local-dify-api', configureServer: configure, configurePreviewServer: configure };
}
