// WORK-PART-SCREEN — pure browser-side booking/request renderer for made pages.
// Talks only to `window.elanousSite.send(part, content, {slots})` and `window.elanousSite.taken(part)`.
import type { Part } from '../../../../src/works/parts';

function safeJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

const CSS = `
[data-part] {
  box-sizing: border-box;
  max-width: 100%;
  font-family: var(--font, inherit);
  color: var(--fg, inherit);
  background: var(--surface, rgba(127, 127, 127, 0.06));
  border: 1px solid var(--border, rgba(127, 127, 127, 0.32));
  border-radius: var(--radius, 12px);
  padding: 16px;
  margin: 16px 0;
  overflow-wrap: anywhere;
}
[data-part] *, [data-part] *::before, [data-part] *::after {
  box-sizing: border-box;
}
[data-part] .wps-title {
  margin: 0 0 12px;
  font-size: 1.15rem;
  font-weight: 700;
}
[data-part] .wps-step {
  margin: 0 0 14px;
}
[data-part] .wps-label {
  display: block;
  font-size: 0.875rem;
  font-weight: 600;
  margin: 0 0 6px;
}
[data-part] .wps-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
[data-part] .wps-btn {
  min-height: 44px;
  min-width: 44px;
  padding: 8px 14px;
  border-radius: var(--radius, 8px);
  border: 1px solid var(--border, rgba(127, 127, 127, 0.38));
  background: transparent;
  color: var(--fg, inherit);
  font: inherit;
  font-size: 0.92rem;
  cursor: pointer;
  text-align: left;
  line-height: 1.3;
}
[data-part] .wps-btn[aria-pressed="true"] {
  background: var(--accent, #1d4ed8);
  color: var(--accent-on, #ffffff);
  border-color: var(--accent, #1d4ed8);
}
[data-part] .wps-btn:focus-visible,
[data-part] .wps-input:focus-visible,
[data-part] .wps-submit:focus-visible {
  outline: 2px solid var(--accent, #1d4ed8);
  outline-offset: 2px;
}
[data-part] .wps-sub {
  display: block;
  font-size: 0.8rem;
  opacity: 0.78;
}
[data-part] .wps-field {
  margin: 0 0 12px;
}
[data-part] .wps-input {
  width: 100%;
  max-width: 100%;
  min-height: 44px;
  padding: 10px 12px;
  border-radius: var(--radius, 8px);
  border: 1px solid var(--border, rgba(127, 127, 127, 0.38));
  background: transparent;
  color: var(--fg, inherit);
  font: inherit;
  font-size: 1rem;
}
[data-part] textarea.wps-input {
  min-height: 88px;
  resize: vertical;
}
[data-part] .wps-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  margin-top: 8px;
}
[data-part] .wps-submit {
  min-height: 44px;
  min-width: 44px;
  padding: 10px 18px;
  border-radius: var(--radius, 8px);
  border: 1px solid var(--accent, #1d4ed8);
  background: var(--accent, #1d4ed8);
  color: var(--accent-on, #ffffff);
  font: inherit;
  font-weight: 600;
  font-size: 0.95rem;
  cursor: pointer;
}
[data-part] .wps-submit[aria-disabled="true"] {
  opacity: 0.55;
  cursor: not-allowed;
}
[data-part] .wps-note {
  margin: 0;
  font-size: 0.8rem;
  color: var(--muted, inherit);
  opacity: 0.8;
}
[data-part] .wps-status {
  margin-top: 12px;
  font-size: 0.92rem;
  min-height: 1.2em;
}
[data-part] .wps-done {
  padding: 12px;
  border-radius: var(--radius, 8px);
  border: 1px solid var(--border, rgba(127, 127, 127, 0.32));
}
[data-part] .wps-done p {
  margin: 0 0 8px;
}
`.trim();

function screenScript(parts: readonly Part[], closed = false): string {
  return `(function(){
var PARTS=${safeJson(parts)};
var PAGE_CLOSED=${closed ? 'true' : 'false'};
var WORDS={
  en:{
    service:'Service',day:'Day',time:'Time',moreDays:'More days',
    book:'Book',send:'Send',sending:'Sending…',retry:'Try again',newBooking:'New booking',
    min:'min',noDays:'No open days right now.',noTimes:'No open times on this day.',
    pickDayTime:'Please pick a day and time.',
    missingField:'Please check the required fields.',
    privacy:'Your name and phone number go only to the owner.',
    doneTitle:'Booking confirmed',
    taken:'That time was just taken. Please pick another time.',
    later:'Could not send right now. Please try again.',
    preview:'This tab only shows the page. Try it in the app, or publish it to take what people send.',
    closed:'This time cannot be booked.',
    pageClosed:'This page is closed right now.',
    reqFull:'This request is full or over.',
    reqDone:'Your request was sent.',
    days:['Sun','Mon','Tue','Wed','Thu','Fri','Sat']
  },
  ko:{
    service:'서비스',day:'날짜',time:'시간',moreDays:'날짜 더 보기',
    book:'예약하기',send:'보내기',sending:'보내는 중…',retry:'다시 보내기',newBooking:'새 예약',
    min:'분',noDays:'지금은 열려 있는 날이 없습니다.',noTimes:'이 날에는 비어 있는 시간이 없습니다.',
    pickDayTime:'날짜와 시간을 골라 주세요.',
    missingField:'필수 항목을 확인해 주세요.',
    privacy:'적으신 이름과 전화번호는 가게 주인에게만 전달됩니다',
    doneTitle:'예약이 완료되었습니다',
    taken:'방금 다른 분이 먼저 예약했습니다. 다른 시각을 골라 주세요.',
    later:'지금은 보내지 못했습니다. 다시 눌러 주세요.',
    preview:'이 창은 미리 보기입니다. 앱에서 눌러 보시거나, 공개하시면 받을 수 있습니다.',
    closed:'이 시각은 예약할 수 없습니다.',
    pageClosed:'지금은 페이지가 닫혀 있습니다.',
    reqFull:'정원이 찼거나 접수가 마감되었습니다.',
    reqDone:'신청이 접수되었습니다.',
    days:['일','월','화','수','목','금','토']
  }
};
var DAYS=['sun','mon','tue','wed','thu','fri','sat'];
function isKo(){var l=(document.documentElement&&document.documentElement.lang)||'';return /^ko(?:$|[-_])/i.test(l);}
function w(k){return WORDS[isKo()?'ko':'en'][k];}
function el(tag,cls,txt){var n=document.createElement(tag);if(cls)n.className=cls;if(txt!==undefined)n.textContent=txt;return n;}
function minOf(t){return Number(t.slice(0,2))*60+Number(t.slice(3,5));}
function timeOf(m){var h=Math.floor(m/60),mm=m%60;return(h<10?'0':'')+h+':'+(mm<10?'0':'')+mm;}
function partsMap(at,zone){
  var arr=new Intl.DateTimeFormat('en-US',{timeZone:zone,hourCycle:'h23',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}).formatToParts(new Date(at));
  var m={};for(var i=0;i<arr.length;i++)m[arr[i].type]=arr[i].value;return m;
}
function offsetAt(date,time,zone){
  var wall=Date.parse(date+'T'+time+':00Z');
  function shift(at){var p=partsMap(at,zone);return Date.parse(p.year+'-'+p.month+'-'+p.day+'T'+p.hour+':'+p.minute+':00Z')-at;}
  var off=shift(wall);off=shift(wall-off);
  var mins=Math.abs(off)/60000;
  return(off<0?'-':'+')+timeOf(mins);
}
function dayIn(zone,now){
  return new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(now));
}
function addDays(dateStr,n){return new Date(Date.parse(dateStr+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);}
function daySlots(part,date){
  if(part.closedDates&&part.closedDates.indexOf(date)!==-1)return[];
  var wd=DAYS[new Date(date+'T00:00:00Z').getUTCDay()];
  var spans=(part.hours&&part.hours[wd])||[];
  var out=[];
  for(var i=0;i<spans.length;i++){
    var from=minOf(spans[i][0]),to=minOf(spans[i][1]);
    for(var m=from;m+part.slotMinutes<=to;m+=part.slotMinutes)out.push(timeOf(m));
  }
  return out;
}
function slotsFor(part,serviceId,date,start,resource){
  var s=null;for(var i=0;i<part.services.length;i++){if(part.services[i].id===serviceId){s=part.services[i];break;}}
  if(!s||part.resources.indexOf(resource)===-1)return null;
  var ds=daySlots(part,date);
  var set={};for(var j=0;j<ds.length;j++)set[ds[j]]=true;
  var need=Math.ceil(s.minutes/part.slotMinutes);
  var out=[];
  for(var k=0;k<need;k++){
    var t=timeOf(minOf(start)+k*part.slotMinutes);
    if(!set[t])return null;
    out.push(date+'T'+t+offsetAt(date,t,part.timezone)+'/'+resource);
  }
  return out;
}
function freeSlotsForStart(part,serviceId,date,start,takenMap,now){
  var minAt=now+part.minMinutesAhead*60000;
  for(var r=0;r<part.resources.length;r++){
    var cand=slotsFor(part,serviceId,date,start,part.resources[r]);
    if(!cand||cand.length>part.maxSlots)continue;
    if(Date.parse(cand[0].split('/')[0])<minAt)continue;
    var ok=true;
    for(var i=0;i<cand.length;i++){if(takenMap[cand[i]]){ok=false;break;}}
    if(ok)return cand;
  }
  return null;
}
function openTimesForDay(part,serviceId,date,takenMap,now){
  var starts=daySlots(part,date),out=[];
  for(var i=0;i<starts.length;i++){
    var cand=freeSlotsForStart(part,serviceId,date,starts[i],takenMap,now);
    if(cand)out.push({time:starts[i],slots:cand});
  }
  return out;
}
function openDaysForService(part,serviceId,takenMap,now){
  var today=dayIn(part.timezone,now),out=[];
  for(var d=0;d<=part.daysAhead;d++){
    var date=addDays(today,d);
    if(openTimesForDay(part,serviceId,date,takenMap,now).length>0)out.push(date);
  }
  return out;
}
function dayLabel(date){
  return new Intl.DateTimeFormat(isKo()?'ko-KR':'en-US',{timeZone:'UTC',month:isKo()?'long':'short',day:'numeric',weekday:'short'}).format(new Date(date+'T00:00:00Z'));
}
// A press draws the part again: the keyboard stays on the button that was pressed.
function focusKey(root){var a=document.activeElement;return a&&root.contains(a)?(a.id?'#'+a.id:a.getAttribute('data-key')):null;}
function refocus(root,key){
  if(!key)return;
  var all=root.querySelectorAll('[data-key],input,textarea');
  for(var i=0;i<all.length;i++)if(key==='#'+all[i].id||key===all[i].getAttribute('data-key')){all[i].focus();return;}
  var h=root.querySelector('.wps-title');if(h){h.tabIndex=-1;h.focus();}
}
function group(cls,label){var g=el('div',cls);g.setAttribute('role','group');g.setAttribute('aria-label',label);return g;}
function validField(f,val){
  var t=val.trim();
  if(!t)return !f.required;
  if(t.length>f.max)return false;
  if(f.type==='phone'){var dg=t.replace(/\\D/g,'').length;return /^[+\\d][\\d\\s().-]*$/.test(t)&&dg>=7&&dg<=15;}
  if(f.type==='email')return /^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(t);
  return true;
}
function api(){return window.elanousSite||{send:function(){return Promise.resolve('later');},taken:function(){return Promise.resolve([]);}};}

function mountBooking(host,part){
  var state={
    serviceId:part.services[0]?part.services[0].id:'',
    date:'',
    time:'',
    slots:[],
    dayLimit:7,
    taken:{},
    values:{},
    busy:false,
    doneInfo:null,
    status:''
  };
  var root=el('div','wps-root');
  var live=el('div','wps-status');
  live.setAttribute('role','status');
  live.setAttribute('aria-live','polite');

  function setStatus(msg){state.status=msg;live.textContent=msg;}

  function renderFields(container){
    for(var i=0;i<part.fields.length;i++){
      (function(f){
        var wrap=el('div','wps-field');
        var id='wps-'+part.id+'-'+f.id;
        var lab=el('label','wps-label',f.label+(f.required?' *':''));
        lab.setAttribute('for',id);
        var inp=f.type==='long'?document.createElement('textarea'):document.createElement('input');
        inp.className='wps-input';
        inp.id=id;
        inp.maxLength=f.max;
        if(f.required)inp.required=true;
        if(f.type==='phone')inp.type='tel';
        else if(f.type==='email')inp.type='email';
        else if(f.type!=='long')inp.type='text';
        inp.value=state.values[f.id]||'';
        inp.addEventListener('input',function(){state.values[f.id]=inp.value;});
        wrap.appendChild(lab);
        wrap.appendChild(inp);
        container.appendChild(wrap);
      })(part.fields[i]);
    }
  }

  function render(){var key=focusKey(root);draw();refocus(root,key);}
  function draw(){
    while(root.firstChild)root.removeChild(root.firstChild);
    root.appendChild(el('h3','wps-title',part.title));

    if(PAGE_CLOSED){
      root.appendChild(el('p','wps-note',w('pageClosed')));
      root.appendChild(live);
      return;
    }

    if(state.doneInfo){
      var box=el('div','wps-done');
      box.appendChild(el('p','',w('doneTitle')));
      box.appendChild(el('p','',state.doneInfo.serviceName+' · '+dayLabel(state.doneInfo.date)+' '+state.doneInfo.time));
      var again=el('button','wps-btn',w('newBooking'));
      again.type='button';
      again.addEventListener('click',function(){
        state.doneInfo=null;state.date='';state.time='';state.slots=[];state.values={};setStatus('');
        refreshTaken();
      });
      box.appendChild(again);
      root.appendChild(box);
      root.appendChild(live);
      return;
    }

    var now=Date.now();
    // 1. Service
    var sStep=el('div','wps-step');
    sStep.appendChild(el('span','wps-label',w('service')));
    var sGrid=group('wps-grid',w('service'));
    var curSvc=null;
    for(var i=0;i<part.services.length;i++){
      (function(s){
        if(s.id===state.serviceId)curSvc=s;
        var b=el('button','wps-btn');
        b.type='button';
        b.setAttribute('data-key','s:'+s.id);
        b.setAttribute('aria-pressed',s.id===state.serviceId?'true':'false');
        b.appendChild(el('span','',s.name+' · '+s.minutes+' '+w('min')));
        if(s.note)b.appendChild(el('span','wps-sub',s.note));
        b.addEventListener('click',function(){
          state.serviceId=s.id;state.date='';state.time='';state.slots=[];setStatus('');render();
        });
        sGrid.appendChild(b);
      })(part.services[i]);
    }
    sStep.appendChild(sGrid);
    root.appendChild(sStep);

    // 2. Day
    var days=openDaysForService(part,state.serviceId,state.taken,now);
    if(state.date&&days.indexOf(state.date)===-1){state.date='';state.time='';state.slots=[];}
    if(!state.date&&days.length>0)state.date=days[0];
    var dStep=el('div','wps-step');
    dStep.appendChild(el('span','wps-label',w('day')));
    if(!days.length){
      dStep.appendChild(el('p','wps-note',w('noDays')));
    }else{
      var dGrid=group('wps-grid',w('day'));
      var shown=days.slice(0,state.dayLimit);
      for(var d=0;d<shown.length;d++){
        (function(dt){
          var b=el('button','wps-btn',dayLabel(dt));
          b.type='button';
          b.setAttribute('data-date',dt);b.setAttribute('data-key','d:'+dt);
          b.setAttribute('aria-pressed',dt===state.date?'true':'false');
          b.addEventListener('click',function(){
            state.date=dt;state.time='';state.slots=[];setStatus('');render();
          });
          dGrid.appendChild(b);
        })(shown[d]);
      }
      if(days.length>state.dayLimit){
        var more=el('button','wps-btn',w('moreDays'));
        more.type='button';more.setAttribute('data-key','more');
        more.addEventListener('click',function(){state.dayLimit+=7;render();});
        dGrid.appendChild(more);
      }
      dStep.appendChild(dGrid);
    }
    root.appendChild(dStep);

    // 3. Time
    var tStep=el('div','wps-step');
    tStep.appendChild(el('span','wps-label',w('time')));
    var times=state.date?openTimesForDay(part,state.serviceId,state.date,state.taken,now):[];
    if(!times.length){
      tStep.appendChild(el('p','wps-note',w('noTimes')));
    }else{
      var tGrid=group('wps-grid',w('time'));
      for(var t=0;t<times.length;t++){
        (function(item){
          var b=el('button','wps-btn',item.time);
          b.type='button';
          b.setAttribute('data-time',item.time);b.setAttribute('data-key','t:'+item.time);
          b.setAttribute('aria-pressed',item.time===state.time?'true':'false');
          b.addEventListener('click',function(){
            state.time=item.time;state.slots=item.slots;setStatus('');render();
          });
          tGrid.appendChild(b);
        })(times[t]);
      }
      tStep.appendChild(tGrid);
    }
    root.appendChild(tStep);

    // 4. Fields
    var fStep=el('div','wps-step');
    renderFields(fStep);
    root.appendChild(fStep);

    // 5. Submit + privacy
    var act=el('div','wps-actions');
    var sub=el('button','wps-submit',state.busy?w('sending'):(state.status===w('later')?w('retry'):w('book')));
    sub.type='button';sub.setAttribute('data-key','send');
    sub.setAttribute('aria-disabled',state.busy?'true':'false');
    sub.addEventListener('click',function(){
      if(state.busy)return;
      if(!state.date||!state.time||!state.slots.length){setStatus(w('pickDayTime'));return;}
      var fields={};
      for(var i=0;i<part.fields.length;i++){
        var f=part.fields[i],val=state.values[f.id]||'';
        if(!validField(f,val)){setStatus(w('missingField'));return;}
        if(val.trim())fields[f.id]=val.trim();
      }
      state.busy=true;setStatus(w('sending'));render();
      api().send(part.id,{service:state.serviceId,fields:fields},{slots:state.slots}).then(function(ans){
        state.busy=false;
        if(ans==='done'){
          state.doneInfo={serviceName:curSvc?curSvc.name:state.serviceId,date:state.date,time:state.time};
          setStatus(w('doneTitle'));
          render();
        }else if(ans==='taken'){
          state.time='';state.slots=[];
          setStatus(w('taken'));
          refreshTaken();
        }else if(ans==='later'||ans==='preview'){
          setStatus(w(ans));
          render();
        }else{
          setStatus(w('closed'));
          render();
        }
      },function(){
        state.busy=false;setStatus(w('later'));render();
      });
    });
    act.appendChild(sub);
    act.appendChild(el('p','wps-note',w('privacy')));
    root.appendChild(act);
    live.textContent=state.status;
    root.appendChild(live);
  }

  function refreshTaken(){
    api().taken(part.id).then(function(list){
      var m={};
      if(Array.isArray(list))for(var i=0;i<list.length;i++)m[list[i]]=true;
      state.taken=m;
      render();
    },function(){render();});
  }

  host.appendChild(root);
  render();
  refreshTaken();
}

function mountRequest(host,part){
  var state={values:{},busy:false,done:false,status:''};
  var root=el('div','wps-root');
  var live=el('div','wps-status');
  live.setAttribute('role','status');
  live.setAttribute('aria-live','polite');
  function isOver(){
    var now=Date.now();
    if(part.opensAt&&now<Date.parse(part.opensAt))return true;
    if(part.closesAt&&now>=Date.parse(part.closesAt))return true;
    return false;
  }
  function render(){var key=focusKey(root);draw();refocus(root,key);}
  function draw(){
    while(root.firstChild)root.removeChild(root.firstChild);
    root.appendChild(el('h3','wps-title',part.title));
    if(PAGE_CLOSED){
      root.appendChild(el('p','wps-note',w('pageClosed')));
      root.appendChild(live);
      return;
    }
    if(isOver()){
      root.appendChild(el('p','wps-note',w('reqFull')));
      root.appendChild(live);
      return;
    }
    if(state.done){
      var box=el('div','wps-done');
      box.appendChild(el('p','',w('reqDone')));
      root.appendChild(box);
      root.appendChild(live);
      return;
    }
    for(var i=0;i<part.fields.length;i++){
      (function(f){
        var wrap=el('div','wps-field');
        var id='wps-'+part.id+'-'+f.id;
        var lab=el('label','wps-label',f.label+(f.required?' *':''));
        lab.setAttribute('for',id);
        var inp=f.type==='long'?document.createElement('textarea'):document.createElement('input');
        inp.className='wps-input';inp.id=id;inp.maxLength=f.max;
        if(f.required)inp.required=true;
        if(f.type==='phone')inp.type='tel';
        else if(f.type==='email')inp.type='email';
        else if(f.type!=='long')inp.type='text';
        inp.value=state.values[f.id]||'';
        inp.addEventListener('input',function(){state.values[f.id]=inp.value;});
        wrap.appendChild(lab);wrap.appendChild(inp);root.appendChild(wrap);
      })(part.fields[i]);
    }
    var act=el('div','wps-actions');
    var sub=el('button','wps-submit',state.busy?w('sending'):(state.status===w('later')?w('retry'):w('send')));
    sub.type='button';sub.setAttribute('data-key','send');sub.setAttribute('aria-disabled',state.busy?'true':'false');
    sub.addEventListener('click',function(){
      if(state.busy)return;
      var fields={};
      for(var i=0;i<part.fields.length;i++){
        var f=part.fields[i],val=state.values[f.id]||'';
        if(!validField(f,val)){state.status=w('missingField');live.textContent=state.status;return;}
        if(val.trim())fields[f.id]=val.trim();
      }
      state.busy=true;state.status=w('sending');render();
      api().send(part.id,{fields:fields},{slots:[]}).then(function(ans){
        state.busy=false;
        if(ans==='done'){state.done=true;state.status=w('reqDone');render();}
        else if(ans==='later'||ans==='preview'){state.status=w(ans);render();}
        else{state.status=w('reqFull');render();}
      },function(){state.busy=false;state.status=w('later');render();});
    });
    act.appendChild(sub);
    act.appendChild(el('p','wps-note',w('privacy')));
    root.appendChild(act);
    live.textContent=state.status;
    root.appendChild(live);
  }
  host.appendChild(root);
  render();
}

function boot(){
  for(var i=0;i<PARTS.length;i++){
    var p=PARTS[i];
    var host=document.querySelector('section[data-part="'+p.id+'"]');
    if(!host)continue;
    while(host.firstChild)host.removeChild(host.firstChild);
    if(p.kind==='booking')mountBooking(host,p);
    else if(p.kind==='request')mountRequest(host,p);
  }
}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',boot);
else boot();
})();`.trim();
}

/** One `<style>` and one `<script>` that draw every part into its `section[data-part]`. */
export function partScreen(parts: readonly Part[], closed = false): string {
  return `<style>${CSS}</style><script>${screenScript(parts, closed)}</script>`;
}

/** Stand-in `window.elanousSite` for the app's closed frame, talking to the parent via `postMessage`.
 *  Opened in a tab of its own there is no app around it to keep a booking: it says so at once, and does not say «try again». */
export function standInSite(): string {
  const code = `(function(){
var seq=0,pending={},retryIds={};
function newId(){
  if(typeof crypto!=='undefined'&&typeof crypto.randomUUID==='function')return crypto.randomUUID();
  return 'e-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,10)+'-'+Math.random().toString(36).slice(2,10);
}
window.addEventListener('message',function(e){
  if(e.source&&e.source!==window.parent)return;
  var d=e.data;
  if(!d||d.type!=='elanous-part-answer')return;
  var item=pending[d.n];
  if(!item)return;
  delete pending[d.n];
  clearTimeout(item.timer);
  item.resolve(d.answer);
});
function ask(msg,fallback,onDone){
  var n=++seq;
  msg.n=n;
  return new Promise(function(resolve){
    var timer=setTimeout(function(){
      if(!pending[n])return;
      delete pending[n];
      if(onDone)onDone(fallback);
      resolve(fallback);
    },10000);
    pending[n]={timer:timer,resolve:function(ans){if(onDone)onDone(ans);resolve(ans);}};
    window.parent.postMessage(msg,'*');
  });
}
var alone=window.parent===window;
window.elanousSite={
  send:function(part,content,opts){
    if(alone)return Promise.resolve('preview');
    var slots=(opts&&opts.slots)||[];
    var key=part+':'+JSON.stringify(content)+':'+JSON.stringify(slots);
    var id=(opts&&opts.id)||retryIds[key]||newId();
    retryIds[key]=id;
    return ask({type:'elanous-part',call:'send',part:part,id:id,content:content,slots:slots},'later',function(ans){
      if(ans!=='later')delete retryIds[key];
    });
  },
  taken:function(part){
    if(alone)return Promise.resolve([]);
    return ask({type:'elanous-part',call:'taken',part:part},[]);
  }
};
})();`.trim();
  return `<script>${code}</script>`;
}

/** Inserts `partScreen` (and `standInSite` when `standIn` is true) before `</body>`. */
export function withPartScreen(html: string, parts: readonly Part[], opts: { readonly standIn?: boolean; readonly closed?: boolean } = {}): string {
  const inject = (opts.standIn ? standInSite() : '') + partScreen(parts, Boolean(opts.closed));
  const bodyEnd = html.search(/<\/body\s*>/i);
  if (bodyEnd >= 0) return html.slice(0, bodyEnd) + inject + html.slice(bodyEnd);
  const htmlEnd = html.search(/<\/html\s*>\s*$/i);
  if (htmlEnd >= 0) return html.slice(0, htmlEnd) + inject + html.slice(htmlEnd);
  return html + inject;
}
