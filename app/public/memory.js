const types={person:'Люди',company:'Компании',fact:'Решения и условия',profile:'Обо мне',product:'Продукты'};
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
 const names=L.names.filter(p=>find(p.label));
 const pages=L.pages.filter(p=>find([p.subject,p.quote,p.project].join(' ')));
 const row=(action,id,title,detail,aside='')=>`<button type="button" class="km-row" data-at="${action}" data-id="${esc(id)}"><span><strong>${esc(title)}</strong><small>${esc(detail)}</small></span><span class="km-aside">${esc(aside)} <i>›</i></span></button>`;
 const title=(label,note='')=>`<h2>${esc(label)}</h2>${note?empty(note):''}`;
 const back=`<div class="at-row">${button('‹ Память','home')}${state.from?button('‹ К списку','memory-list',state.from):''}</div>`;
 const ref=r=>`<div class="km-ref"><div class="at-sub">${esc(info[r.status]||'Выдержка из источника')}</div>${quote(r)}
  <div class="at-row">${r.status!=='owner'?button('Подтвердить','confirmed',r.uid):button('Снять подтверждение','open',r.uid)}${button('Скрыть','dismissed',r.uid)}${['person','company','product'].includes(r.type)?button('Сравнить','focus',r.uid):''}</div></div>`;
 const relation=(e)=>`<div class="km-edge"><strong>${esc(e.from)}</strong><span>${esc(e.label)} →</span><strong>${esc(e.to)}</strong></div>`;
 const projectRow=p=>row('memory-project',p.id,p.label,records(p.count),p.latest);
 const headline=r=>r.status==='document'&&/предоплат/iu.test(r.quote)&&/после/iu.test(r.quote)?'Условие оплаты для конкретной презентации':shorten(r.quote,150);
 const nameRow=n=>row('memory-name',n.keys[0],n.label,mentions(n.keys.length)+' · '+records(n.records),n.keys.length>1?'Сверить':'');
 const pageRow=p=>row('memory-page',p.key,headline(p),[info[p.status],p.project].filter(Boolean).join(' · '),p.date);
 const list=(key,items,fn,max=6)=>items.slice(0,max).map(fn).join('')+(items.length>max?button('Все · '+items.length,'memory-list',key):'');
 const directory=()=>`<div class="km-grid">${panel('Проекты',list('projects',projects,projectRow,6)||empty('Нет проектов'))}<div>${panel('Люди и компании', ['person','company'].map(t=>row('memory-list',t,types[t],'По именам и названиям',names.filter(n=>n.type===t).length)).join(''))}
 ${panel('Личная память',row('memory-list','fact','Решения и условия','С указанием источника',pages.filter(p=>p.type==='fact').length)+row('memory-list','profile','Обо мне','Что получат подключённые чаты',pages.filter(p=>p.type==='profile'&&p.status==='owner').length))}</div></div>`;
 const edges=(n=L.edges.length)=>L.edges.slice(0,n).map(e=>`<details><summary>${relation(e)}</summary>${quote({...e,id:e.source})}</details>`).join('');
 if(mode==='edges')return back+panel('Подтверждения связей',empty('Каждая стрелка раскрывает дословную фразу и источник. Одинаковые имена в разных записях могут относиться к разным людям.')+(edges()||empty('Пока нет отношений с явной формулировкой.')));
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
  const highlights=project.highlights,related=L.pages.filter(p=>p.projectId===id&&p.type==='fact');
  const doc=r=>`<details><summary><span class="km-tag">${esc(r.date)} · ${kind[r.kind]}</span><br>${esc(r.text)}</summary>${quote(r)}</details>`;
  return back+title(project.name,records(project.docs.length)+' · Последняя запись '+(project.docs[0].date||'без даты'))+
   `<div class="km-grid"><div>${related.length?panel('Решения и условия',related.map(pageRow).join('')):''}${panel('Хронология',highlights.map(doc).join('')||empty('Нет выжимок с проверяемыми цитатами. Доступны оригиналы.'))}</div><div>${panel('Источники',project.docs.slice(0,8).map(source).join('')+(project.docs.length>8?'<details><summary>Остальные источники</summary>'+project.docs.slice(8).map(source).join('')+'</details>':''))}</div></div>`;
 }
 const input=`<form class="at-row km-search" id="km-search"><input type="search" class="at-fill" aria-label="Поиск по памяти" placeholder="Проект, человек, решение…" name="q" value="${esc(filter)}"><button class="at-button at-primary">Найти</button>${filter?button('Сбросить','memory-reset'):''}${button('Спросить у памяти','tab','ask')}</form>`;
 if(mode==='list'){
  const rows=id==='projects'?projects.map(projectRow):id==='profile'||id==='fact'?pages.filter(p=>p.type===id).sort((a,b)=>Number(b.status==='owner')-Number(a.status==='owner')).map(pageRow):names.filter(n=>n.type===id).map(nameRow);
  return back+input+panel(types[id]||'Проекты',(id==='profile'?empty('В общий профиль попадут только сведения с твоим подтверждением.'):'')+(rows.join('')||empty('Нет подходящих записей.')));
 }
 const decisions=pages.filter(p=>p.type==='fact');
 const head=`<div class="at-row km-tools">${button('Источники связей','memory-edges')}${button('Разобрать записи','tab','facts')}${button('Обновить','reload')}</div>`;
 return input+(filter?panel('Результаты',[...projects.map(projectRow),...names.map(nameRow),...decisions.map(pageRow)].join('')||empty('В отобранных знаниях совпадений нет. Попробуй поиск по записям.')):directory()+
  (decisions.length?panel('Последние решения и условия',list('fact',decisions,pageRow,3)):'')+
  (L.edges.length?panel('Связи из источников',edges(3)):''))+head;
}
