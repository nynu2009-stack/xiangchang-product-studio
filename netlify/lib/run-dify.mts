import { randomUUID } from 'node:crypto';
import { collectImages } from './images.mjs';
import { dify, fail, safeError, seal, type Generation, type StudioEvent } from './runtime.mts';

export async function runDify(input: Generation, uid: string, emit: (event: StudioEvent) => Promise<void>, onTask: (id: string) => Promise<void>, signal: AbortSignal) {
  const urls = new Set<string>(); const registered = new Set<string>();
  let answer = '', conversationId = input.conversationId, completed = false, workflowFailed = '', taskId = '';
  async function publishImages() {
    for (const url of urls) {
      if (registered.has(url) || registered.size >= 16) continue;
      try { if (new URL(url).protocol !== 'https:') continue; } catch { continue; }
      registered.add(url);
      const id = randomUUID(); const token = seal('image', { uid, url, id });
      await emit({ event: 'image', image: { id, url: `/api/images/${token}`, download: `/api/images/${token}?download=1` } });
    }
  }
  try {
    const file = { type: 'image', transfer_method: 'local_file', upload_file_id: input.fileId };
    const response = await dify('/chat-messages', { method: 'POST', signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ inputs: { product_image: file, ratio: input.ratio, scene: input.scene, count: input.count }, query: `请生成 ${input.count} 张商品场景图，比例 ${input.ratio}，场景类型：${input.scene}。保持商品外观、颜色与品牌标识一致。${input.prompt ? `补充要求：${input.prompt}` : ''}`, response_mode: 'streaming', user: `studio-${uid}`, conversation_id: conversationId, auto_generate_name: false }) });
    if (!response.headers.get('content-type')?.includes('text/event-stream') || !response.body) throw fail('Dify 没有返回预期的流式结果。', 502);
    let buffer = ''; const decoder = new TextDecoder();
    async function handle(frame: string) {
      const data = frame.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
      if (!data || data === '[DONE]') return;
      const event = JSON.parse(data);
      if (event.task_id && !taskId) { taskId = event.task_id; await onTask(taskId); }
      if (event.conversation_id) conversationId = event.conversation_id;
      if (event.event === 'workflow_started') await emit({ event: 'status', title: '创作流程已启动', detail: 'Agent 正在读取商品信息。' });
      if (['node_started', 'node_finished'].includes(event.event)) {
        const node = event.data || {};
        await emit({ event: 'node', id: node.id || node.node_id, title: safeError(new Error(node.title || '处理商品图')), state: event.event === 'node_started' ? 'running' : node.status === 'failed' ? 'failed' : 'done', elapsed: node.elapsed_time });
        if (event.event === 'node_finished' && ['tool', 'http-request'].includes(node.node_type)) { collectImages(node.outputs, urls); await publishImages(); }
      }
      if (['message', 'agent_message', 'message_replace'].includes(event.event)) answer = event.event === 'message_replace' ? event.answer || '' : answer + (event.answer || '');
      if (answer.length > 500000) throw fail('Dify 回复过长，请检查流程输出。', 502);
      if (event.event === 'message_file' && event.type === 'image' && event.belongs_to !== 'user') { collectImages(event, urls, true); await publishImages(); }
      if (event.event === 'message_end') completed = true;
      if (event.event === 'workflow_finished') {
        if (event.data?.status && event.data.status !== 'succeeded') workflowFailed = event.data.error || '工作流执行失败。';
        else completed = true;
        collectImages(event.data?.outputs, urls); await publishImages();
      }
      if (event.event === 'error') throw fail(safeError(new Error(event.message || 'Dify 生成失败。')), 502);
      if (['workflow_paused', 'human_input_required'].includes(event.event)) throw fail('Dify 流程正在等待人工审批，请在 Dify 中处理。', 409);
    }
    for await (const chunk of response.body as any) {
      buffer += decoder.decode(chunk, { stream: true }); buffer = buffer.replace(/\r\n/g, '\n');
      let boundary;
      while ((boundary = buffer.indexOf('\n\n')) >= 0) { const frame = buffer.slice(0, boundary); buffer = buffer.slice(boundary + 2); await handle(frame); }
      if (buffer.length > 4_000_000) throw fail('Dify 输出过大，请检查流程。', 502);
    }
    buffer += decoder.decode(); if (buffer.trim()) await handle(buffer);
    if (signal.aborted) throw signal.reason;
    collectImages(answer, urls); await publishImages();
    if (workflowFailed) throw fail(workflowFailed, 502);
    if (!completed) throw fail('与 Dify 的连接已中断，尚未收到完成信号。', 502);
    await emit({ event: 'done', conversationId: conversationId ? seal('conversation', { uid, id: conversationId }) : '', answer: answer.replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/https?:\/\/[^\s<>"')]+/g, '[图片链接]').replace(/app-[A-Za-z0-9_-]{16,}/g, '[已隐藏]').trim().slice(0,12000), imageCount: registered.size, requestedCount: input.count, warning: registered.size === input.count ? null : registered.size ? `本次请求 ${input.count} 张，流程实际返回 ${registered.size} 张。` : '流程结束，但未返回图片。请查看 Agent 回复或检查 Dify 出图节点。' });
  } catch (cause) {
    if (taskId && !completed) await dify(`/chat-messages/${encodeURIComponent(taskId)}/stop`, { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({user:`studio-${uid}`}), signal:AbortSignal.timeout(5000) }).catch(() => {});
    throw cause;
  }
}
