const types={dialogues:'Ход обсуждений',person:'Люди',company:'Компании',fact:'Решения и условия',profile:'Обо мне',product:'Продукты'};
const kind={user_goal:'Цель',accepted_decision:'Решение',user_request:'Запрос',user_reported_action:'Сообщение о действии'};
const info={literal:'Прямая формулировка',owner:'Подтверждено тобой',reviewed:'Проверено по цитате моделью',mention:'Обращение в разговоре',document:'Условие этого документа'};
const shorten=(s,n)=>s.length<=n?s:s.slice(0,n-1)+'…';
const count=(n,a,b,c)=>n+' '+(n%100>=11&&n%100<=14?c:n%10===1?a:n%10>=2&&n%10<=4?b:c);
const mentions=n=>count(n,'упоминание','упоминания','упоминаний');
const records=n=>count(n,'запись','записи','записей');
export function memory(data,state,ui){
 const {esc,button,quote,empty,panel,source}=ui,L=data.library;
 const {mode='home',id='',project,filter=''}=state;
 const find=t=>String(t||'').toLowerCase().includes(filter.toLowerCase());
 const projects=L.projects.filter(p=>find(p.label));
 const dialogues=(L.dialogues||[]).filter(d=>find(d.title)||find(d.project)).sort((a,b)=>Number(a.onlyQuestions)-Number(b.onlyQuestions));
 const names=L.names.filter(p=>find(p.label));
 const pages=L.pages.filter(p=>find([p.subject,p.quote,p.decision?.question,p.decision?.summary,p.project].join(' ')));
 const row=(action,id,title,detail,aside='')=>`<button type="button" class="km-row" data-at="${action}" data-id="${esc(id)}"><span><strong>${esc(title)}</strong><small>${esc(detail)}</small></span><span class="km-aside">${esc(aside)} <i>›</i></span></button>`;
 const title=(label,note='')=>`<h2>${esc(label)}</h2>${note?empty(note):''}`;
 const back=`<div class="at-row">${button('‹ Память','home')}${state.from?button('‹ К списку','memory-list',state.from):''}</div>`;
 const chain=r=>r.context?.length?`<details open><summary>Как пришли к решению</summary>${[...r.context,{quote:r.quote,offset:r.offset,time:r.time}].sort((a,b)=>a.offset-b.offset).map(p=>`<p class="at-sub">${p.offset===r.offset?'Решение':p.offset<r.offset?'Ранее':'Позже'} · ${esc(p.time?.slice(0,10))}</p><blockquote>${esc(p.quote)}</blockquote>`).join('')}${source(r)}</details>`:quote(r);
 const rename=r=>r.type==='company'&&r.projectId?.startsWith('project:')?button('Название в проекте','company-name',r.uid):'';
 const ref=r=>`<div class="km-ref"><div class="at-sub">${esc(info[r.status]||'Выдержка из источника')}</div>${r.alias?empty('В проекте отображается как '+r.alias):''}${chain(r)}
  <div class="at-row">${r.status!=='owner'?button('Подтвердить','confirmed',r.uid):button('Снять подтверждение','open',r.uid)}${button('Скрыть','dismissed',r.uid)}${rename(r)}${['person','company','product'].includes(r.type)?button('Сравнить','focus',r.uid):''}</div></div>`;
 const relation=(e)=>`<div class="km-edge"><strong>${esc(e.from)}</strong><span>${esc(e.label)} →</span><strong>${esc(e.to)}</strong></div>`;
 const dialogRow=d=>row('memory-dialogue',d.id,d.title,[d.project,d.onlyQuestions?'Только вопросы':'','Выдержки · '+d.count,d.changes?'Уточнений и отмен · '+d.changes:''].filter(Boolean).join(' · '),d.date);
 if(mode==='dialogue'&&project){
  const labels={goal:'Цель',request:'Запрос',question:'Вопрос',action:'Сообщение о действии',constraint:'Пожелание',discussion:'Обсуждение',decision:'Выбор',update:'Уточнение',cancel:'Отмена или пересмотр'};
  const questions=project.points.filter(p=>p.kind==='question');
  const compact=questions.length>0&&project.points.length>5&&questions.length<project.points.length;
  const item=p=>`<div class="km-ref"><span class="km-tag">${esc(p.field&&p.kind==='decision'?'Исходное значение':labels[p.kind])} · Реплика ${p.index+1}${p.time?' · '+esc(p.time.slice(0,10)):''}${project.history.includes(p.quote)?' · История':''}</span><blockquote>${esc(p.quote)}</blockquote></div>`;
  const timeline=compact?project.points.filter(p=>p.kind!=='question').map(item).join('')+
   `<details><summary>Вопросы · ${questions.length}</summary>${questions.map(item).join('')}</details>`:project.points.map(item).join('');
  return back+title(project.title,'Выдержки из твоих сообщений по порядку. Между ними могут быть пропуски.')+
   (project.projectId?.startsWith('project:')?button('К проекту','memory-project',project.projectId):'')+panel('Ход обсуждения',source(project)+timeline);
 }
 const projectRow=p=>row('memory-project',p.id,p.label,records(p.count)+(p.briefs?' · В сводке '+p.briefs:''),p.latest);
 const headline=r=>r.decision?.ok?shorten([r.decision.question,r.decision.summary].filter(Boolean).join(' '),180):r.status==='document'&&/предоплат/iu.test(r.quote)&&/после/iu.test(r.quote)?'Условие оплаты для конкретной презентации':shorten(r.quote,150);
 const nameRow=n=>row('memory-name',n.keys[0],n.label,mentions(n.keys.length)+' · '+records(n.records),n.keys.length>1?'Сверить':'');
 const pageRow=p=>row('memory-page',p.key,headline(p),[info[p.status],p.project,p.refs.length>1?'Источники · '+p.refs.length:''].filter(Boolean).join(' · '),p.date);
 const list=(key,items,fn,max=6)=>items.slice(0,max).map(fn).join('')+(items.length>max?button('Все · '+items.length,'memory-list',key):'');
 const directory=()=>`<div class="km-grid">${panel('Проекты',list('projects',projects,projectRow,6)||empty('Нет проектов'))}<div>${panel('Люди и компании', ['person','company'].map(t=>row('memory-list',t,types[t],'По именам и названиям',names.filter(n=>n.type===t).length)).join(''))}
 ${panel('Личная память',themes+row('memory-list','dialogues','Ход обсуждений','Цели, уточнения и отмены',dialogues.length)+row('memory-list','fact','Решения и условия','С указанием источника',pages.filter(p=>p.type==='fact').length)+row('memory-list','profile','Обо мне','Что получат подключённые чаты',pages.filter(p=>p.type==='profile'&&p.status==='owner').length))}</div></div>`;
 const changes=(L.changes||[]).map(d=>row('memory-dialogue',d.id,d.title,[d.project,d.steps.some(p=>p.kind==='cancel')?'Есть отмена или пересмотр':'Есть уточнение'].join(' · '),d.date)).join('');
 const paths=(L.timelines||[]).map(t=>panel(t.project+' · '+t.subject+' · '+({database:'База данных',budget:'Бюджет',owner:'Ответственный',region:'Регион',deadline:'Срок'}[t.field]||t.field),
  empty('В источниках есть несколько значений. Проверь даты и контекст.')+t.events.map(r=>`<details><summary>${esc(r.date)} · ${esc(r.value)}</summary>${chain(r)}</details>`).join(''))).join('');
 if(mode==='patterns')return back+title('Общие темы','Тема встречается минимум в двух разных обсуждениях каждого проекта. Совпадение тем не доказывает связь между людьми.')+
  (L.patterns||[]).map(t=>panel(t.label,t.projects.map(p=>`<details><summary>${esc(p.label)} · ${records(p.count)}</summary>${p.examples.map(quote).join('')}${button('Открыть проект','memory-project',p.id)}</details>`).join(''))).join('');
 const edges=(n=L.edges.length)=>L.edges.slice(0,n).map(e=>`<details><summary>${relation(e)}</summary>${quote({...e,id:e.source})}</details>`).join('');
 if(mode==='edges')return back+paths+(changes?panel('Как менялись договорённости',changes):'')+panel('Подтверждения связей',empty('Каждая стрелка раскрывает дословную фразу и источник. Одинаковые имена в разных записях могут относиться к разным людям.')+(edges()||empty('Пока нет отношений с явной формулировкой.')));
 if(mode==='name'){
  const group=L.names.find(n=>n.keys.includes(id));
  if(!group)return back+empty('Подборка изменилась.');
  return back+title(group.label,group.keys.length>1?'Встречается в разных контекстах. До подтверждения каждое упоминание хранится отдельно.':'Открой источник, чтобы проверить, о ком идёт речь.')+
   group.keys.map(k=>L.pages.find(p=>p.key===k)).filter(Boolean).map(p=>panel(p.project||p.title,p.refs.map(ref).join('')+L.edges.filter(e=>e.key===p.key).map(relation).join(''))).join('');
 }
 if(mode==='page'){
  const p=L.pages.find(x=>x.key===id);
  return back+(p?panel(types[p.type],p.refs.map(ref).join('')+L.edges.filter(e=>e.key===p.key).map(relation).join('')):empty('Запись скрыта или обновлена.'));
 }
 if(mode==='project'&&project){
  const {items=[],stats={}}=project.decisions||{};
  const group=(kind,label)=>{
   const entries=items.filter(x=>kind==='limited'?x.limited:!x.limited&&x.kind===kind);
   if(!entries.length)return '';
   return `<h4>${label} · ${entries.length}</h4>`+entries.map(x=>`<details class="km-decision">
    <summary><span class="km-tag">${esc(x.topic)} · ${esc(x.refs[0].date||'без даты')}</span><br>${x.question?`<span class="at-sub">${esc(x.question)}</span><br>`:''}${esc(x.summary)}</summary>
    ${x.refs.map(r=>`<div class="km-ref"><span class="km-tag">${r.source==='option'?'Выбранный ответ':'Твоя реплика'}</span>${quote(r)}${button('Скрыть','dismissed',r.uid)}</div>`).join('')}</details>`).join('');
  };
  const brief=panel('Сводка решений',group('decision','Что выбрали')+group('requirement','Что требуется')+group('limited','Для отдельного случая')+
   empty(items.length?'Раскрой пункт, чтобы увидеть цитату. Дата относится к сообщению. Выполнение нужно проверять отдельно.':'Пока нет решений или требований, прошедших проверку по цитате.')+
   (stats.pending?empty('На проверке · '+stats.pending):''));
  const sections=(project.sections||[]).map(s=>`<details><summary>${esc(s.label)} · ${s.entries.length}</summary>${s.entries.map(e=>`<div class="km-ref"><blockquote>${esc(e.quote)}</blockquote>${e.refs.map(source).join('')}</div>`).join('')}</details>`).join('');
  const threads=(L.dialogues||[]).filter(d=>d.projectId===id).sort((a,b)=>Number(a.onlyQuestions)-Number(b.onlyQuestions));
  const highlights=project.highlights,related=L.pages.filter(p=>p.projectId===id&&p.type==='fact'&&p.origin!=='brief');
  const doc=r=>`<details><summary><span class="km-tag">${esc(r.date)} · ${kind[r.kind]}</span><br>${esc(r.text)}</summary>${quote(r)}</details>`;
  return back+title(project.name,records(project.docs.length)+' · Последняя запись '+(project.docs[0].date||'без даты'))+
   `<div class="km-grid"><div>${brief}${sections?panel('Обзор проекта',empty('Подборка по твоим сообщениям. Просьбы и обсуждения могут оставаться открытыми.')+sections):''}${related.length?panel('Решения и условия',related.map(pageRow).join('')):''}${panel('Хронология',highlights.map(doc).join('')||empty('Нет выжимок с проверяемыми цитатами. Доступны оригиналы.'))}</div><div>${threads.length?panel('Ход обсуждений',threads.slice(0,4).map(dialogRow).join('')+(threads.length>4?`<details><summary>Ещё · ${threads.length-4}</summary>${threads.slice(4).map(dialogRow).join('')}</details>`:'')):''}${panel('Источники',project.docs.slice(0,8).map(source).join('')+(project.docs.length>8?'<details><summary>Остальные источники</summary>'+project.docs.slice(8).map(source).join('')+'</details>':''))}</div></div>`;
 }
 const input=`<form class="at-row km-search" id="km-search"><input type="search" class="at-fill" aria-label="Поиск по памяти" placeholder="Проект, человек, решение…" name="q" value="${esc(filter)}"><button class="at-button at-primary">Найти</button>${filter?button('Сбросить','memory-reset'):''}${button('Спросить у памяти','tab','ask')}</form>`;
 if(mode==='list'){
  const rows=id==='dialogues'?dialogues.map(dialogRow):id==='projects'?projects.map(projectRow):id==='profile'||id==='fact'?pages.filter(p=>p.type===id).sort((a,b)=>Number(b.status==='owner')-Number(a.status==='owner')).map(pageRow):names.filter(n=>n.type===id).map(nameRow);
  return back+input+panel(types[id]||'Проекты',(id==='profile'?empty('В общий профиль попадут только сведения с твоим подтверждением.'):'')+(rows.join('')||empty('Нет подходящих записей.')));
 }
 const decisions=pages.filter(p=>p.type==='fact');
 const themes=L.patterns?.length?row('memory-patterns','','Общие темы проектов',L.patterns.map(t=>t.label).slice(0,2).join(' · '),L.patterns.length):'';
 const head=`<div class="at-row km-tools">${button('Связи и изменения','memory-edges')}${button('Разобрать записи','tab','facts')}${button('Обновить','reload')}</div>`;
 return input+(filter?panel('Результаты',[...projects.map(projectRow),...names.map(nameRow),...decisions.map(pageRow),...dialogues.map(dialogRow)].join('')||empty('В отобранных знаниях совпадений нет. Попробуй поиск по записям.')):directory()+
  (decisions.length?panel('Последние решения и условия',list('fact',decisions,pageRow,3)):'')+
  (L.edges.length?panel('Связи из источников',edges(3)):''))+head;
}
