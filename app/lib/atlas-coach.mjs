import {mask} from './secrets.mjs';

// Each assignment is specific to one transcript revision. No speaker labels are reused across calls.
export function speakers(body){
 const turns=[];
 for(const m of body.matchAll(/^(?:\[(\d{1,2}:\d\d(?::\d\d)?)\]\s*)?(Спикер \d+|Speaker \d+|Менеджер|Клиент)\s*:\s*([^\r\n]+(?:\r?\n(?!\s*(?:\[|Спикер \d+|Speaker \d+|Менеджер:|Клиент:|#|```))[^\r\n]{1,250}){0,6})/gimu)){
  turns.push({speaker:m[2],quote:mask(m[0].slice(0,320)),text:m[3],position:m.index});
 }
 return turns;
}
export function measures(turns,me){
 if(!turns.some(t=>t.speaker===me))throw Error('Выберите участника разговора');
 let count=0,questions=0,needs=0,objections=0,clarified=0,follow=0;
 const examples=[],seen=new Set();
 const note=(type,t,previous)=>{
  if(seen.has(type))return;
  seen.add(type);examples.push({type,quote:t.quote,previous:previous?.quote,position:t.position});
 };
 for(const [i,t] of turns.entries()){
  if(t.speaker!==me)continue;
  count++;
  const question=t.text.includes('?');
  if(question){
   questions++;
   if(/важн|задач|цель|зачем|критери|результат|трудност|сложност|срок|ожида|реша|мешает|приоритет/iu.test(t.text)){needs++;note('Вопрос о потребности',t);}
  }
  const prev=turns[i-1];
  if(prev&&prev.speaker!==me&&/дорого|дешевле|не готов|не подходит|своими силами|самостоятельн|подума|нет бюджета|не интересно/iu.test(prev.text)){
   objections++;
   if(question)clarified++;
   note(question?'Вопрос после возражения':'Ответ без вопроса',t,prev);
  }
  if(/напишу|отправлю|свяжусь|созвонимся|позвоню|пришлю|встретимся|скину|перезвоню/iu.test(t.text)){
   follow++;note('Обсуждение следующего шага',t);
  }
 }
 return {count,questions,needs,objections,clarified,follow,examples};
}
