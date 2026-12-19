import fs from 'node:fs';

const input = JSON.parse(fs.readFileSync(0, 'utf8') || '{}');
const data = input.data || {};
const groupId = String(input.groupId || '');
const overloadMode = String(input.overloadMode || 'strict');
const overloadTolerance = Math.max(0, Number(input.overloadTolerance) || 0);
const loads = Array.isArray(data.loads) ? data.loads : [];
const groups = Array.isArray(data.groups) ? data.groups : [];
const teachers = Array.isArray(data.teachers) ? data.teachers : [];
const subjects = Array.isArray(data.subjects) ? data.subjects : [];
const lessonTypes = Array.isArray(data.lessonTypes) ? data.lessonTypes : [];
const rooms = Array.isArray(data.rooms) ? data.rooms : [];
const curriculumPlan = Array.isArray(data.curriculumPlan) ? data.curriculumPlan : [];
const practices = Array.isArray(data.practices) ? data.practices : [];
const config = data.config || {};
const offset=input.storageKey==='schedule-data-v2-semester-2'?17:Number(config.academicWeekOffset||0);
const parity=w=>config.weekParityOverrides?.[w]||((w+offset)%2?'odd':'even');
const closedDate=date=>(config.holidays||[]).includes(date)||[...(data.calendarExceptions||[]),...(config.calendarExceptions||[])].some(x=>x.date===date&&x.noClasses);
const examWeek=(gid,w)=>(data.examWeeks||[]).some(e=>String(e.groupId)===String(gid)&&String(e.semesterStart||'')===String(config.semesterStart||'')&&(e.weeks||[]).map(Number).includes(w));
const byId = (arr,id) => arr.find(x => String(x.id) === String(id));
const groupIdsForLoad = l => [l?.groupId, ...((l?.streamGroupIds || []))].filter(Boolean).map(String);
const addDays = (dateStr,n) => { const d=new Date(`${dateStr}T00:00:00`); d.setDate(d.getDate()+n); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`; };
const weekdayOf = dateStr => (new Date(`${dateStr}T00:00:00`).getDay()+6)%7;
const mondayOf = dateStr => addDays(dateStr,-weekdayOf(dateStr));
const weekNumberOf = (start,dateStr) => { if(!start)return null; const diff=Math.round((new Date(`${dateStr}T00:00:00`)-new Date(`${mondayOf(start)}T00:00:00`))/86400000); return diff<0?null:Math.floor(diff/7)+1; };
const totalWeeks = (() => { if(!config.semesterStart || !config.semesterEnd) return 0; return weekNumberOf(config.semesterStart,mondayOf(config.semesterEnd)) || 0; })();
const effective = (l,w) => {
  if ((l.weekPattern || (l.weeklyPairs?'perWeek':'all')) === 'perWeek') return Number(l.weeklyPairs?.[w]) || 0;
  const p=Number(l.pairsPerWeek)||0;
  if(l.weekPattern==='custom') return (l.customWeeks||[]).map(Number).includes(w)?p:0;
  if(l.weekPattern==='odd') return parity(w)==='odd'?p:0;
  if(l.weekPattern==='even') return parity(w)==='even'?p:0;
  return p;
};
const subgroupWeight = l => Number(l?.subgroup || 0)>0 ? 0.5 : 1;
const isPracticeWeek = (l,w) => {
  if(!config.semesterStart) return false;
  const ws=addDays(mondayOf(config.semesterStart),(w-1)*7), we=addDays(ws,6);
  return groupIdsForLoad(l).some(gid => practices.some(p => String(p.groupId)===gid && (!p.dateEnd || p.dateEnd>=ws) && (!p.dateStart || p.dateStart<=we)));
};
const courseOf = g => { if(Number(g?.curriculumSemester)>0)return Math.ceil(Number(g.curriculumSemester)/2); const m=String(g?.name||'').match(/^(\d+)/); return Math.max(1,Math.min(4,Number(m?.[1])||1)); };
const maxPairsPerDay = gid => {
  const g=byId(groups,gid), course=courseOf(g), base=String(g?.educationBase||'9');
  const r=(config.dailyLoadRules||[]).find(x=>Number(x.course)===course && String(x.educationBase)===base);
  return Math.max(1,Math.min(5,Number(r?.maxPairs)||(course===1&&base==='9'?3:course<=2?4:5)));
};
const availableDays = (gid,w) => {
  if(!config.semesterStart||examWeek(gid,w)) return 0;
  const monday=addDays(mondayOf(config.semesterStart),(w-1)*7); let n=0;
  const g=byId(groups,gid);
  for(let day=0;day<(config.activeDays||[]).length;day++){
    if(!config.activeDays?.[day] || Number(g?.dayOff)===day) continue;
    const date=addDays(monday,day);
    if(date<config.semesterStart || date>config.semesterEnd || closedDate(date)) continue;
    if(practices.some(p=>String(p.groupId)===String(gid) && (!p.dateEnd||p.dateEnd>=date) && (!p.dateStart||p.dateStart<=date))) continue;
    n++;
  }
  return n;
};
const weekCapacity = (gid,w) => Math.min(18,maxPairsPerDay(gid)*availableDays(gid,w));
const typeName = l => String(byId(lessonTypes,l?.typeId)?.name||'').toLowerCase().replace(/ё/g,'е');
const kind = l => { const n=typeName(l); if(n.includes('лек')) return 'lecture'; if(n.includes('практ')||n==='пр') return 'practice'; if(n.includes('лаб')) return 'lab'; if(n.includes('контр')||n==='кр'||n.startsWith('кр ')||n.startsWith('кр.')) return 'control'; if(n.includes('зач')||n.includes('зчо')) return 'credit'; return 'regular'; };
const teacherUnavailableAt = (t, day, period, week=null) => {
  const key=`${day}_${period}`;
  if(!t?.availabilityByParity) return (t?.unavailable||[]).includes(key);
  if(week!=null){
    const arr=(Number(week)+offset)%2===0 ? (t.unavailableEven??t.unavailable??[]) : (t.unavailableOdd??t.unavailable??[]);
    return arr.includes(key);
  }
  return (t.unavailableOdd||[]).includes(key) && (t.unavailableEven||[]).includes(key);
};
const roomOptions = l => {
  if((l.format||'inperson')==='remote'||byId(teachers,l.teacherId)?.remoteOnly) return 999;
  const s=byId(subjects,l.subjectId)||{}, t=byId(teachers,l.teacherId)||{}; let opts=[...rooms];
  if(t.dedicatedRoomId) opts=opts.filter(r=>String(r.id)===String(t.dedicatedRoomId));
  else if((l.allowedRoomIds||[]).length) opts=opts.filter(r=>(l.allowedRoomIds||[]).map(String).includes(String(r.id)));
  else if(l.roomType && l.roomType!=='любая') opts=opts.filter(r=>String(r.typeId)===String(l.roomType));
  if(s.requiresChalkboard) opts=opts.filter(r=>r.hasChalkboard); if(s.requiresComputerRoom) opts=opts.filter(r=>r.hasComputers); if(s.requiresArtRoom) opts=opts.filter(r=>r.isArtRoom);
  if(s.requiredRoomTypeId) opts=opts.filter(r=>String(r.typeId)===String(s.requiredRoomTypeId)); return opts.length;
};
const teacherSlots = (l,w,participantIds=groupIdsForLoad(l)) => {
  const t=byId(teachers,l.teacherId); if(!t || t.isVacancy) return 999;
  if(!config.semesterStart||participantIds.some(gid=>examWeek(gid,w))) return 0; const monday=addDays(mondayOf(config.semesterStart),(w-1)*7); let n=0;
  for(let day=0;day<(config.activeDays||[]).length;day++){
    if(!config.activeDays?.[day]) continue; const date=addDays(monday,day);
    if(date<config.semesterStart || date>config.semesterEnd || closedDate(date)) continue;
    if(participantIds.some(gid => Number(byId(groups,gid)?.dayOff)===day || practices.some(p=>String(p.groupId)===gid && (!p.dateEnd||p.dateEnd>=date) && (!p.dateStart||p.dateStart<=date)))) continue;
    for(let p=0;p<Number(config.periodsPerDay||6);p++) if(!teacherUnavailableAt(t,day,p,w)){const inPerson=(l.format||'inperson')==='inperson'&&!t.remoteOnly;const base=t.inpersonUnavailable||[];const blocked=t.availabilityByParity?((w+offset)%2===0?t.inpersonUnavailableEven??base:t.inpersonUnavailableOdd??base):base;if(!inPerson||!blocked.includes(day+'_'+p))n++;}
  } return n;
};
const sameStreamSemantic = (a,b) => !!a && !!b && !!a.streamId && String(a.streamId)===String(b.streamId) && String(a.subjectId||'')===String(b.subjectId||'') && String(a.teacherId||'')===String(b.teacherId||'') && String(a.typeId||'')===String(b.typeId||'') && Number(a.subgroup||0)===Number(b.subgroup||0);
const streamSemanticKey = l => l?.streamId ? [String(l.streamId),String(l.subjectId||''),String(l.teacherId||''),String(l.typeId||''),Number(l.subgroup||0)].join('|') : '';
const linkedRows = l => l.streamId ? loads.filter(x=>sameStreamSemantic(x,l)) : [l];
const linkedIds = l => new Set(linkedRows(l).map(x=>String(x.id)));
const planPairs = (gid,l) => {
  const g=byId(groups,gid); if(!g?.specialtyId) return null;
  const rows=curriculumPlan.filter(p=>String(p.specialtyId)===String(g.specialtyId) && String(p.educationBase||'9')===String(g.educationBase||'9') && Number(p.semesterNumber||1)===Number(g.curriculumSemester||1) && String(p.subjectId)===String(l.subjectId) && (!p.lessonTypeId || String(p.lessonTypeId)===String(l.typeId)));
  return rows.length ? Math.max(0,rows.reduce((s,p)=>s+(Number(p.totalHours)||0),0)/2) : null;
};
const sameBucket=(a,b)=>Number(a?.subgroup||0)===Number(b?.subgroup||0);
const rowTotal=l=>Array.from({length:totalWeeks},(_,i)=>effective(l,i+1)).reduce((a,b)=>a+b,0);
const ownAutoLimit = l => {
  const gid=String(l?.groupId||''); if(!gid)return null;
  const ids=linkedIds(l); const plan=planPairs(gid,l); if(plan==null)return null; const seen=new Set();
  const other=loads.filter(x=>!ids.has(String(x.id)) && groupIdsForLoad(x).includes(gid) && String(x.subjectId)===String(l.subjectId) && String(x.typeId)===String(l.typeId) && sameBucket(x,l)).filter(x=>{ if(!x.streamId)return true; if(seen.has(x.streamId))return false; seen.add(x.streamId); return true; }).reduce((s,x)=>s+rowTotal(x),0);
  return Math.max(0,plan-other);
};
const autoLimit = l => {
  // v1724: лекционный поток имеет индивидуальный лимит у каждой группы.
  // Общий слой синхронизируется, но дополнительные часы не выдаются всем подряд.
  if(l?.streamId && kind(l)==='lecture') return ownAutoLimit(l);
  const ids=linkedIds(l); const vals=groupIdsForLoad(l).map(gid=>{
    const plan=planPairs(gid,l); if(plan==null)return null; const seen=new Set();
    const other=loads.filter(x=>!ids.has(String(x.id)) && groupIdsForLoad(x).includes(String(gid)) && String(x.subjectId)===String(l.subjectId) && String(x.typeId)===String(l.typeId) && sameBucket(x,l)).filter(x=>{ if(!x.streamId)return true; if(seen.has(x.streamId))return false; seen.add(x.streamId); return true; }).reduce((s,x)=>s+rowTotal(x),0);
    return Math.max(0,plan-other);
  }).filter(v=>v!=null); return vals.length?Math.min(...vals):null;
};

if(!groupId || !totalWeeks || !byId(groups,groupId)){
  console.log(JSON.stringify({ok:false,error:'Не выбрана группа или не задан семестр'})); process.exit(0);
}
const weeks=Array.from({length:totalWeeks},(_,i)=>i+1);
const sameGroup = l => groupIdsForLoad(l).includes(groupId);
const byStream=new Map();
for(const l of loads){const key=streamSemanticKey(l)||'row:'+String(l.id); if(!byStream.has(key))byStream.set(key,[]);byStream.get(key).push(l);}
const bundles=[...byStream.values()];
const ownerGroups=(l,bundle)=>[...new Set(groupIdsForLoad(l).filter(g=>String(l.groupId)===g||!bundle.some(x=>String(x.groupId)===g)))];
const wants=bundles.filter(b=>b.some(sameGroup));
const fixedBundles=bundles.filter(b=>!wants.includes(b)||b.some(l=>l.graphLocked||l.sequenceId));
const editableBundles=wants.filter(b=>!fixedBundles.includes(b));
const problems=[],priorityOrder=[];
const label=l=>`${byId(subjects,l.subjectId)?.name||'Дисциплина'} · ${byId(lessonTypes,l.typeId)?.name||'вид'} · ${byId(teachers,l.teacherId)?.name||'без преподавателя'}`;
const targets=new Map();
const bucket=(gid,l)=>[gid,l.subjectId,l.typeId,Number(l.subgroup||0)].join('|');
// Allocate each curriculum bucket exactly once. Existing fixed graphs and explicit sequential stages consume their share.
const bucketUsed=new Map();
for(const b of fixedBundles)for(const l of b)for(const gid of ownerGroups(l,b)){
  const key=bucket(gid,l);bucketUsed.set(key,(bucketUsed.get(key)||0)+rowTotal(l));
}
const originalTotal=new Map(loads.map(l=>[String(l.id),rowTotal(l)]));
const editableBucketCount=new Map();for(const l of editableBundles.flat()){const key=bucket(String(l.groupId),l);editableBucketCount.set(key,(editableBucketCount.get(key)||0)+1);}
for(const b of editableBundles){
  // When there are explicit hours in an existing graph and no curriculum row, preserve those hours.
  for(const l of b){
    const gid=String(l.groupId), key=bucket(gid,l), plan=planPairs(gid,l), prior=originalTotal.get(String(l.id))||0;
    let target=plan==null?prior:Math.max(0,plan-(bucketUsed.get(key)||0));
    // Multiple independent rows of the same bucket may already carry separate shares.
    if(plan!=null&&(editableBucketCount.get(key)||0)>1&&prior>0)target=Math.min(target,prior);
    target=Math.round(target*2)/2;
    targets.set(String(l.id),target);
    bucketUsed.set(key,(bucketUsed.get(key)||0)+target);
    if(plan==null&&!prior&&sameGroup(l))problems.push(label(l)+': нет часов в учебном плане или существующем графике');
  }
}
const editIds=new Set(editableBundles.flat().map(l=>String(l.id)));
const next=loads.map(l=>editIds.has(String(l.id))?{...l,weekPattern:'perWeek',customWeeks:[],weeklyPairs:{},graphMode:'smart'}:l);
const nextById=new Map(next.map(l=>[String(l.id),l]));
const gweek=new Map(),tweek=new Map();
const get=(m,id,w)=>m.get(String(id)+'|'+w)||0;
const incr=(m,id,w,n)=>m.set(String(id)+'|'+w,get(m,id,w)+n);
const capCache=new Map(), slotsCache=new Map();
const ownersById=new Map(editableBundles.flatMap(b=>b.map(l=>[String(l.id),ownerGroups(l,b)])));
const cap=(gid,w)=>{const key=gid+'|'+w;if(!capCache.has(key))capCache.set(key,weekCapacity(gid,w));return capCache.get(key);};
const slots=(l,w)=>{const key=l.id+'|'+w;if(!slotsCache.has(key))slotsCache.set(key,teacherSlots(l,w,ownersById.get(String(l.id))||groupIdsForLoad(l)));return slotsCache.get(key);};
const rowRoom=new Map(editableBundles.flat().map(l=>[String(l.id),roomOptions(l)]));
for(const b of fixedBundles)for(const w of weeks){
  const perGroup=new Map();
  for(const l of b)for(const gid of ownerGroups(l,b))perGroup.set(gid,Math.max(perGroup.get(gid)||0,effective(l,w)*subgroupWeight(l)));
  for(const [gid,n] of perGroup)incr(gweek,gid,w,n);
  const t=b[0].teacherId;if(t)incr(tweek,t,w,Math.max(0,...b.map(l=>effective(l,w))));
}
const rank={lecture:0,regular:1,practice:2,lab:3,control:4,credit:5};
const work=editableBundles.map(b=>{
  const members=b.map(l=>nextById.get(String(l.id)));
  const anchor=b.find(l=>String(l.groupId)===groupId)||b[0];
  return {original:b,members,anchor,kind:kind(anchor),subject:String(anchor.subjectId),demand:Math.max(0,...b.map(l=>targets.get(String(l.id))||0))};
});
const groupRows=next.filter(l=>String(l.groupId)===groupId||(sameGroup(l)&&!next.some(x=>String(x.groupId)===groupId&&sameStreamSemantic(x,l))));
const subjectRows=(work,kinds)=>groupRows.filter(l=>String(l.subjectId)===work.subject&&kinds.includes(kind(l)));
const complementKinds=k=>k==='lecture'?['practice','lab']:k==='practice'||k==='lab'?['lecture']:[];
const complementAt=(work,w)=>subjectRows(work,complementKinds(work.kind)).reduce((n,l)=>n+effective(l,w)*subgroupWeight(l),0);
const firstLecture=work=>{const rows=subjectRows(work,['lecture']),ws=weeks.filter(w=>rows.some(l=>effective(l,w)>0));return ws.length?ws[0]:null;};
const lastInstruction=work=>{const rows=subjectRows(work,['lecture','regular','practice','lab']),ws=weeks.filter(w=>rows.some(l=>effective(l,w)>0));return ws.length?ws.at(-1):null;};
const allowed=(work,w)=> {
  if(['practice','lab'].includes(work.kind)){const first=firstLecture(work);if(first!=null&&w<first)return false;}
  if(['control','credit'].includes(work.kind)){const last=lastInstruction(work);if(last!=null&&w<last)return false;}
  return true;
};
// Returns the exact incremental resource charge for a shared stream layer.
// A common teacher is counted once; each actual group owns its own hours.
function changeFor(work,active,w,n){
  const teacher=work.anchor.teacherId, oldTeacher=Math.max(0,...work.members.map(l=>effective(l,w)));
  const newTeacher=Math.max(0,...work.members.map(l=>effective(l,w)+(active.includes(l)?n:0)));
  const groupDelta=new Map();
  for(const l of active)for(const gid of ownerGroups(l,work.members))groupDelta.set(gid,(groupDelta.get(gid)||0)+n*subgroupWeight(l));
  return {teacher,teacherDelta:newTeacher-oldTeacher,groupDelta};
}
function canAdd(work,active,w,n){
  if(!active.length||n<=0||!allowed(work,w))return false;
  const delta=changeFor(work,active,w,n);
  for(const l of active){
    if(rowRoom.get(String(l.id))<=0||ownerGroups(l,work.members).some(gid=>cap(gid,w)<=0))return false;
    const raw=slots(l,w);if(raw<999&&effective(l,w)+n>raw+1e-8)return false;
  }
  for(const [gid,d] of delta.groupDelta){
    const lim=cap(gid,w)+(overloadMode==='tolerance'?overloadTolerance:0);
    if(overloadMode!=='maximum'&&get(gweek,gid,w)+d>lim+1e-8)return false;
  }
  const teacherSlotsLimit=Math.min(...active.map(l=>slots(l,w)));
  if(delta.teacher&&teacherSlotsLimit<999&&get(tweek,delta.teacher,w)+delta.teacherDelta>teacherSlotsLimit+1e-8)return false;
  return true;
}
function add(work,active,w,n){
  const delta=changeFor(work,active,w,n);
  for(const [gid,d] of delta.groupDelta)incr(gweek,gid,w,d);
  if(delta.teacher)incr(tweek,delta.teacher,w,delta.teacherDelta);
  for(const l of active)l.weeklyPairs[w]=(l.weeklyPairs[w]||0)+n;
}
const currentDemand=work=>Math.max(0,...work.members.map(l=>(targets.get(String(l.id))||0)-rowTotal(l)));
const baseFeasible=work=>weeks.filter(w=>canAdd(work,work.members.filter(l=>(targets.get(String(l.id))||0)>0),w,.5));
const scarcity=work=>baseFeasible(work).reduce((sum,w)=>sum+Math.min(cap(groupId,w)-get(gweek,groupId,w),slots(work.anchor,w)-get(tweek,work.anchor.teacherId,w)),0);
const families=new Map();
for(const job of work.filter(x=>!['control','credit'].includes(x.kind))){
  const key=job.subject;
  if(!families.has(key))families.set(key,[]);
  families.get(key).push(job);
}
const subjectsOrdered=[...families.values()].sort((a,b)=>Math.min(...a.map(scarcity))-Math.min(...b.map(scarcity))||a[0].subject.localeCompare(b[0].subject));
// A phase is a balanced repeating pattern, not a single fixed ratio. Integer
// blocks are spaced by cumulative rounding, so 9/18 => alternating 1/0,
// 27/18 => alternating 1/2, and 36/18 => 2 every week.
function evenPattern(amount,chunk,eligible,phase){
  const n=eligible.length, out=new Map();if(!n)return out;
  const blocks=Math.floor((amount+1e-8)/chunk), remainder=amount-blocks*chunk;
  for(let i=0;i<n;i++){
    const count=Math.floor(((i+1)*blocks+phase)/n)-Math.floor((i*blocks+phase)/n);
    if(count)out.set(eligible[i],count*chunk);
  }
  if(remainder>1e-8){const w=eligible[Math.floor((n-1)/2)];out.set(w,(out.get(w)||0)+remainder);}
  return out;
}
function choosePattern(job,active,amount,chunk,eligible,family){
  let best=null;
  for(let phase=0;phase<eligible.length;phase++){
    const pattern=evenPattern(amount,chunk,eligible,phase);
    let loss=0,cost=0,overlap=0,futureOverlap=0,previous=0;
    for(const w of eligible){
      let intended=pattern.get(w)||0;if(!intended)continue;
      let feasible=intended;
      while(feasible>0&&!canAdd(job,active,w,feasible))feasible=Math.max(0,feasible-chunk);
      loss+=intended-feasible;
      const comp=complementAt(job,w);
      overlap+=(comp>0?Math.min(feasible,comp)+.25:0);
      if(job.kind==='lecture'){
        for(const peer of family.filter(x=>['practice','lab'].includes(x.kind)&&x.demand>0)){
          const ps=peer.members.filter(l=>(targets.get(String(l.id))||0)>0);
          const roomLeft=cap(groupId,w)-get(gweek,groupId,w)-feasible*subgroupWeight(job.anchor);
          if(roomLeft>=.5&&canAdd(peer,ps,w,.5))futureOverlap+=Math.min(feasible,peer.demand/Math.max(1,eligible.length));
        }
      }
      cost+=get(gweek,groupId,w)*feasible + get(tweek,job.anchor.teacherId,w)*feasible*.65;
      if(previous&&w-previous>1)cost+=(w-previous)*.01;
      previous=w;
    }
    // Preserve feasible hours first. Matching complementary types is more
    // important than small differences in current group/teacher week loads.
    const score=loss*1e6-overlap*180-futureOverlap*50+cost*2+(job.kind==='lecture'?(Math.min(...pattern.keys())||0)*.05:0)-(['control','credit'].includes(job.kind)?[...pattern].reduce((n,[w,v])=>n+w*v*20,0):0);
    if(!best||score<best.score)best={score,pattern};
  }
  const pattern=best?.pattern||new Map();
  // Refine a balanced phase to align sparse practice with the lecture weeks.
  // Never trade a regular pattern for a concentrated block: the cumulative
  // deviation must remain within one natural chunk and cell limits stay floor/ceil.
  if(complementKinds(job.kind).length&&eligible.some(w=>complementAt(job,w)>0)){
    const maxCell=Math.ceil(amount/(eligible.length*chunk))*chunk;
    const minCell=Math.floor(amount/(eligible.length*chunk))*chunk;
    const balanced=()=>{let running=0;for(let i=0;i<eligible.length;i++){running+=pattern.get(eligible[i])||0;if(Math.abs(running-amount*(i+1)/eligible.length)>chunk+1e-8)return false;}return true;};
    for(const to of eligible.filter(w=>complementAt(job,w)>0&&!(pattern.get(w)>0))){
      const froms=eligible.filter(w=>!complementAt(job,w)&&(pattern.get(w)||0)-chunk>=minCell-1e-8).sort((a,b)=>Math.abs(a-to)-Math.abs(b-to)||a-b);
      for(const from of froms){
        const src=pattern.get(from)||0,dst=pattern.get(to)||0;
        if(dst+chunk>maxCell+1e-8||!canAdd(job,active,to,dst+chunk))continue;
        pattern.set(from,src-chunk);pattern.set(to,dst+chunk);
        if(balanced())break;
        pattern.set(from,src);pattern.set(to,dst);
      }
    }
  }
  return pattern;
}
function scheduleLayer(job,active,amount,family){
  const eligible=weeks.filter(w=>canAdd(job,active,w,.5));
  if(!eligible.length)return 0;
  const baseChunk=({block2:2,block3:3,block4:4}[job.anchor.pairing]||1);
  // Whole pairs first; an odd academic hour stays one half-pair.
  const chunk=baseChunk, pattern=choosePattern(job,active,amount,chunk,eligible,family);
  let left=amount;
  const planned=new Map();
  for(const w of eligible){
    let value=pattern.get(w)||0;
    while(value>0&&left>1e-8){
      const step=Math.min(value,left,chunk);
      if(!canAdd(job,active,w,step))break;
      add(job,active,w,step);planned.set(w,(planned.get(w)||0)+step);left-=step;value-=step;
    }
  }
  // Recover inaccessible template slots by trying all available weeks, while
  // minimizing unevenness and preferring a week with the complementary lesson.
  for(let guard=0;left>1e-8&&guard<Math.ceil(amount*2)+10;guard++){
    let step=Math.min(left,chunk);
    let candidates=eligible.filter(w=>canAdd(job,active,w,step));
    if(!candidates.length&&chunk===1&&step>.5){step=.5;candidates=eligible.filter(w=>canAdd(job,active,w,step));}
    if(!candidates.length)break;
    const own=w=>Math.max(...active.map(l=>effective(l,w)));
    const cumulativeError=w=>{let cur=0,err=0;for(let i=0;i<eligible.length;i++){cur+=(planned.get(eligible[i])||0)+(eligible[i]===w?step:0);err+=Math.abs(cur-(i+1)*(amount-left+step)/eligible.length);}return err;};
    const score=w=>own(w)*35 + cumulativeError(w)*9 + get(gweek,groupId,w)*2 + get(tweek,job.anchor.teacherId,w)*2 - (complementAt(job,w)>0?65:0) + (['control','credit'].includes(job.kind)?-w*10:0);
    candidates.sort((a,b)=>score(a)-score(b)||a-b);
    const w=candidates[0];add(job,active,w,step);planned.set(w,(planned.get(w)||0)+step);left-=step;
  }
  return amount-left;
}
function scheduleJob(job,family){
  const sc=scarcity(job);
  priorityOrder.push({loadId:job.anchor.id,subject:byId(subjects,job.anchor.subjectId)?.name||'Дисциплина',teacher:byId(teachers,job.anchor.teacherId)?.name||'без преподавателя',available:Math.max(0,sc),total:Math.max(sc,1),estimatedSlots:Math.max(0,sc),roomOptions:rowRoom.get(String(job.anchor.id))});
  // Equal shared layers go to all participants. Extra hours of a longer stream
  // member are distributed separately, rather than truncating to earliest weeks.
  const levels=[...new Set(job.members.map(l=>targets.get(String(l.id))||0))].filter(n=>n>0).sort((a,b)=>a-b);
  let prev=0;
  for(const level of levels){
    const active=job.members.filter(l=>(targets.get(String(l.id))||0)>=level);
    scheduleLayer(job,active,level-prev,family);prev=level;
  }
  // An unavailable shared week must not destroy the other members' totals.
  // Fill missing hours individually only where their own graph can accept them.
  for(const l of job.members){const remain=(targets.get(String(l.id))||0)-rowTotal(l);if(remain>1e-8)scheduleLayer(job,[l],remain,family);}
}
for(const family of subjectsOrdered){
  family.sort((a,b)=>rank[a.kind]-rank[b.kind]||scarcity(a)-scarcity(b)||String(a.anchor.id).localeCompare(String(b.anchor.id)));
  for(const job of family)scheduleJob(job,family);
}
for(const job of work.filter(x=>['control','credit'].includes(x.kind)).sort((a,b)=>rank[a.kind]-rank[b.kind]||scarcity(a)-scarcity(b)))scheduleJob(job,[job]);
for(const job of work)for(const l of job.members){const left=(targets.get(String(l.id))||0)-rowTotal(l);if(left>1e-8)problems.push(label(l)+': не распределено '+String(left*2).replace('.',',')+' ак.ч.');}
const overloadWeeks=weeks.map(w=>({week:w,overPairs:Math.max(0,get(gweek,groupId,w)-cap(groupId,w))})).filter(x=>x.overPairs>0);
const own=next.filter(l=>String(l.groupId)===groupId||(!next.some(x=>String(x.groupId)===groupId&&sameStreamSemantic(x,l))&&sameGroup(l)));
const totalPairs=own.reduce((n,l)=>n+(editIds.has(String(l.id))?(targets.get(String(l.id))||0):rowTotal(l)),0);
const placedPairs=own.reduce((n,l)=>n+rowTotal(l),0);
const changedLoadIds=[...editIds];
console.log(JSON.stringify({ok:true,result:{loads:next,changedLoadIds,summary:{total:totalPairs,placed:placedPairs,unplaced:Math.max(0,totalPairs-placedPairs),problems,overloadWeeks,overloadMode,overloadTolerance,priorityOrder:priorityOrder.slice(0,8)}}}));
