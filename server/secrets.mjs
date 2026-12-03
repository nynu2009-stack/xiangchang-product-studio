import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile, chmod } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const directory = new URL('../.secrets/', import.meta.url);
export async function loadApiKey() {
  if (process.env.DIFY_API_KEY) return process.env.DIFY_API_KEY.trim();
  const master = process.env.DIFY_MASTER_KEY
    ? Buffer.from(process.env.DIFY_MASTER_KEY, 'base64')
    : await readFile(new URL('master.key', directory));
  const payload = JSON.parse(await readFile(new URL('dify.enc', directory), 'utf8'));
  const decipher = createDecipheriv('aes-256-gcm', master, Buffer.from(payload.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(payload.tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(payload.data, 'base64')), decipher.final()]).toString();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.stdout.write('Paste Dify API key (input hidden), then Enter: ');
  if (process.stdin.isTTY) process.stdin.setRawMode(true);
  process.stdin.resume();
  let input = '';
  process.stdin.on('data', async chunk => {
    const text = chunk.toString();
    if (text.includes('\u0003')) process.exit(130);
    if (!/[\r\n]/.test(text)) { input += text; return; }
    input += text.replace(/[\r\n]/g, '');
    if (process.stdin.isTTY) process.stdin.setRawMode(false);
    process.stdin.pause();
    const key = input.trim().replace(/^<|>$/g, '');
    if (!/^app-[\w-]+$/.test(key)) { console.error('\nInvalid Dify app key.'); process.exit(1); }
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await chmod(directory, 0o700);
    const master = process.env.DIFY_MASTER_KEY ? Buffer.from(process.env.DIFY_MASTER_KEY, 'base64') : randomBytes(32);
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', master, iv);
    const encrypted = Buffer.concat([cipher.update(key), cipher.final()]);
    if (!process.env.DIFY_MASTER_KEY) await writeFile(new URL('master.key', directory), master, { mode: 0o600 });
    await writeFile(new URL('dify.enc', directory), JSON.stringify({ version: 1, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: encrypted.toString('base64') }), { mode: 0o600 });
    console.log('\nAPI key encrypted and saved on the server.');
  });
}
