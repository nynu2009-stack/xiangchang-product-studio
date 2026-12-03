import type {Config,Context} from '@netlify/functions';
import {cache} from '../lib/runtime.mts';
export default async(_request:Request,context:Context)=>{
  const store=cache(context);const deadline=Date.now()+22000;
  for await(const page of store.list({paginate:true})){
    for(const blob of page.blobs){
      if(Date.now()>deadline)return;
      const meta=await store.getMetadata(blob.key);
      if(meta&&Number(meta.metadata.expiresAt)<Date.now())await store.delete(blob.key);
    }
  }
};
export const config:Config={schedule:'0 19 * * *'};
