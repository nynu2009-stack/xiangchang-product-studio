import type { Config, Context } from '@netlify/functions';
import { readJob,respond,failure } from '../lib/runtime.mts';
export default async(request:Request,context:Context)=>{
  try{
    const {job}=await readJob(request,context);
    const after=Number(new URL(request.url).searchParams.get('after')||0);
    const start=Number.isSafeInteger(after)&&after>=0?after:0;
    const events=job.events.slice(start);
    if(['queued','running'].includes(job.status)&&Date.now()-job.createdAt>660000)events.push({event:'error',message:'任务超时，尚未收到完成结果。请查看 Dify 运行记录后重试。'});
    return respond({events,status:job.status,cursor:job.events.length});
  }catch(cause){return failure(cause);}
};
export const config:Config={path:'/api/jobs/:id',method:'GET',rateLimit:{action:'rate_limit',aggregateBy:'ip',windowLimit:120,windowSize:60}};
