export function coach(calls,{esc,empty,source,button,panel}){
 const selected=calls.filter(c=>c.metrics);
 if(!calls.length)return '';
 const trend=new Map();
 for(const c of selected){
  const month=c.date?.slice(0,7)||'Без даты';
  if(!trend.has(month))trend.set(month,{calls:0,count:0,needs:0,questions:0,objections:0,clarified:0,follow:0});
  const t=trend.get(month);t.calls++;
  for(const k of Object.keys(t))if(k!=='calls')t[k]+=c.metrics[k];
 }
 const metrics=t=>empty('Реплик с вопросом · '+t.questions+' из '+t.count+'   /   О потребностях · '+t.needs+'   /   После возражения · '+t.clarified+' из '+t.objections+'   /   О следующем шаге · '+t.follow);
 return panel('Мои переговоры · '+selected.length,empty('Укажи свою роль отдельно для каждого звонка. Месяц взят из даты источника. Подсчёт по словам и знакам вопроса помогает найти примеры для разбора. Он не измеряет конверсию или качество продажи.')+
  [...trend].map(([month,t])=>'<b>'+esc(month)+' · '+t.calls+' звонков</b>'+metrics(t)).join('')+
  calls.map(c=>`<details><summary>${esc(c.date)} · ${esc(c.title)} ${c.me?'· '+esc(c.me):''}</summary>${source(c)}${c.metrics?metrics(c.metrics)+c.metrics.examples.map(x=>`<p>${esc(x.type)}</p>${x.previous?empty(x.previous):''}<blockquote>${esc(x.quote)}</blockquote>`).join(''):''}<div class="at-roles">${button(c.me?'Изменить роль':'Кто здесь я?','speaker',c.id)}</div></details>`).join(''));
}
export function choices(choice,id,esc){
 return choice.options.map(x=>`<p>${esc(x.quote)}</p><button class="at-button" data-at="role" data-rev="${esc(choice.revision)}" data-id="${esc(id)}" data-role="${esc(x.label)}">Я — ${esc(x.label)} · ${x.count} реплик</button>`).join('')+`<button class="at-button" data-at="role" data-rev="${esc(choice.revision)}" data-id="${esc(id)}" data-role="">Не учитывать</button>`;
}
