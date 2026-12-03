import type {Config,Context} from '@netlify/functions';
import {createHash} from 'node:crypto';
import {unseal,session,fail,failure,cache} from '../lib/runtime.mts';
import {publicImage} from '../lib/images.mjs';
export default async(request:Request,context:Context)=>{
  try{
    const {uid}=session(request,context);const image=unseal(context.params.token,'image');
    if(image.uid!==uid)throw fail('图片不属于当前会话。',403);
    const key=`images/${uid}/${createHash('sha256').update(image.url).digest('hex')}`;const store=cache(context);
    const stored=await store.getWithMetadata(key,{type:'arrayBuffer'});
    let bytes:Uint8Array,type:string;
    if(stored){bytes=new Uint8Array(stored.data);type=String(stored.metadata.type);}
    else {const result=await publicImage(image.url);bytes=new Uint8Array(result.bytes);type=result.type;await store.set(key,bytes.buffer as ArrayBuffer,{metadata:{type,expiresAt:image.exp}});}
    const extension=type==='image/jpeg'?'jpg':type.split('/')[1];
    return new Response(bytes as BodyInit,{headers:{'Content-Type':type,'Cache-Control':'private, max-age=3600','X-Content-Type-Options':'nosniff','Content-Disposition':`${new URL(request.url).searchParams.has('download')?'attachment':'inline'}; filename="product-${image.id.slice(0,8)}.${extension}"`}});
  }catch(cause){return failure(cause);}
};
export const config:Config={path:'/api/images/:token',method:'GET'};
