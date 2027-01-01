const test=require('node:test');
const assert=require('node:assert/strict');
const log=require('../logging.js');
const now=Date.parse('2026-12-31T12:00:00Z');
const ex={type:'strength',loadType:'bodyweight'};
const session=(id,day,extra={})=>({id,start:`2026-12-${day}T10:00:00Z`,end:`2026-12-${day}T11:00:00Z`,entries:{pullup:[{w:25,r:8,loadType:'assisted'}]},...extra});
const history=(sessions,context={id:'active'})=>log.routineHistory('pullup',ex,sessions,context,{a:{name:'Upper A'}},now);
test('read-only history chooses latest completed sets once per routine including freestyle',()=>{
 const sessions=[session('old','01',{templateId:'a'}),session('new','20',{templateId:'a'}),session('b','21',{templateName:'Legacy B'}),session('free','22')],before=JSON.stringify(sessions);
 const result=history(sessions);assert.deepEqual(result.map(x=>x.session.id),['free','b','new']);assert.deepEqual(result.map(x=>x.routine),['Freestyle','Legacy B','Upper A']);assert.equal(JSON.stringify(sessions),before);
});
test('mode-mismatched completed records stay visible while Copy Last remains mode compatible',()=>{
 const records=[session('a','20',{templateId:'a'})];assert.equal(log.findLast('pullup',ex,records),null);assert.equal(history(records)[0].sets[0].loadType,'assisted');
 assert.equal(log.historySetText(history(records)[0].sets[0],ex,'kg'),'25kg assistance × 8');
});
test('active, planned, future and reversed sessions are excluded',()=>{
 const records=[session('active','20'),session('future','20',{end:'2027-01-01T10:00:00Z'}),session('reverse','20',{end:'2026-12-19T10:00:00Z'}),session('bad','20',{end:'bad'}),session('planned','20',{entries:{pullup:[{w:25,r:8,completed:false}]}})];assert.equal(history(records).length,0);
});
test('date-only legacy sessions have no invented finish requirement and preserve routine identity',()=>{
 const records=[session('legacy','20',{start:'2026-12-20',end:null,templateId:'a'}),session('same-name','19',{templateName:'Upper A'})];assert.equal(history(records).length,2);assert.equal(history(records,{id:'active',templateId:'a'})[0].sameRoutine,true);
});
test('invalid calendar date, blank start and unfinished sets are excluded',()=>{
 assert.equal(history([session('bad','20',{start:'2026-02-30',end:null}),session('blank','20',{start:null,end:null}),session('blank-sets','20',{entries:{pullup:[{w:25,r:''}]}})]).length,0);
});
test('unknown raw loads are displayed as unknown while true zero is retained',()=>{
 assert.equal(log.historySetText({w:null,r:8,loadType:'external'},ex,'kg'),'Unknown load × 8');assert.equal(log.historySetText({w:0,r:8,loadType:'weighted'},ex,'kg'),'0kg added × 8');assert.equal(log.historySetText({w:20,r:8,loadType:'weighted'},ex,'lbs'),'44.1lbs added × 8');assert.equal(log.historySetText({r:8,loadType:'bodyweight'},ex,'kg'),'Bodyweight × 8');
});
test('cardio omits missing metrics without inventing zero and preserves explicit zero',()=>{
 assert.equal(log.historySetText({time:20,dist:null},{type:'cardio',cardioMetric:'km'},'kg'),'20 min');assert.equal(log.historySetText({time:20,dist:0},{type:'cardio',cardioMetric:'km'},'kg'),'20 min · 0 km');
});
test('completed history filters empty reps but keeps readable unknown raw loads',()=>{
 const result=history([session('unknown','20',{entries:{pullup:[{w:'unknown',r:8,loadType:'external'},{w:10,r:''},{w:10,r:0}]}})]);assert.equal(result[0].sets.length,1);
});

test('the previous-set card and history agree on completed workouts, including local date-only records', () => {
  const exercise = {...ex, loadType: 'assisted'};
  const context = {id: 'active'};
  const records = [
    session('active','22'),
    session('future','21',{start:'2099-01-01',end:null}),
    session('open','20',{end:'2027-01-01T10:00:00Z'}),
    session('backwards','19',{end:'2026-12-17T10:00:00Z'}),
    session('bad','18',{end:'bad'}),
    session('legacy','10',{start:'2026-06-10',end:null}),
    session('newer','10',{start:new Date(2026,5,10,0,30).toISOString(),end:null}),
    session('older','09',{start:new Date(2026,5,9,23,30).toISOString(),end:null})
  ];
  assert.equal(log.findLast('pullup',exercise,records,context,now).session.id, 'newer');
  assert.equal(history(records,context)[0].session.id, 'newer');
  assert.equal(log.findLast('pullup',exercise,records.slice(0,5),context,now), null);
});

test('legacy Freestyle names and unlabelled sets share one routine but a named ID stays independent', () => {
  const records = [
    session('plain','10'),
    session('named','11',{templateName:' Freestyle '}),
    session('lower','12',{templateName:'freestyle'}),
    session('custom','13',{templateId:'special',templateName:'Freestyle'})
  ];
  const last = log.findLast('pullup',{...ex,loadType:'assisted'},records,{id:'active'},now);
  assert.equal(last.session.id, 'lower');
  assert.equal(last.sameRoutine, true);
  assert.deepEqual(history(records).map(item => [item.key,item.session.id,item.sameRoutine]), [
    ['id:special','custom',false], ['freestyle','lower',true]
  ]);
});

test('Copy Last leaves unknown loads unfilled without losing genuine zeros, modes or row count', () => {
  for (const loadType of ['external','assisted','weighted']) {
    const exercise = {...ex,loadType};
    const sets = [{r:8}, {w:null,r:8}, {w:'',r:8}, {w:0,r:8}, {w:'25.01',r:8}].map(set => ({...set,loadType}));
    const rows = log.rowsForCopy(exercise,sets,'lbs');
    assert.deepEqual(rows.map(row => row.a), ['', '', '', '0', '55.1']);
    assert.ok(rows.every(row => row.loadType === loadType && row.b === ''));
    const first = {...rows[0],b:'6'};
    assert.ok(log.parseRows(exercise,[first],'lbs').error);
    assert.equal(log.parseRows(exercise,[{...first,a:'22.0462'}],'lbs').entries[0].w, '10');
  }
  const cardio = log.rowsForCopy({type:'cardio'},[{time:30,dist:null},{time:0,dist:5}], 'kg');
  assert.deepEqual(cardio, [{a:'30',b:''},{a:'0',b:'5'}]);
});

const best=(rows,mode='external')=>log.exerciseBest('pullup',
  mode==='cardio'?{type:'cardio',cardioMetric:'km'}:{type:'strength',loadType:mode},
  rows,{id:'active'},{a:{name:'Upper A'}},now);
const sets=(id,day,...values)=>session(id,day,{entries:{pullup:values}});
test('all-time best sees past the last session in each routine and compares reps at equal weights',()=>{
 const before=sets('first','05',{w:70,r:6},{w:70,r:7},{w:65,r:15});
 before.templateId='a';
 const records=[sets('free','24',{w:70,r:5}),session('recent','19',{templateId:'a',entries:{pullup:[{w:60,r:3}]}}),before];
 const original=JSON.stringify(records);
 assert.deepEqual(best(records),{routine:'Upper A',date:before.start,set:{w:70,r:7},sets:before.entries.pullup});
 assert.equal(history(records).length,2);
 assert.equal(JSON.stringify(records),original);
});
test('the record includes completed sets from that workout in order, with the best set identified',()=>{
 const lift=sets('best','10',{w:40,r:10},{w:80,r:6},{w:75,r:7},{w:90,r:4,completed:false},
   {w:70,r:''},{w:75,r:0},{w:55,r:2.5},null);
 const alt=sets('different','11',{w:75,r:10},{w:75,r:8},{w:75,r:6},{w:75,r:5});
 const record=best([alt,lift]);
 assert.deepEqual(record.sets,[{w:40,r:10},{w:80,r:6},{w:75,r:7}]);
 assert.equal(record.set,record.sets[1]);
 assert.deepEqual(best([lift,alt]),record);
});
test('a tied record keeps one session, even on the same date, and mixed loads retain their labels',()=>{
 const late=sets('late','12',{w:70,r:8},{w:60,r:9});
 const early=sets('early','12',{r:5,loadType:'bodyweight'},{w:70,r:8},{w:20,r:10,loadType:'assisted'});
 early.start='2026-12-12T09:00:00Z';
 const record=best([late,early]);
 assert.equal(record.date,early.start);
 assert.deepEqual(record.sets.map(s=>log.historySetText(s,ex,'kg')),['Bodyweight × 5','70kg × 8','20kg assistance × 10']);
 assert.deepEqual(best([sets('one','01',{w:60,r:9})]).sets,[{w:60,r:9}]);
});
test('exclude future, reversed, active, other exercises, unknown loads and unfinished sets',()=>{
 assert.equal(best([sets('active','22',{w:100,r:5}),sets('planned','18',{w:120,r:10,completed:false}),
  sets('unknown','10',{w:null,r:5},{w:0,r:9},{w:-5,r:10},{w:'10kg',r:5},{w:80,r:0},{w:40,r:1.5}),
  session('bad','05',{end:'bad',entries:{pullup:[{w:130,r:5}]} }),
  session('reverse','07',{end:'2026-12-04',entries:{pullup:[{w:135,r:5}]}}),
  session('future','31',{end:'2099-02-03',entries:{pullup:[{w:115,r:5}]}}),
  session('unrelated','04',{entries:{dips:[{w:122,r:5}]}})]),null);
});
test('PB separates load modes, least assistance, most unassisted reps, and added weight',()=>{
 const data=[sets('free','12',{w:50,r:5},{w:30,r:30,loadType:'assisted'},{w:5,r:4,loadType:'assisted'},
  {w:5,r:6,loadType:'assisted'},{r:23,loadType:'bodyweight'},{r:4,loadType:'bodyweight'},
  {w:18,r:6,loadType:'weighted'},{w:28,r:3,loadType:'weighted'})];
 assert.equal(best(data).set.w,50);
 assert.deepEqual(best(data,'assisted').set,{w:5,r:6,loadType:'assisted'});
 assert.equal(best(data,'weighted').set.w,28);
 assert.equal(best(data,'bodyweight').set.r,23);
 assert.equal(best(data,'bodyweight').routine,'Freestyle');
 assert.equal(best([sets('a','22',{w:0,r:8,loadType:'assisted'})],'assisted').set.w,0);
 assert.equal(best([sets('a','22',{w:50,r:3,loadType:'assisted'})]),null);
});
test('first matching date wins a tied PB even in unsorted history, using exact stored kg before conversion',()=>{
 const old=session('old','01',{start:'2026-08-11',end:null,templateName:'Push',entries:{pullup:[{w:'70.001',r:'6'}]}});
 const rows=[sets('new','10',{w:'70.001',r:6},{w:70,r:10}),old];
 assert.equal(best(rows).date,'2026-08-11');
 assert.equal(best(rows.reverse()).routine,'Push');
 assert.equal(log.historySetText(best(rows).set,{type:'strength'},'lbs'),'154.3lbs × 6');
});
test('cardio compares longest distances then shorter positive times, falling back to longest duration',()=>{
 const rows=[sets('cardio','04',{dist:5,time:25},{dist:5,time:0},{dist:5,time:23},{dist:3,time:12},{dist:0,time:120})];
 assert.deepEqual(best(rows,'cardio').set,{dist:5,time:23});
 assert.equal(best([sets('time','07',{dist:0,time:22},{time:'40'})],'cardio').set.time,'40');
});
