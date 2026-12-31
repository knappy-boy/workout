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
