import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
const error = (message, status = 400) => Object.assign(new Error(message), {status});
function publicAddress(address) {
  if (isIP(address) === 4) {
    const [a, b] = address.split('.').map(Number);
    return !(a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127));
  }
  // Accept globally routed IPv6 only; reject mapped IPv4 and local ranges.
  return /^[23][0-9a-f]{3}:/i.test(address);
}
export async function publicImage(url, redirects = 0) {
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
  for await (const chunk of response.body) { size += chunk.length; if (size > 16_000_000) throw error('生成图片超过下载大小限制。', 502); chunks.push(chunk); }
  return { bytes: Buffer.concat(chunks), type };
}
export function collectImages(value, urls, fileContext = false, depth = 0) {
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
