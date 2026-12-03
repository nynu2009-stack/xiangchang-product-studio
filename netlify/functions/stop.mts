import type {Config,Context} from '@netlify/functions';
import {readJob,respond,failure,sameOrigin,cache,dify} from '../lib/runtime.mts';
export default async(request:Request,context:Context)=>{
  try{
    sameOrigin(request);const {uid,job}=await readJob(request,context);
    if(job.status==='done'||job.status==='error')return respond({stopped:true});
    await cache(context).set(`cancel/${uid}/${job.id}`,'cancel',{metadata:{expiresAt:Date.now()+86400000}});
    if(job.taskId)await dify(`/chat-messages/${encodeURIComponent(job.taskId)}/stop`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({user:`studio-${uid}`}),signal:AbortSignal.timeout(10000)});
    return respond({stopped:true});
  }catch(cause){return failure(cause);}
};
export const config:Config={path:'/api/jobs/:id/stop',method:'POST'};
