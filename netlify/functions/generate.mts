import { randomUUID } from 'node:crypto';
import type { Config, Context } from '@netlify/functions';
import { failure, fail, respond, session, sameOrigin, seal, validate, cache, jobKey, type Job } from '../lib/runtime.mts';
export default async (request: Request, context: Context) => {
  try {
    sameOrigin(request); const user = session(request,context);
    const raw = await request.text(); if (raw.length > 20000) throw fail('请求内容过长。',413);
    let input; try {input=JSON.parse(raw);} catch {throw fail('请求格式无效。');}
    const valid = validate(input,user.uid); const id = randomUUID(); const createdAt = Date.now();
    const job:Job={id,uid:user.uid,input:valid,status:'queued',events:[{event:'status',title:'正在启动创作任务',detail:'商品图已上传，准备开始生成。'}],createdAt,updatedAt:createdAt};
    await cache(context).setJSON(jobKey(user.uid,id),job,{metadata:{expiresAt:createdAt+86400000}});
    return respond({jobId:id,ticket:seal('job',{uid:user.uid,id},5*60*1000)},202,user.cookie);
  } catch(cause) {return failure(cause);}
};
export const config:Config={path:'/api/generate',method:'POST',rateLimit:{action:'rate_limit',aggregateBy:'ip',windowLimit:12,windowSize:3600}};
