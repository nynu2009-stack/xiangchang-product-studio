import type { Config, Context } from '@netlify/functions';
import { dify, failure, fail, respond, session, sameOrigin, secret, RATIOS, SCENES } from '../lib/runtime.mts';
export default async (request: Request, context: Context) => {
  try {
    sameOrigin(request); secret(); const user = session(request, context);
    const [info, parameters] = await Promise.all([dify('/info').then(r => r.json()), dify('/parameters').then(r => r.json())]);
    if (info.mode !== 'advanced-chat') throw fail('当前 Dify 应用不是 Chatflow。', 503);
    const variables = (parameters.user_input_form || []).flatMap((item: Record<string, any>) => Object.values(item).map((value: any) => value.variable));
    if (!['product_image','ratio','scene','count'].every(key => variables.includes(key))) throw fail('Dify 输入参数已变更，请联系管理员。', 503);
    return respond({ ready:true, mode:'jobs', name:info.name, ratios:RATIOS, scenes:SCENES }, 200, user.cookie);
  } catch (cause) { return failure(cause); }
};
export const config: Config = { path:'/api/health', method:'GET', rateLimit:{action:'rate_limit',aggregateBy:'ip',windowLimit:30,windowSize:60} };
