const {app,BrowserWindow}=require('electron');const http=require('node:http'),fs=require('node:fs'),path=require('node:path');
const {randomUUID}=require('node:crypto');
const root=path.resolve(__dirname,'../../store/cloud-browser'),core='http://127.0.0.1:'+(process.env.BRAIN_PORT||8877),helperPort=Number(process.env.BRAIN_CLOUD_PORT||8878);fs.mkdirSync(root,{recursive:true});app.setPath('userData',root);
if(!app.requestSingleInstanceLock())app.quit();
const windows=new Map(),state={chatgpt:{status:'needs-login'},claude:{status:'needs-login'}},jobs=new Map();
const origin=p=>p==='chatgpt'?'https://chatgpt.com':'https://claude.ai';
const allowed=(p,route)=>p==='chatgpt'?/^\/backend-api\/(?:conversations(?:\/[a-f\d-]{36}(?:\/messages)?)?|gizmos\/snorlax\/sidebar|gizmos\/g-p-[a-f\d]{32}\/conversations|files\/download\/file[-_][0-9A-Za-z]{10,64})(?:\?|$)/i.test(route):/^\/api\/(?:organizations(?:\/[a-f\d-]{36}(?:\/chat_conversations_v2|\/chat_conversations\/[a-f\d-]{36})?)?)(?:\?|$)/i.test(route);
function windowFor(provider,visible=false){let w=windows.get(provider);if(w&&!w.isDestroyed()){if(visible){if(w.isMinimized())w.restore();w.show();w.focus();}return w;}
 w=new BrowserWindow({title:'SecondBrain — вход '+(provider==='chatgpt'?'ChatGPT':'Claude'),width:1100,height:820,show:visible,webPreferences:{partition:'persist:'+provider,contextIsolation:true,nodeIntegration:false,sandbox:true}});windows.set(provider,w);if(visible){w.show();w.focus();w.once('ready-to-show',()=>{w.show();w.focus();});}
 w.on('page-title-updated',e=>{e.preventDefault();w.setTitle('SecondBrain — '+(provider==='chatgpt'?'ChatGPT':'Claude'));});
 w.webContents.setWindowOpenHandler(({url})=>{try{const u=new URL(url);if(u.protocol==='https:'&&['openai.com','chatgpt.com','claude.ai','anthropic.com','google.com','apple.com','microsoftonline.com','auth0.com'].some(d=>u.hostname===d||u.hostname.endsWith('.'+d)))return {action:'allow'};}catch{}return {action:'deny'};});
 w.on('closed',()=>windows.delete(provider));w.loadURL(origin(provider)).catch(()=>state[provider]={status:'needs-login',message:'Откройте вход повторно'});return w;
}
async function ready(w){if(!w.webContents.isLoading())return;await new Promise((resolve,reject)=>{const t=setTimeout(()=>reject(Error('Окно входа ещё загружается')),45000);w.webContents.once('did-finish-load',()=>{clearTimeout(t);resolve();});});}
async function pageGet(provider,route){
 if(!allowed(provider,route))throw Error('Этот адрес сбора не разрешён');const w=windowFor(provider);await ready(w);if(!w.webContents.getURL().startsWith(origin(provider)+'/')){const e=Error('Завершите вход в аккаунт');e.status=401;throw e;}
 const result=await w.webContents.executeJavaScript(`(async()=>{try{const route=${JSON.stringify(route)},headers={Accept:'application/json'};if(${JSON.stringify(provider)}==='chatgpt'){const s=await fetch('/api/auth/session',{credentials:'include'});if(!s.ok)return {status:s.status,phase:'session'};const value=await s.json();if(!value.accessToken)return {status:401};headers.Authorization='Bearer '+value.accessToken;}const r=await fetch(route,{credentials:'include',headers,signal:AbortSignal.timeout(40000)});if(!r.ok)return {status:r.status,phase:'resource'};if(!(r.headers.get('content-type')||'').includes('application/json'))return {status:403};return {status:200,data:await r.json()};}catch{return {status:0}}})()`,true);
 if(result.status!==200){const e=Error(result.status===401?'Нужно войти в аккаунт':result.status===403?'Сервис просит проверку входа. Откройте окно подключения':result.status===429?'Сервис ограничил частоту. Сбор остановлен без повторов':'Ошибка чтения аккаунта ('+result.status+')');e.status=result.status;e.phase=result.phase;throw e;}return result.data;
}
async function local(route,body){const r=await fetch(core+route,{...(body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(60000)}),v=await r.json();if(!r.ok)throw Error(v.error||'Локальная БД недоступна');return v;}
async function downloadChatGptPdf(candidate) {
 const {id,file_id,chat_id,bytes}=candidate;
 if(!/^[a-f0-9]{64}$/.test(id)||!/^file[-_][0-9A-Za-z]{10,64}$/.test(file_id)||
    !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(chat_id)||!Number.isSafeInteger(bytes)||bytes<=0||bytes>60*1024*1024)return false;
 const info=await pageGet('chatgpt','/backend-api/files/download/'+file_id+'?'+new URLSearchParams({conversation_id:chat_id,download_intent:'false',inline:'true'}));
 if(info?.status!=='success'||typeof info.download_url!=='string')return false;
 const expectedOrigin=origin('chatgpt'),url=new URL(info.download_url,expectedOrigin);
 if(url.protocol!=='https:'||url.port||url.username||url.password)return false;
 let file;
 if(url.origin===expectedOrigin){
  if(url.pathname!=='/backend-api/estuary/content'&&!url.pathname.startsWith('/api/library/'))return false;
  const w=windowFor('chatgpt');await ready(w);
  if(new URL(w.webContents.getURL()).origin!==expectedOrigin)return false;
  // Follow no redirects with ChatGPT credentials. CDN links are handled below without credentials.
  const encoded=await w.webContents.executeJavaScript(`(async()=>{try{
   const route=${JSON.stringify(url.pathname+url.search)}, size=${bytes};
   const session=await fetch('/api/auth/session',{credentials:'include',redirect:'error',signal:AbortSignal.timeout(15000)});
   const token=session.ok&&(await session.json()).accessToken;if(!token)return null;
   const r=await fetch(route,{credentials:'same-origin',headers:{Authorization:'Bearer '+token},redirect:'error',signal:AbortSignal.timeout(30000)});
   if(!r.ok||!r.body)return null;
   const reader=r.body.getReader(), data=new Uint8Array(size);let offset=0;
   for(;;){const {done,value}=await reader.read();if(done)break;if(offset+value.length>size){await reader.cancel();return null;}data.set(value,offset);offset+=value.length;}
   if(offset!==size)return null;
   let binary='';for(let i=0;i<data.length;i+=16000)binary+=String.fromCharCode(...data.slice(i,i+16000));return btoa(binary);
  }catch{return null;}})()`,true);
  if(encoded)file=Buffer.from(encoded,'base64');
 }else{
  if(!['oaiusercontent.com','blob.core.windows.net'].some(domain=>url.hostname.endsWith('.'+domain)))return false;
  const reply=await fetch(url,{credentials:'omit',redirect:'error',signal:AbortSignal.timeout(30000)});
  if(reply.status===429){const error=Error('PDF download rate limited');error.status=429;throw error;}
  if(!reply.ok||!reply.body)return false;
  const buffer=Buffer.alloc(bytes);let offset=0;
  for await(const part of reply.body){if(offset+part.length>bytes)return false;buffer.set(part,offset);offset+=part.length;}
  if(offset===bytes)file=buffer;
 }
 if(file?.length!==bytes||!file.subarray(0,1024).includes('%PDF-'))return false;
 const inbox=path.join(root,'pdf-inbox'),target=path.join(inbox,id+'.pdf');
 if(fs.existsSync(target))return true;
 fs.mkdirSync(inbox,{recursive:true});
 const temporary=path.join(inbox,'.incoming-'+randomUUID());
 try{fs.writeFileSync(temporary,file,{flag:'wx',mode:0o600});fs.renameSync(temporary,target);}
 finally{fs.rmSync(temporary,{force:true});}
 return true;
}

async function collectChatGptPdfs(connectorId,checkpoint,save) {
 const route='/api/chatgpt-pdfs?'+new URLSearchParams({connector_id:connectorId});
 // Finish indexing local copies before requesting cloud downloads.
 await local(route,{});
 const {pending}=await local(route);
 const retry=checkpoint.pdfRetry??={};
 const now=Date.now();
 for(const [key,until] of Object.entries(retry))if(until<=now)delete retry[key];
 let attempted=0,staged=0;
 try {
  for(const candidate of pending){
   if(retry[candidate.id]>now)continue;
   if(attempted++>=3)break;
   await new Promise(resolve=>setTimeout(resolve,1400));
   try {
    if(await downloadChatGptPdf(candidate)){staged++;retry[candidate.id]=now+4*60*60*1000;}
    else retry[candidate.id]=now+24*60*60*1000;
   }catch(error){
    retry[candidate.id]=now+24*60*60*1000;
    if([401,403,429].includes(error.status))break;
   }
  }
 }finally{
  save(checkpoint);
  if(staged)await local(route,{});
 }
 return {pending:pending.length,staged};
}
async function probe(provider){try{if(jobs.has(provider))return state[provider];const route=provider==='chatgpt'?'/backend-api/conversations?offset=0&limit=1':'/api/organizations';await pageGet(provider,route);state[provider]={...state[provider],status:'authenticated',message:'Вход подтверждён. Можно собрать переписки'};const w=windows.get(provider);if(w&&!w.isDestroyed())w.hide();}catch(e){state[provider]={...state[provider],status:e.status===401||e.status===403?'needs-login':'error',message:e.message};}return state[provider];}
async function collect(provider,connectorId){
 let pdfText;
 if(jobs.has(provider))return jobs.get(provider);const operation=(async()=>{
  const connectors=await local('/api/connectors'),connector=connectors.connectors.find(c=>c.id===connectorId&&c.provider===provider);if(!connector?.enabled)throw Error('Подключение отключено');
  state[provider]={status:'collecting',started_at:new Date().toISOString()};const checkpointFile=path.join(root,provider+'-checkpoint.json');let checkpoint={};if(fs.existsSync(checkpointFile))checkpoint=JSON.parse(fs.readFileSync(checkpointFile,'utf8'));
  const save=cp=>{const temp=checkpointFile+'.tmp';fs.writeFileSync(temp,JSON.stringify(cp));fs.renameSync(temp,checkpointFile);};
  if(provider==='chatgpt'){
   try{pdfText=await collectChatGptPdfs(connectorId,checkpoint,save);}
   catch{pdfText={status:'deferred'};}
  }
  const {syncAccount}=await import('./sync.mjs'),known=await local('/api/known?'+new URLSearchParams({provider,connector_id:connectorId,include_excluded:'1'}));
  const result=await syncAccount({provider,get:p=>pageGet(provider,p),known:known.sources,checkpoint,save,ingest:data=>local('/api/ingest',{provider,connector_id:connectorId,account:connector.config.account||'personal',data,transport:'direct-independent-cloud'}),isEnabled:async()=>{try{const s=await local('/api/connectors');return Boolean(s.connectors.find(c=>c.id===connectorId)?.enabled);}catch{return false;}},pause:()=>new Promise(r=>setTimeout(r,1400))});
  const {checkpoint:omit,...summary}=result;
  if(pdfText)summary.pdf_text=pdfText;
  state[provider]={status:'ready',finished_at:new Date().toISOString(),...summary};return state[provider];
 })().catch(e=>{state[provider]={status:e.status===401||e.status===403?'needs-login':'error',message:e.message,...(pdfText?{pdf_text:pdfText}:{})};return state[provider];}).finally(()=>jobs.delete(provider));jobs.set(provider,operation);return operation;
}
app.on('window-all-closed',()=>{});
app.whenReady().then(()=>{
 const server=http.createServer(async(req,res)=>{const send=(code,value)=>{res.writeHead(code,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(value));};try{const u=new URL(req.url,'http://127.0.0.1'),provider=u.searchParams.get('provider');if(u.pathname==='/status')return send(200,{app:'secondbrain-cloud-v1',providers:state});if(req.method==='POST'&&u.pathname==='/shutdown'){if(jobs.size)return send(409,{error:'Сбор ещё выполняется'});for(const w of windows.values())if(!w.isDestroyed())await w.webContents.session.cookies.flushStore();send(200,{stopped:true});setTimeout(()=>app.quit(),100);return;}if(!['chatgpt','claude'].includes(provider))return send(400,{error:'Неизвестный источник'});
  if(req.method==='POST'&&u.pathname==='/login'){windowFor(provider,true);return send(200,{opened:true,provider});}
  if(req.method==='POST'&&u.pathname==='/probe')return send(200,await probe(provider));
  if(req.method==='POST'&&u.pathname==='/collect')return send(200,await collect(provider,u.searchParams.get('connector_id')||provider));return send(404,{error:'Неизвестное действие'});
 }catch(e){send(400,{error:e.message});}});server.on('error',()=>app.quit());server.listen(helperPort,'127.0.0.1');
});
