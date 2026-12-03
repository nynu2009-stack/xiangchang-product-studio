import type { Config, Context } from '@netlify/functions';
import { cache, unseal, jobKey, safeError, type Job, type StudioEvent } from '../lib/runtime.mts';
import { runDify } from '../lib/run-dify.mts';
export default async (request:Request,context:Context) => {
  let store, job:Job|null=null, key='';
  try {
    const raw=await request.text(); if(raw.length>20000)return;
    const input=JSON.parse(raw); const ticket=unseal(input.ticket,'job');
    if(ticket.id!==input.jobId)return;
    store=cache(context); key=jobKey(ticket.uid,ticket.id);
    job=await store.get(key,{type:'json'}) as Job|null;
    if(!job || job.status!=='queued' || job.uid!==ticket.uid)return;
    // One immutable invocation receipt prevents platform retries from billing another generation.
    const claimed=await store.set(`claims/${ticket.uid}/${ticket.id}`,'started',{onlyIfNew:true,metadata:{expiresAt:Date.now()+86400000}});
    if(!claimed.modified)return;
    job.status='running';job.updatedAt=Date.now();
    await store.setJSON(key,job,{metadata:{expiresAt:job.createdAt+86400000}});
    const controller=new AbortController();
    const timeout=setTimeout(()=>controller.abort(new Error('生成超过 10 分钟，请检查 Dify 运行记录后重试。')),600000);
    let checking=false;
    const cancellation=setInterval(async()=>{
      if(checking)return;checking=true;
      try {if(await store!.get(`cancel/${ticket.uid}/${ticket.id}`))controller.abort(new Error('已请求停止生成。'));}
      catch {controller.abort(new Error('无法读取任务状态，已停止等待，请检查运行记录。'));}
      finally {checking=false;}
    },3000);
    try {
      await runDify(job.input,job.uid,async(event:StudioEvent)=>{
        if(controller.signal.aborted)throw controller.signal.reason;
        job!.events.push(event);job!.updatedAt=Date.now();
        if(job!.events.length>1000)throw new Error('流程步骤过多，请检查 Dify 配置。');
        if(event.event==='done')job!.status='done';
        await store!.setJSON(key,job,{metadata:{expiresAt:job!.createdAt+86400000}});
      },async(taskId:string)=>{job!.taskId=taskId;await store!.setJSON(key,job,{metadata:{expiresAt:job!.createdAt+86400000}});},controller.signal);
    } finally {clearTimeout(timeout);clearInterval(cancellation);}
  } catch(cause) {
    // Handle failures here: throwing would cause Netlify to invoke the paid workflow again.
    if(store && job){job.status='error';job.updatedAt=Date.now();job.events.push({event:'error',message:safeError(cause)});await store.setJSON(key,job,{metadata:{expiresAt:job.createdAt+86400000}}).catch(()=>{});}
    console.error('Generation failed:',safeError(cause));
  }
};
export const config:Config={background:true,path:'/api/run',method:'POST',rateLimit:{action:'rate_limit',aggregateBy:'ip',windowLimit:20,windowSize:3600}};
