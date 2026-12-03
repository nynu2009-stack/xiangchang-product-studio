'use client';

import { useEffect, useRef, useState } from 'react';
import { Aperture, Plus, Sparkles, ImagePlus, Check, X, Download, LoaderCircle, ChevronDown, ScanLine, Layers, CircleAlert, RotateCcw, Expand, Square } from 'lucide-react';

const RATIOS = ['1:1', '3:4', '4:3', '2:3', '3:2', '16:9', '9:16'];
const SCENES = ['两种都要', '纯商品展示场景', '人机交互场景'];
type Product = { file: File; preview: string; originalSize: number; originalName: string; fileId?: string };
type ResultImage = { id: string; url: string; download: string };
type Step = { id: string; title: string; state: string; elapsed?: number };
type Turn = { id: string; prompt: string; ratio: string; scene: string; count: number; product: string; status: 'running' | 'done' | 'error'; title: string; detail: string; steps: Step[]; images: ResultImage[]; answer: string; warning?: string; started: number; finished?: number };
const size = (bytes: number) => bytes >= 1000000 ? `${(bytes / 1000000).toFixed(2)} MB` : `${Math.round(bytes / 1000)} KB`;

async function compressPhoto(source: File): Promise<File> {
  if (source.size > 60_000_000) throw new Error('这张图片超过 60 MB，请换一张较小的商品照。');
  if (!source.type.startsWith('image/') && !/\.(heic|heif|jpe?g|png|webp|avif)$/i.test(source.name)) throw new Error('请选择 JPG、PNG、WebP 或 HEIC 格式的图片。');
  let blob: Blob = source;
  let bitmap: ImageBitmap;
  try { bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' }); }
  catch {
    if (!/heic|heif/i.test(source.type + source.name)) throw new Error('无法读取这张图片，请换一张完整的 JPG、PNG 或 WebP 图片。');
    const { default: heic2any } = await import('heic2any');
    const converted = await heic2any({ blob: source, toType: 'image/jpeg', quality: 0.92 });
    blob = Array.isArray(converted) ? converted[0] : converted;
    bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' });
  }
  try {
    let edge = Math.min(2560, Math.max(bitmap.width, bitmap.height));
    for (let round = 0; round < 7; round++) {
      const scale = edge / Math.max(bitmap.width, bitmap.height);
      const canvas = document.createElement('canvas'); canvas.width = Math.max(1, Math.round(bitmap.width * scale)); canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = canvas.getContext('2d'); if (!context) throw new Error('浏览器暂时无法处理图片，请刷新后重试。');
      context.fillStyle = '#ffffff'; context.fillRect(0, 0, canvas.width, canvas.height); context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      for (const quality of [0.92, 0.82, 0.7, 0.55]) {
        const output = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
        if (output && output.size <= 3_000_000) return new File([output], source.name.replace(/\.[^.]+$/, '') + '.jpg', { type: 'image/jpeg' });
      }
      edge = Math.round(edge * 0.75);
    }
    throw new Error('图片压缩失败，请尝试另一张图片。');
  } finally { bitmap.close(); }
}

function PhotoCard({ image, index, open }: { image: ResultImage; index: number; open: () => void }) {
  const [failed, setFailed] = useState(false);
  return <figure className="result-card">
    {failed ? <div className="image-error"><CircleAlert size={24} /><span>图片暂时加载失败</span><button onClick={() => setFailed(false)}>重新加载</button></div> : <button className="image-open" aria-label={`放大第 ${index + 1} 张图片`} onClick={open}><img src={image.url} alt={`生成的商品场景图 ${index + 1}`} onError={() => setFailed(true)} /><span className="expand"><Expand size={18} /></span></button>}
    <figcaption><span>场景图 {String(index + 1).padStart(2, '0')}</span><a href={image.download} download aria-label={`下载第 ${index + 1} 张图片`}><Download size={16} />下载原图</a></figcaption>
  </figure>;
}

export default function Home() {
  const [product, setProduct] = useState<Product | null>(null);
  const [ratio, setRatio] = useState('1:1');
  const [scene, setScene] = useState('两种都要');
  const [count, setCount] = useState(2);
  const [prompt, setPrompt] = useState('');
  const [compressing, setCompressing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [notice, setNotice] = useState('');
  const [connection, setConnection] = useState<'checking' | 'ready' | 'error'>('checking');
  const [turns, setTurns] = useState<Turn[]>([]);
  const [conversationId, setConversationId] = useState('');
  const [now, setNow] = useState(0);
  const [lightbox, setLightbox] = useState<ResultImage | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const abort = useRef<AbortController | null>(null);
  const activeJob = useRef<string | null>(null);
  const activeTurn = useRef<HTMLDivElement>(null);
  const previewUrls = useRef<string[]>([]);
  const dialog = useRef<HTMLDialogElement>(null);
  const selectionVersion = useRef(0);

  async function checkConnection() {
    setConnection('checking');
    try { const response = await fetch('/api/health'); const body = await response.json() as { error?: string }; if (!response.ok) throw new Error(body.error); setConnection('ready'); setNotice(''); }
    catch (error) { setConnection('error'); setNotice(error instanceof Error ? error.message : '暂时无法连接服务，请检查网络。'); }
  }
  useEffect(() => { void checkConnection(); return () => { abort.current?.abort(); previewUrls.current.forEach(url => URL.revokeObjectURL(url)); }; }, []);
  useEffect(() => { if (!busy) return; setNow(Date.now()); const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer); }, [busy]);
  useEffect(() => { if (lightbox) dialog.current?.showModal(); else dialog.current?.close(); }, [lightbox]);

  async function selectPhoto(file?: File) {
    if (!file || busy) return;
    const version = ++selectionVersion.current;
    setCompressing(true); setNotice('');
    try {
      const compressed = await compressPhoto(file);
      if (version !== selectionVersion.current) return;
      const preview = URL.createObjectURL(compressed); previewUrls.current.push(preview);
      setProduct({ file: compressed, preview, originalSize: file.size, originalName: file.name }); setConversationId('');
    } catch (error) { if (version === selectionVersion.current) setNotice(error instanceof Error ? error.message : '图片处理失败，请换一张商品照。'); }
    finally { if (version === selectionVersion.current) setCompressing(false); if (fileInput.current) fileInput.current.value = ''; }
  }
  function updateTurn(id: string, update: Partial<Turn> | ((turn: Turn) => Partial<Turn>)) {
    setTurns(current => current.map(turn => turn.id === id ? { ...turn, ...(typeof update === 'function' ? update(turn) : update) } : turn));
  }
  async function generate() {
    if (!product || busy || compressing) return;
    const id = crypto.randomUUID(); const started = Date.now();
    const requestPrompt = prompt.trim(); const controller = new AbortController(); abort.current = controller;
    setBusy(true); setNotice(''); setPrompt('');
    setTurns(current => [...current, { id, prompt: requestPrompt || '为这件商品，创造新的场景。', ratio, scene, count, product: product.preview, status: 'running', title: '正在上传商品图', detail: '图片已在浏览器处理完成，正在交给 Agent。', steps: [], images: [], answer: '', started }]);
    requestAnimationFrame(() => activeTurn.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    let terminal = false;
    try {
      let fileId = product.fileId;
      if (!fileId) {
        const form = new FormData(); form.append('file', product.file);
        const response = await fetch('/api/upload', { method: 'POST', body: form, signal: controller.signal }); const data = await response.json() as { error?: string; id?: string };
        if (!response.ok) throw new Error(data.error || '商品图上传失败。');
        fileId = data.id; setProduct(current => current ? { ...current, fileId } : current);
      }
      updateTurn(id, { title: '商品图上传完成', detail: '正在启动创作流程。' });
      const response = await fetch('/api/generate', { method: 'POST', signal: controller.signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fileId, ratio, scene, count, prompt: requestPrompt, conversationId }) });
      if (!response.ok) { const data = await response.json() as { error?: string; id?: string }; throw new Error(data.error || '生成请求失败。'); }

      const consume = (frame: string) => {
        const text = frame.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n'); if (!text) return;
        const event = JSON.parse(text);
        if (event.event === 'status') updateTurn(id, { title: event.title, detail: event.detail });
        if (event.event === 'node') updateTurn(id, turn => ({ title: event.state === 'running' ? event.title : turn.title, detail: event.state === 'running' ? '正在执行此步骤，完成后会自动更新。' : turn.detail, steps: turn.steps.some(step => step.id === event.id) ? turn.steps.map(step => step.id === event.id ? event : step) : [...turn.steps, event] }));
        if (event.event === 'image') updateTurn(id, turn => ({ images: turn.images.some(image => image.id === event.image.id) ? turn.images : [...turn.images, event.image] }));
        if (event.event === 'done') { terminal = true; if (event.conversationId) setConversationId(event.conversationId); updateTurn(id, { status: 'done', title: event.imageCount ? '你的商品，新场景已就绪。' : 'Agent 已回复', detail: '', answer: event.answer, warning: event.warning, finished: Date.now() }); }
        if (event.event === 'error') { terminal = true; if (event.conversationId) setConversationId(event.conversationId); updateTurn(id, { status: 'error', title: '这次创作未能完成', detail: event.message, finished: Date.now() }); }
      };
      if (response.headers.get('content-type')?.includes('application/json')) {
        const job = await response.json() as { jobId: string; ticket: string };
        activeJob.current = job.jobId;
        const launched = await fetch('/api/run', { method: 'POST', signal: controller.signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(job) });
        if (!launched.ok) throw new Error('后台任务未能启动，请稍后重试。');
        let cursor = 0;
        while (!terminal) {
          if (Date.now() - started > 720000) throw new Error('生成等待超时，请检查 Dify 运行记录后重试。');
          const status = await fetch(`/api/jobs/${job.jobId}?after=${cursor}`, { signal: controller.signal, cache: 'no-store' });
          const result = await status.json() as { error?: string; cursor: number; events: unknown[] };
          if (!status.ok) throw new Error(result.error || '暂时无法读取生成进度。');
          for (const event of result.events) consume(`data: ${JSON.stringify(event)}`);
          cursor = result.cursor;
          if (!terminal) await new Promise<void>((resolve, reject) => {
            const stop = () => { clearTimeout(timer); reject(new DOMException('已取消', 'AbortError')); };
            const timer = setTimeout(() => { controller.signal.removeEventListener('abort', stop); resolve(); }, 2000);
            controller.signal.addEventListener('abort', stop, { once: true });
            if (controller.signal.aborted) stop();
          });
        }
      } else {
        if (!response.body) throw new Error('浏览器无法接收生成进度，请换一个浏览器重试。');
        const reader = response.body.getReader(); const decoder = new TextDecoder(); let buffer = '';
        while (true) { const { done, value } = await reader.read(); if (done) break; buffer += decoder.decode(value, { stream: true }); let boundary; while ((boundary = buffer.indexOf('\n\n')) >= 0) { consume(buffer.slice(0, boundary)); buffer = buffer.slice(boundary + 2); } }
        buffer += decoder.decode(); if (buffer.trim()) consume(buffer);
      }
      if (!terminal) throw new Error('连接已中断，未收到完成结果。请稍后重试。');
    } catch (error) {
      if (activeJob.current) {
        try {
          const stopped = await fetch(`/api/jobs/${activeJob.current}/stop`, { method: 'POST' });
          if (!stopped.ok) setNotice('停止请求未确认，请到 Dify 检查任务状态，避免重复生成。');
        } catch { setNotice('网络中断，尚未确认任务停止，请到 Dify 检查运行状态。'); }
      }
      updateTurn(id, { status: 'error', title: controller.signal.aborted ? '已停止等待' : '这次创作未能完成', detail: controller.signal.aborted ? '已请求停止生成。你可以调整要求后重新生成。' : error instanceof Error ? error.message : '网络出现问题，请稍后重试。', finished: Date.now() });
    } finally { setBusy(false); abort.current = null; activeJob.current = null; }
  }
  function reset() {
    if (busy) return;
    selectionVersion.current++; setProduct(null); setTurns([]); setConversationId(''); setPrompt(''); setNotice(''); setCompressing(false);
    previewUrls.current.forEach(url => URL.revokeObjectURL(url)); previewUrls.current = [];
  }

  return <div className="studio-shell">
    <header className="topbar"><a className="brand" href="/" aria-label="像场 Studio 首页"><span className="brand-mark"><Aperture size={25} strokeWidth={1.65} /></span><span>像场<span className="brand-en">STUDIO</span></span></a><span className="header-caption">给商品一个好场景</span><button className="new-button" onClick={reset} disabled={busy}><Plus size={17} />新的创作</button></header>
    <main className={turns.length ? 'workspace has-turns' : 'workspace'}>
      {!turns.length && <section className="welcome">
        <div className="eyebrow"><span className="small-spark"><Sparkles size={14} /></span>你的 AI 商品摄影师</div>
        <h1>一张商品照，<br className="mobile-break" /><span>无限新场景。</span></h1>
        <p className="welcome-copy">从随手拍到品牌大片，让商品成为画面的主角。<br />上传照片，剩下的交给灵感。</p>
        <div className="scene-sketch" aria-hidden="true"><div className="sketch-line" /><div className="sketch-card sketch-left"><span className="sketch-label">PRODUCT</span><div className="bottle"><div /><span /></div><div className="podium" /></div><div className="sketch-card sketch-middle"><div className="sketch-glow" /><Aperture size={42} strokeWidth={1} /><span>想象，即成像</span><div className="corner top-left" /><div className="corner bottom-right" /></div><div className="sketch-card sketch-right"><div className="sketch-sun" /><div className="arch" /><span className="sketch-label">NEW PERSPECTIVE</span></div><span className="sketch-star star-one">✦</span><span className="sketch-star star-two">✧</span></div>
      </section>}
      <section className="conversation" aria-label="创作对话">
        {turns.map((turn, turnIndex) => <div key={turn.id} className="turn" ref={turnIndex === turns.length - 1 ? activeTurn : undefined}>
          <div className="user-message"><img src={turn.product} alt="本轮上传的商品照片" /><div><p>{turn.prompt}</p><div className="request-tags"><span>{turn.ratio}</span><span>{turn.scene}</span><span>{turn.count} 张</span></div></div></div>
          <div className="agent-label"><span className="mini-brand"><Aperture size={17} /></span><strong>像场 Agent</strong><span>为你创作</span></div>
          <div className={`agent-response ${turn.status}`}>
            <div className="response-heading"><span>{turn.status === 'running' ? <LoaderCircle className="spin" size={20} /> : turn.status === 'error' ? <CircleAlert size={20} /> : <Check size={20} />}<h2>{turn.title}</h2></span><time>{Math.max(0, Math.round(((turn.finished || now || turn.started) - turn.started) / 1000))} 秒</time></div>
            {turn.detail && <p className="response-detail">{turn.detail}</p>}
            {turn.status === 'running' && <div className="live-progress"><span /></div>}
            {!!turn.steps.length && <details className="steps" open={turn.status === 'running'}><summary><ScanLine size={15} />{turn.status === 'running' ? '实时创作进度' : '查看创作过程'}<span>{turn.steps.filter(step => step.state === 'done').length} 个步骤已完成</span><ChevronDown size={14} /></summary><ol>{turn.steps.map(step => <li key={step.id} className={step.state}>{step.state === 'running' && turn.status === 'running' ? <LoaderCircle className="spin" size={14} /> : step.state === 'done' ? <Check size={14} /> : <CircleAlert size={14} />}<span>{step.title}</span>{typeof step.elapsed === 'number' && <time>{step.elapsed.toFixed(1)}s</time>}</li>)}</ol></details>}
            {turn.status === 'running' && <p className="wait-note">好图值得稍等片刻，通常需要 1–2 分钟。请保持页面打开。</p>}
            {!!turn.images.length && <div className="image-wall" style={{ '--image-ratio': turn.ratio.replace(':', '/') } as React.CSSProperties}>{turn.images.map((image, index) => <PhotoCard key={image.id} image={image} index={index} open={() => setLightbox(image)} />)}</div>}
            {turn.warning && <p className="warning"><CircleAlert size={16} />{turn.warning}</p>}
            {turn.answer && <details className="answer" open={!turn.images.length}><summary>Agent 的回复<ChevronDown size={14} /></summary><p>{turn.answer}</p></details>}
            {turn.status === 'error' && <button className="retry-button" onClick={() => { setPrompt(turn.prompt); setRatio(turn.ratio); setScene(turn.scene); setCount(turn.count); fileInput.current?.closest('form')?.scrollIntoView({ behavior: 'smooth' }); }} disabled={busy}><RotateCcw size={15} />调整后重试</button>}
            {turn.status === 'done' && turn.images.length > 0 && <div className="result-foot"><Sparkles size={14} />喜欢这个方向？在下方继续描述，打磨下一版。</div>}
          </div>
        </div>)}
      </section>
      <form className="composer" onSubmit={event => { event.preventDefault(); void generate(); }} onDragOver={event => { event.preventDefault(); if (!busy) setDragging(true); }} onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setDragging(false); }} onDrop={event => { event.preventDefault(); setDragging(false); void selectPhoto(event.dataTransfer.files[0]); }}>
        <div className="composer-heading"><span><ImagePlus size={18} />{turns.length ? '继续你的创作' : '从一张商品图开始'}</span><span className="composer-step">一张照片，就是起点</span></div>
        <input className="visually-hidden" type="file" id="product-file" ref={fileInput} accept="image/jpeg,image/png,image/webp,image/heic,image/heif,image/avif,.heic,.heif" onChange={event => void selectPhoto(event.target.files?.[0])} disabled={busy || compressing} aria-label="上传商品图" />
        <div className={`input-area ${dragging ? 'dragging' : ''}`}>
          {product ? <div className="selected-product"><img src={product.preview} alt="已选择的商品图" /><div><span className="file-name">{product.originalName}</span><span className="file-info"><Check size={13} />{size(product.originalSize)} → {size(product.file.size)}</span><span className="file-caption">已优化，适合生成</span></div><button className="remove-file" type="button" aria-label="移除商品图" disabled={busy || compressing} onClick={() => { setProduct(null); setConversationId(''); }}><X size={15} /></button></div> : <button type="button" className="upload-zone" onClick={() => fileInput.current?.click()} disabled={busy || compressing}>{compressing ? <LoaderCircle className="spin" size={24} /> : <ImagePlus size={27} strokeWidth={1.5} />}<span>{compressing ? '正在处理照片…' : '点击上传商品图'}<small>{compressing ? '旋转校正 · 自动压缩' : '或将照片拖到这里'}</small></span><span className="upload-plus"><Plus size={18} /></span></button>}
          {compressing && product && <p className="processing"><LoaderCircle className="spin" size={14} />正在优化新照片…</p>}
          <textarea aria-label="补充创作要求" placeholder={turns.length ? '想换个背景、调整光线？告诉我你的新想法…' : '描述你想要的氛围，例如：清晨自然光、极简家居、温暖的生活感…（选填）'} value={prompt} maxLength={2000} onChange={event => setPrompt(event.target.value)} disabled={busy} rows={2} onKeyDown={event => { if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') { event.preventDefault(); void generate(); } }} />
        </div>
        <div className="controls"><div className="control-group"><label htmlFor="ratio"><ScanLine size={15} />画面比例</label><div className="select-wrap"><select id="ratio" value={ratio} onChange={event => { setRatio(event.target.value); setConversationId(''); }} disabled={busy}>{RATIOS.map(value => <option key={value}>{value}</option>)}</select><ChevronDown size={13} /></div></div><div className="control-separator" /><div className="control-group scene-control"><label htmlFor="scene"><Layers size={15} />场景</label><div className="select-wrap"><select id="scene" value={scene} onChange={event => { setScene(event.target.value); setConversationId(''); }} disabled={busy}>{SCENES.map(value => <option key={value}>{value}</option>)}</select><ChevronDown size={13} /></div></div><div className="control-separator" /><div className="control-group count-control"><span id="count-label">数量</span><div className="count-options" role="group" aria-labelledby="count-label">{[1, 2, 3, 4].map(value => <button type="button" key={value} aria-pressed={value === count} onClick={() => { setCount(value); setConversationId(''); }} disabled={busy}>{value}</button>)}</div><span className="unit">张</span></div></div>
        {notice && <div className="notice" role="alert"><CircleAlert size={17} /><span>{notice}</span>{connection === 'error' && <button type="button" onClick={() => void checkConnection()}>重新连接</button>}</div>}
        <div className="composer-footer"><span className="upload-hint"><span className="hint-icon"><Check size={11} /></span>手机照片也可以，自动压缩至 3 MB 内</span>{busy ? <button type="button" className="stop-button" onClick={() => abort.current?.abort()}><Square size={13} />停止生成</button> : <button type="submit" className="generate-button" disabled={!product || compressing || connection !== 'ready'}><Sparkles size={17} />生成<span>{count} 张</span></button>}</div>
      </form>
      <div className="below-composer"><span className={`connection ${connection}`}><span />{connection === 'ready' ? 'Agent 已就绪' : connection === 'checking' ? '正在连接 Agent' : 'Agent 连接异常'}</span><span>保留商品本色，探索更多可能</span></div>
    </main>
    <footer className="site-footer"><span>像场 STUDIO</span><span>让每一件好商品，都有自己的画面。</span></footer>
    <dialog ref={dialog} className="lightbox" onCancel={() => setLightbox(null)} onClick={event => { if (event.target === event.currentTarget) setLightbox(null); }} aria-label="查看生成的商品图">{lightbox && <div className="lightbox-content"><button className="lightbox-close" onClick={() => setLightbox(null)} aria-label="关闭图片预览"><X size={22} /></button><img src={lightbox.url} alt="商品场景图大图" /><a href={lightbox.download} download><Download size={17} />下载原图</a></div>}</dialog>
  </div>;
}
