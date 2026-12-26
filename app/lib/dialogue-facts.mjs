import {localFact,fold,keyFor,sentences,quotedContext,uncertainStatement} from './fact-extraction.mjs';
import {dateMillis} from './ranking.mjs';
import {mask} from './secrets.mjs';

// Only an explicit user statement establishes the subject. A model can interrupt
// continuity, never establish it. Parse the proposed replacement using the same
// field validators used for standalone facts.
const forms=[
 ['database',/^(?:(?:мы|we) )?(?:переехали на|перешли на|теперь используем|migrated to|switched to|now use) (.+)$/iu,v=>'Для проекта X выбрали '+v],
 ['budget',/^(?:бюджет (?:теперь|изменили на)|budget (?:changed to|is now)) (.+)$/iu,v=>'Бюджет X составил '+v],
 ['deadline',/^(?:срок(?: сдачи)? перенесли на|deadline (?:moved|changed) to) (.+)$/iu,v=>'Срок сдачи X перенесли на '+v],
 ['owner',/^(?:теперь отвечает|теперь ответственный|now responsible is) (.+)$/iu,v=>'За проект X отвечает '+v]
];
const neutral=/^(?:ок|окей|понял[аи]?|хорошо|принято|спасибо|записал[аи]?|сохранил[аи]?|ок, записал|noted|ok|got it|thanks|understood)[.!]?$/iu;
const cancel=/^(?:(?:нет|стоп|no)[,!. ]+)?(?:(?:это|я|мы|всё|все) )?(?:отменяю|отменяем|отменили|отмена|передумал[аи]?|отказались от|отзываю|не актуально|уже не актуально|забудь|cancel that|i changed my mind|we cancelled)(?=[ ,.!:]|$)/iu;
export const withdrawal=text=>cancel.test(text)&&!/[?？]|(?:^|\s)(?:если|возможно|if|maybe)\s/iu.test(text);
export function followupField(text){
 return forms.find(([,re])=>re.test(text)&&!/ for .+/iu.test(text))?.[0];
}
const fields=new Set(forms.map(x=>x[0]));
export function dialogueFacts(dialogue){
 const changes=new Map(),subjects=new Set(),focus=new Map();
 let previous=null;
 for(const m of dialogue){
  if(neutral.test(m.content))continue;
  // A short acknowledgement can repeat a choice. Ignore it only if the
  // quoted facts agree with the user's active subject, field and value.
  if(m.role==='assistant'&&m.content.length<=240&&!uncertainStatement(m.content)&&!quotedContext(m.content)){
   const echo=localFact(m.content),known=focus.get(echo?.field);
   if(known&&echo&&!echo.invalid&&echo.subject===known.subject&&echo.value===known.value)continue;
  }
  if(m.role!=='user'||m.content.length>4096||quotedContext(m.content)||mask(m.content)!==m.content||uncertainStatement(m.content)){
   focus.clear();previous=null;continue;
  }
  for(const t of sentences(m)){
   const line=t.content.replace(/[.]$/u,'');
   const ms=dateMillis(t.time);
   let follow=false;
   for(const [field,re,wrap] of forms){
    const value=re.exec(line)?.[1];
    if(!value||/ for .+/iu.test(line))continue;
    const anchor=focus.get(field);
    const valid=localFact(wrap(value));
    const ok=subjects.size===1&&anchor&&!anchor.conflict&&ms!==null&&anchor.ms!==null&&ms>anchor.ms&&
     t.id!==anchor.turn.id&&valid&&!valid.invalid&&valid.field===field&&valid.value===value;
    if(ok){
     changes.set(t.offset,{field,value,subject:anchor.subject,kind:'change',turn:t,anchor:anchor.first,previous:anchor.turn});
     focus.set(field,{...anchor,turn:t,ms,value});
    }else{
     changes.set(t.offset,{field,unresolved:true,turn:t});
     focus.clear();
    }
    follow=true;break;
   }
   if(follow)continue;
   const f=localFact(t.content);
   if(!f||f.invalid||!fields.has(f.field)||/^(?:мы|we|они|they|этот проект|проект|it|он|я|i)$/iu.test(f.subject)){
    focus.clear();previous=null;continue;
   }
   const subject=fold(f.subject);
   subjects.add(subject);
   if(previous!==subject)focus.clear();
   previous=subject;
   const last=focus.get(f.field);
   const conflict=f.kind==='assert'&&!!last&&(last.conflict||last.value!==f.value);
   focus.set(f.field,{...f,ms,turn:t,first:t,conflict});
  }
 }
 return changes;
}
export function applies(change,key){
 return change&&!change.unresolved&&keyFor(change.subject,change.field)===key;
}
