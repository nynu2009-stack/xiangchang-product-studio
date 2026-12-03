import type { Config, Context } from '@netlify/functions';
import { dify, failure, fail, respond, session, sameOrigin, seal } from '../lib/runtime.mts';
export default async (request: Request, context: Context) => {
  try {
    sameOrigin(request); const user = session(request, context);
    const buffer = await request.arrayBuffer();
    if (buffer.byteLength > 3_065_536) throw fail('图片过大，请先等待浏览器完成压缩。', 413);
    const parsed = new Request(request.url, {method:'POST',headers:{'Content-Type':request.headers.get('content-type') || ''},body:buffer});
    const form = await parsed.formData(); const file = form.get('file');
    if (!(file instanceof File) || !file.size || file.size > 3_000_000 || !['image/jpeg','image/png','image/webp'].includes(file.type)) throw fail('请上传不超过 3 MB 的 JPG、PNG 或 WebP 图片。');
    const signature = Buffer.from(await file.slice(0,12).arrayBuffer());
    if (!((signature[0] === 255 && signature[1] === 216) || signature.toString('hex',0,4) === '89504e47' || (signature.toString('ascii',0,4) === 'RIFF' && signature.toString('ascii',8,12) === 'WEBP'))) throw fail('图片格式不正确或文件已损坏。');
    const payload = new FormData(); payload.append('file',file,`product.${file.type === 'image/jpeg' ? 'jpg' : file.type.split('/')[1]}`); payload.append('user',`studio-${user.uid}`);
    const uploaded = await (await dify('/files/upload',{method:'POST',body:payload})).json();
    return respond({id:seal('upload',{uid:user.uid,id:uploaded.id}),size:file.size},200,user.cookie);
  } catch (cause) { return failure(cause); }
};
export const config: Config = {path:'/api/upload',method:'POST',rateLimit:{action:'rate_limit',aggregateBy:'ip',windowLimit:20,windowSize:3600}};
