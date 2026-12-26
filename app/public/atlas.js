import {memory} from './memory.js';
import {coach,choices} from './atlas-coach.js';
const esc=value=>String(value??'').replace(/[<>"'&]/g,c=>'&#'+c.charCodeAt(0)+';');
const fields={city:'Город',name:'Имя',employer:'Компания',occupation:'Профессия',preference:'Предпочтения',activity:'Занятия',owner:'Ответственный',budget:'Бюджет',database:'База данных'};
const labels={choice:'Решение на проверке',superseded:'История',call:'Тема разговора',person:'Человек',company:'Компания',product:'Продукт или инструмент',profile:'Профиль',fact:'Извлечённая фраза',skill:'Навык',promise:'Обещание',done:'Выполнено',cancelled:'Отменено',dismissed:'Ошибка распознавания',confirmed:'Подтверждено',difference:'Разные значения',duplicate:'Похожие проекты',progress:'Обучение'};
const tabs={home:'Память',projects:'Порядок',map:'Карта связей',facts:'Факты',profile:'Профиль',ask:'Спросить',events:'События',progress:'Мой прогресс',queue:'Обработка'};
const button=(text,action,id='',style='')=>`<button type="button" class="at-button ${style}" data-at="${action}" data-id="${esc(id)}">${esc(text)}</button>`;
const option=(id,label,pick)=>`<option value="${esc(id)}" ${id===pick?'selected':''}>${esc(label)}</option>`;
const source=r=>`<button class="at-source" data-at="source" data-id="${esc(r.id)}">↗ ${esc([r.date?.slice(0,10),r.project,r.title].filter(Boolean).join(' · '))}</button>`;
const panel=(title,body)=>`<div class="at-panel"><h2>${esc(title)}</h2>${body}</div>`;
const empty=message=>`<p class="at-sub">${esc(message)}</p>`;
const quote=r=>`<blockquote>${esc(r.quote)}</blockquote>${source(r)}`;
const fresh=p=>!p.flags.read&&!(p.flags.until>Date.now());
const format=r=>[r.subject==='self'?'Я':r.subject,fields[r.field]||r.field,r.value].filter(Boolean).join(' · ');
const mention=r=>['person','product','company'].includes(r.type);
const clean=s=>s.toLowerCase().replace(/[^\p{L}\d]+/gu,'');
export function mountAtlas({api,toast,openRecord,refresh}){
 let current={},generation=0;
 let data,page,root,tab='home',filter='',focus='',query='',mode='local',answer,child='',parent='',start=0,selection='',busy=false;
 const setBadge=(id,n)=>{const b=document.getElementById(id);if(b){b.textContent=n||'';b.hidden=!n;}};
 const badges=()=>{setBadge('atlas-new',data.promises.filter(fresh).length);setBadge('atlas-news',data.alerts.filter(x=>!x.seen).length);};
 const post=(action,params={})=>api('/api/atlas/action',{action,...params});
 async function load(view,reset=false){
  const token=++generation;
  if(reset){
   tab=({alerts:'events',growth:'progress',organize:'projects',reviewQueue:'queue',recall:'ask',relations:'home'})[view]||'home';
   current=view==='relations'?{mode:'edges'}:{};
   filter='';selection='';start=0;
  }
  if(root&&page!==view)root.replaceChildren();
  page=view;root=document.getElementById(view+'-view');
  if(!data)root.innerHTML=empty('Собираю связи…');
  const response=await api('/api/atlas');if(token!==generation)return;data=response;badges();render();
 }
 async function counters(){
  try{
   const count=await fetch('/api/atlas/badges').then(r=>r.json());
   setBadge('atlas-new',count.promises);setBadge('atlas-news',count.events);
  }catch{}
 }
 setTimeout(counters,1800);setInterval(counters,60000);
 const projectName=id=>data.projects.find(x=>x.id===id)?.label;
 const name=id=>projectName(id)||data.rows.find(x=>x.uid===id)?.subject||'Источник изменён';
 const linkList=projects=>data.links.filter(l=>Boolean(projectName(l.child))===projects).map(l=>`<div class="at-row"><span class="at-fill">${esc(name(l.child))} ${l.kind==='merge'?'→':'внутри'} ${esc(name(l.parent))}</span>${button('Отменить','unlink',l.child)}</div>`).join('');
 function projects(){
  const p=data.projects,from=p.find(x=>x.id===child),to=p.find(x=>x.id===parent);
  const select=(id,pick)=>`<select aria-label="${id==='child'?'Исходный проект':'Целевой проект'}" id="at-${id}"><option value="">Выбери проект</option>${p.map(x=>option(x.id,x.label+' · '+x.count,pick)).join('')}</select>`;
  const twins=p.filter((x,i)=>p.some((y,j)=>j>i&&clean(x.label)===clean(y.label)));
  const tree=(pid='',depth=0)=>p.filter(x=>(data.links.find(l=>l.child===x.id)?.parent||'')===pid).map(x=>`<div style="padding-left:${depth?14:0}px"><details><summary>${esc(x.label)} <span class="at-sub">· ${x.count} ${data.links.find(l=>l.child===x.id)?.kind==='merge'?' · объединён':''}</span></summary>${x.examples.map(source).join('')}${button('Выбрать','choose',x.id)}</details>${tree(x.id,depth+1)}</div>`).join('');
  return panel('Объединить или вложить',empty('Объединение меняет группировку в «Проектах». Вложенность видна в дереве ниже. Все исходные записи и ручные назначения сохраняются.')+
   `<div class="at-form"><label>Исходный проект${select('child',child)}${from?.examples.map(source).join('')||''}</label><label>Целевой проект${select('parent',parent)}${to?.examples.map(source).join('')||''}</label></div>`+
   (from&&to&&child!==parent?`<div class="at-row">${button('Объединить под именем «'+to.label+'»','merge','','at-primary')}${button('Вложить как подпроект','parent')}</div>`:'')+linkList(true))+
   `<div class="at-grid">${panel('Дерево проектов · '+p.length,tree()||empty('Проекты не найдены'))}${panel('Проверить совпадения',empty('Одинаковые названия и тексты — повод сверить источники. Автоматического удаления нет.')+twins.map(x=>button(x.label,'choose',x.id)).join('')+`<p>Групп с одинаковым содержимым · ${data.duplicates.length}</p>`+data.duplicates.map(g=>`<details><summary>${esc(g[0].title)} · ${g.length}</summary>${g.map(source).join('')}</details>`).join(''))}</div>`;
 }
 function card(r){
  const flags=r.flags,state=flags.state||'open',is=r.type==='promise';
  const actions=is?(state==='open'?button('Выполнено','done',r.uid)+button('Отложить на день','snooze',r.uid)+button('Отменено','cancelled',r.uid):button('Вернуть','open',r.uid)):(state==='open'?button('Подтвердить','confirmed',r.uid):button('Вернуть на проверку','open',r.uid));
  return panel(is?r.quote:format(r),`<p class="at-sub">${is&&fresh(r)?'<span class="at-dot">● Новое · </span>':''}${esc(labels[r.type])} · ${flags.until>Date.now()?'Отложено':esc(labels[state]||'Черновик')} · ${r.origin==='card'?'Карточка':r.origin==='luna'?'Luna':r.origin==='transcript'?'Расшифровка':'Локально'}</p>${is?source(r):quote(r)}<div class="at-row">${is&&fresh(r)?button('Прочитано','read',r.uid,'at-primary'):''}${actions}${state!=='dismissed'?button('Это ошибка','dismissed',r.uid):''}${mention(r)?button('Связи','focus',r.uid):''}</div>`);
 }
 function promises(){
  const active=data.promises.filter(x=>(x.flags.state||'open')==='open').sort((a,b)=>Number(fresh(b))-Number(fresh(a)));
  return empty('Возможные обещания из твоих сообщений. Уведомление исчезает при открытии источника или отметке «Прочитано».')+
   (active.map(card).join('')||panel('Нет открытых обещаний',''))+
   `<details><summary>Завершённые и отклонённые · ${data.promises.length-active.length}</summary>${data.promises.filter(x=>!active.includes(x)).map(card).join('')}</details>`;
 }
 function facts(){
  const rows=data.rows.filter(x=>(tab==='profile'?x.type==='profile':true)&&(!selection||x.type===selection)&&clean(format(x)+' '+x.project+' '+x.quote).includes(clean(filter)));
  return empty(tab==='profile'?'В общий профиль попадут только подтверждённые тобой сведения. Изменения можно отменить.':'Черновые извлечения, включая спорные и скрытые. Они сохранены для проверки. Подтверждай только точные сведения.')+
   `<form id="at-filter" class="at-row"><input class="at-fill" name="q" value="${esc(filter)}" placeholder="По словам, человеку или проекту" aria-label="Поиск по фактам">${tab==='facts'?'<select name="type" aria-label="Тип записи">'+option('','Все типы')+['person','company','product','fact','choice','profile','skill','call'].map(t=>option(t,labels[t],selection)).join('')+'</select>':''}<button class="at-button">Найти</button>${rows.length}</form><div class="at-grid">${rows.slice(start,start+40).map(card).join('')||empty('Пока нет подходящих записей')}</div><div class="at-row">${start?button('Назад','prev'):''}${rows.length>start+40?button('Дальше','next'):''}</div>`;
 }
 function graph(){
  const all=data.rows.filter(x=>mention(x)&&x.flags.state!=='dismissed');
  const r=all.find(x=>x.uid===focus);
  if(!r)return empty('Упоминание стало недоступно.');
  const peers=all.filter(x=>x.type===r.type&&x.identity!==r.identity).sort((a,b)=>Number(clean(b.subject)===clean(r.subject))-Number(clean(a.subject)===clean(r.subject)));
  const pick=x=>[x.subject,x.project,x.date,x.title.slice(0,43)].join(' · ');
  return panel('Сравнить упоминания',quote(r)+empty('Сверь компанию, роль и историю. Одного имени недостаточно.')+
    `<select id="at-peer" aria-label="Второе упоминание"><option value="">Выбери другое упоминание</option>${peers.map(x=>option(x.uid,pick(x))).join('')}</select><div id="at-compare"></div>`)+linkList(false);
 }
 function ask(){
  return panel('Спросить у памяти',`<form id="at-ask"><textarea rows="3" style="width:100%" required maxlength="600" name="query" aria-label="Вопрос" placeholder="Например, что мы решили по кабинету?">${esc(query)}</textarea><div class="at-row"><select name="mode" aria-label="Режим">${option('local','Локальный поиск',mode)}${option('semantic','По смыслу · API',mode)}${option('research','Исследование · API',mode)}</select><button class="at-button at-primary" ${busy?'disabled':''}>${busy?'Ищу…':'Спросить'}</button></div></form>`+empty('Поиск по смыслу отправляет модели вопрос для подбора формулировок. Исследование дополнительно отправляет найденные отрывки для анализа. Локальный режим работает без API.'))+
   (answer?panel('Ход поиска',empty(answer.literal?'Точное совпадение':('Поиск по записям · Подходящих обсуждений '+(answer.matchedThreads||0)))+empty(answer.queries.join(' → '))+answer.warnings.map(empty).join('')+
    answer.findings.map(f=>`<p>${esc(f.interpretation)}</p>${quote({...answer.sources[f.index],quote:f.quote})}`).join('')+
    (answer.mode==='research'&&!answer.findings.length?empty('Подкреплённых цитатами выводов нет. Ниже результаты поиска.'):''))+
    panel('Контекст',answer.context.evidence.map(quote).join('')+empty(answer.context.warning))+
    panel('Источники · '+answer.sources.length,answer.sources.map(x=>quote({...x,quote:x.excerpt})).join('')):'');
 }
 function events(){
  return panel('Показывать события',['duplicate','difference','progress','call'].map(t=>`<label class="at-row"><input type="checkbox" data-mute="${t}" ${data.muted.includes(t)?'':'checked'}>${esc(labels[t])}</label>`).join(''))+
   (data.alerts.map(x=>panel(x.text,x.refs.map(r=>r.quote?quote(r):source(r)).join('')+(x.seen?empty('Прочитано'):button('Прочитано','seen',x.uid)))).join('')||empty('Новых совпадений нет.'));
 }
 function progress(){
  const peak=Math.max(1,...data.stats.map(g=>g.count)),skills=data.rows.filter(x=>x.type==='skill'&&x.flags.state!=='dismissed');
  const talks=data.rows.filter(x=>x.type==='call'&&x.flags.state!=='dismissed');
  const themes=[...new Set(talks.map(x=>x.field))];
  const calls=themes.map(t=>{
   const g=talks.filter(x=>x.field===t);
   return '<details><summary>'+esc(t)+' · '+g.length+'</summary>'+g.map(quote).join('')+'</details>';
  }).join('');
  return coach(data.calls||[],{esc,empty,source,button,panel})+(calls?panel('Темы в расшифровках',empty('По одному примеру на тему из каждого разговора. Роль говорящего нужно сверить. Числа отражают упоминания, включая обучающие записи.')+calls):'')+panel('Обучение · '+skills.length,skills.map(quote).join('')||empty('Личных сообщений об освоенных навыках пока нет.'))+
   panel('Активность по месяцам',empty('Высота показателей зависит от полноты архива. Число записей само по себе не измеряет уровень навыка.')+data.stats.map(g=>`<details><summary><span class="at-row">${esc(g.month)} <span class="at-bar"><i style="width:${100*g.count/peak}%"></i></span> ${g.count}</span></summary>${g.projects.map(x=>source({...x,title:x.name+' · '+x.count+' записей'})).join('')}</details>`).join(''));
 }
 function queue(){
  const s=data.status,b=data.library.briefStats;
  return panel('Локальный индекс',`<p>${s.indexed} из ${s.total} записей · ${s.items} наблюдений</p><p>Разобрано диалогов · ${s.dialogues?.done||0} из ${s.dialogues?.total||0}</p>`)+
   (data.library.checks?panel('Проверка ссылок',empty(`Обсуждения · ${data.library.checks.threads} · Выдержки · ${data.library.checks.quotes} · Решения и условия · ${data.library.checks.decisions} · С несколькими источниками · ${data.library.checks.grouped}`)+empty(`Связей без цитаты в карточке · ${data.library.checks.missing}`)):'')+
   (b?panel('Сводки проектов',empty(`Проверено по цитате · ${b.accepted} · В очереди · ${b.pending} · Вне темы проекта · ${b.excluded||0}`)+
    empty(`Отклонила модель · ${b.model} · Не прошли проверку формулировки · ${b.validation} · Не подтвердились при второй сверке · ${b.verification}`)):'')+
   panel('Разбор переписок через API',`<p>Готово пакетов · ${s.done} из ${s.eligible} доступных</p><div class="at-bar"><i style="width:${100*s.done/Math.max(1,s.eligible)}%"></i></div><p>Без карточки, вне обработки · ${s.waiting}</p><p class="at-sub">${s.working?'Запрос выполняется':s.enabled?'Автообработка включена':'На паузе'} · В очередь попадают фразы владельца из переписок с карточками. Пропускаются цитаты, условия и распознанные секреты. Проверено повторно · ${data.library.reviewed}. Ожидают сверки · ${data.library.waiting}. Расходы доступны в настройках.</p>${s.error?empty(s.error):''}${data.library.error?empty(data.library.error):''}<div class="at-row">${button(s.enabled?'Приостановить':'Включить API','archive')}${button('Обновить','reload')}</div>`);
 }
 function render(){
  const views={home:()=>memory(data,current,{esc,button,quote,empty,panel,source}),projects,map:graph,facts,profile:facts,ask,events,progress,queue};
  const nav=tab==='home'?'':`<div class="at-row">${button('‹ Память','home')}<strong>${tab==='facts'?'Разобрать записи':esc(tabs[tab])}</strong>${tab==='facts'?button('Профиль','tab','profile'):''}</div>`;
  root.innerHTML=page==='promises'?promises():nav+views[tab]();
  root.onclick=async e=>{
   const el=e.target.closest('[data-at]');if(!el)return;
   const {at,id}=el.dataset;
   try{
    if(at==='home'){
     if(page!=='atlas'){location.hash='atlas';return;}
     tab='home';current={};render();return;
    }
    if(at.startsWith('memory-')){
     const mode=at.slice(7);
     if(mode==='reset')current.filter='';
     else{
      const payload=['project','dialogue'].includes(mode)?await post(mode,{uid:id}):undefined;
      root.style.scrollMarginTop='80px';
      current={mode,id,project:payload,from:current.mode==='list'?current.id:'',filter:mode==='list'?current.filter||'':''};
     }
     render();root.scrollIntoView({block:'start'});return;
    }
    if(at==='company-name'){
     const item=data.rows.find(r=>r.uid===id);
     const value=prompt('Как показывать это название в этом проекте? Пустая строка вернёт исходное название. Текст источников останется прежним.',item?.alias||item?.subject||'');
     if(value===null)return;
     await post(at,{uid:id,value});current={};return await load(page);
    }
    if(at==='speaker'){
     el.parentElement.innerHTML=choices(await post('speaker',{uid:id}),id,esc);
     return;
    }
    if(at==='role'){await post('speaker',{uid:id,child:el.dataset.rev,value:el.dataset.role});return await load(page);}
    if(at==='source'){
     if(page==='promises'){
      const uid=el.closest('.at-panel')?.querySelector('[data-at=read]')?.dataset.id;
      if(uid)await post('read',{uid});
      await load(page);
     }
     return await openRecord(id);
    }
    if(at==='tab'){tab=id;start=0;filter='';selection='';return render();}
    if(at==='focus'){focus=id;tab='map';return render();}
    if(at==='choose'){child=id;parent='';render();root.scrollIntoView({block:'start'});return;}
    if(at==='prev'||at==='next'){start+=at==='prev'?-40:40;render();root.scrollIntoView({block:'start'});return;}
    el.disabled=true;
    if(at==='merge'||at==='parent'||at==='connect'){
     const a=at==='connect'?focus:child,b=at==='connect'?id:parent;
     if(!confirm((at==='parent'?'Вложить':'Связать')+' «'+name(a)+'» и «'+name(b)+'»? Оригиналы сохранятся.'))return;
     await post('link',{child:a,parent:b,kind:at==='parent'?'parent':'merge'});child='';parent='';await refresh();
    }else if(at==='unlink'){await post('unlink',{child:id});await refresh();}
    else if(at==='archive')await post(at,{value:!data.status.enabled});
    else if(['read','seen','snooze'].includes(at))await post(at,{uid:id});
    else if(at!=='reload')await post('state',{uid:id,value:at});
    if(tab==='home'&&current.mode==='project'&&at==='dismissed')current.project=await post('project',{uid:current.id});
    else if(tab==='home'&&['dismissed','open','confirmed','reload'].includes(at))current={};
    await load(page);
   }catch(e){toast(e.message);}finally{el.disabled=false;}
  };
  root.onkeydown=e=>{if(e.key==='Enter'&&e.target.matches('g[data-at]'))e.target.dispatchEvent(new MouseEvent('click',{bubbles:true}));};
  root.onchange=async e=>{
   const {id,value,dataset,checked}=e.target;
   try{
    if(id==='at-peer'){
     const x=data.rows.find(r=>r.uid===value);root.querySelector('#at-compare').innerHTML=x?quote(x)+button('Подтверждаю совпадение','connect',x.uid):'';return;
    }
    if(dataset.mute){
     await post('mute',{value:checked?data.muted.filter(x=>x!==dataset.mute):[...data.muted,dataset.mute]});return load(page);
    }
    if(id==='at-child')child=value;else if(id==='at-parent')parent=value;else return;render();
   }catch(e){toast(e.message);}
  };
  root.onsubmit=async e=>{
   e.preventDefault();const f=Object.fromEntries(new FormData(e.target));
   if(e.target.id==='km-search'){current.filter=f.q.trim();return render();}
   if(e.target.id==='at-filter'){filter=f.q;selection=f.type||'';start=0;return render();}
   if(busy)return;
   query=f.query;mode=f.mode;busy=true;answer=null;render();
   try{answer=await api('/api/atlas/ask',{query,mode});}catch(e){toast(e.message);}finally{busy=false;render();}
  };
 }
 setInterval(async()=>{
  if(document.hidden||tab!=='queue'||root?.hidden)return;
  try{
   const status=await fetch('/api/atlas/status').then(r=>r.json());
   if(tab==='queue'&&data&&!root.hidden&&status.indexed!==undefined&&!root.contains(document.activeElement)){
    data.status=status;render();
   }
  }catch{}
 },12000);
 return load;
}
