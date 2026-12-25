import {mask} from './secrets.mjs';
// Mentions are evidence about the transcript, never personal commitments or confirmed identities.
const themes=[
 ['Цена',/слишком дорого|очень дорого|высокая цена|дороговато|не по карману|дороже|дешевле|дорого для|не укладываемся/iu],
 ['Своими силами',/своими силами|самостоятельн\p{L}*\s+(?:пода|сдела|попроб)|сами (?:подадим|сделаем|справимся)|ин-хаус/iu],
 ['Отложенное решение',/надо подумать|подумаем|позже верн[её]мся|пока не готов|через месяц|обсудить с (?:руковод|партн)/iu],
 ['Следующий контакт',/перезвоню|пришлю|отправлю|скину|напишу|свяжусь|давайте созвонимся/iu]
];
export function calls(body){
 if(!body||!/(?:\[\d{1,2}:\d\d(?::\d\d)?\]\s*|^)(?:Спикер \d+|Speaker \d+|Менеджер|Клиент)\s*:/imu.test(body))return [];
 const items=[],seen=new Set();
 const emit=(type,subject,field,quote)=>{
  const k=[type,subject,field].join(':');
  if(seen.has(k)||mask(quote)!==quote)return;
  seen.add(k);items.push({type,subject,field,quote,value:'',role:'speaker',origin:'transcript'});
 };
 for(const m of body.matchAll(/(?:\[\d{1,2}:\d\d(?::\d\d)?\]\s*|^)(?:Спикер \d+|Speaker \d+|Менеджер|Клиент)\s*:\s*([^\r\n]{3,170})/gimu)){
  const q=m[0].trim();
  for(const [field,re] of themes)if(re.test(q))emit('call','Разговор',field,q);
  for(const name of m[1].matchAll(/(?:^|[\s,])(?:[Мм]еня зовут |[Ээ]то |[Дд]а, |[Тт]огда, |[Сс]пасибо, |[Оо]тлично, |[Зз]дравствуйте, |[Хх]орошо, )([А-ЯЁ][а-яё]{2,})(?=[\s,.!?]|$)/gu))
   emit('person',name[1],'упоминание в разговоре',q);
  for(const company of m[1].matchAll(/(?:компани[яию]|ООО|АО)\s+«?([А-ЯЁA-Z][\p{L}\d-]{2,})/gu))emit('company',company[1],'упоминание в разговоре',q);
 }
 return items;
}
