const test = require('node:test');
const assert = require('node:assert/strict');
const gym = require('../gym-attendance.js');
const gateway = 'https://liftlog-attendance-api.biltong.chatgpt.site';
const token = 'llat_' + 'x'.repeat(43);
const hour = 3600000;
const query = {gym: 'greenwich', view: 'day', date: '2026-12-16', interval:'10'};
const {start, end} = gym.periodFor(query.view, query.date);
const iso = at => new Date(at).toISOString();
const raw = {
  gym: query.gym, period: {start: iso(start), end: iso(end), bucketMinutes: 60},
  current: {people: 0, observedAt: iso(start + 13 * hour), status: 'fresh'},
  recorded: [{at: iso(start + 10.85 * hour), people: 0}, {at: iso(start + 12 * hour), people: 12}],
  predicted: [{at: iso(start + 14 * hour), people: 18}]
};

test('London day and week boundaries follow both clock changes', () => {
  for (const [date, hours] of [['2026-03-29',23], ['2026-10-25',25]]) {
    const day = gym.periodFor('day', date), week = gym.periodFor('week', date);
    assert.equal((day.end - day.start) / hour, hours);
    assert.equal((week.end - week.start) / hour, 144 + hours);
    assert.equal(gym.dayKey(day.start), date);
    assert.equal(gym.dayKey(day.end), gym.addDays(date, 1));
    assert.equal(gym.dayKey(week.start), gym.addDays(date, -6));
  }
  const autumn = gym.londonMidnight('2026-10-25');
  assert.notEqual(gym.formatTime(autumn + hour), gym.formatTime(autumn + 2 * hour));
  assert.equal(gym.monday('2027-01-01'), '2026-12-28');
});

test('only the two named gyms and valid dates can become request parameters', () => {
  const url = new URL(gym.requestURL({...query, gym:'movement', url: 'https://example.invalid', token:'ignored'}, true));
  assert.equal(url.protocol, 'https:');
  assert.equal(url.origin, gateway);
  assert.equal(url.pathname, '/attendance');
  assert.deepEqual(Object.fromEntries(url.searchParams), {...query, gym:'movement', refresh:'1'});
  for (const invalid of [{gym:'constructor'}, {gym:'other'}, {date:'2026-02-29'}, {view:'month'}]) {
    assert.throws(() => gym.requestURL({...query, ...invalid}));
  }
});

test('a stale response for a different query cannot relabel a chart', () => {
  assert.throws(() => gym.normalizeResponse(raw, {...query, gym:'movement'}));
  assert.throws(() => gym.normalizeResponse(raw, {...query, date:'2026-12-17'}));
  assert.throws(() => gym.normalizeResponse(raw, {...query, view:'week'}));
  assert.throws(() => gym.normalizeResponse({...raw, period:{...raw.period,bucketMinutes:5}}, query));
});

test('an hourly observation made at 10:51 stays inspectable at its actual time, including zero', () => {
  const data = gym.normalizeResponse(raw, query);
  const now = start + 13.1 * hour;
  for (const offset of [10,10.85,10.99]) {
    const point = gym.inspectionAt(data, start + offset * hour, now);
    assert.equal(point.kind, 'recorded');
    assert.equal(point.bucket, start + 10 * hour);
    assert.match(gym.inspectionLabel(point,'day'), /10:51.*Recorded.*0 people/);
  }
  assert.equal(data.current.people, 0);
  assert.equal(gym.inspectionAt(data, start + 11 * hour, now).kind, 'gap');
  assert.equal(gym.inspectionAt(data, start + 14 * hour, now).kind, 'predicted');
  assert.equal(gym.inspectionAt(data, end, now).bucket, end - hour);
});

test('missing data, invalid numbers and out-of-period timestamps never become attendance', () => {
  const rows = [-1,0,1,2,3,4,24].map((n,i) => ({at:iso(start+n*hour), people:[1,-3,null,'0',8,9,42][i]}));
  const data = gym.normalizeResponse({...raw,recorded:rows,current:null},query);
  assert.equal(data.current.people, null);
  assert.deepEqual(data.recorded.map(row=>row.people),[null,null,null,8,9]);
  assert.equal(gym.seriesSegments(data.recorded,60).length,1);
  assert.equal(gym.seriesSegments([data.recorded[3],{at:start+6*hour,people:10}],60).length,2);
  assert.equal(gym.inspectionAt(data, start+4*hour, start+3*hour).kind,'gap');
});

test('simultaneous taps share one approved read with no cookies, redirects or referrer', async () => {
  let calls = 0;
  const manager = gym.createRequestManager({token, fetchImpl: async (url, options) => {
    calls++;
    assert.equal(url, gym.requestURL(query,true));
    assert.equal(options.method,'GET');
    assert.deepEqual(options.headers,{Accept:'application/json',Authorization:'Bearer ' + token});
    assert.equal(options.credentials,'omit');
    assert.equal(options.redirect,'error');
    assert.equal(options.referrerPolicy,'no-referrer');
    assert.equal(options.cache,'no-store');
    return {ok:true,json:async()=>raw};
  }});
  const a = manager.request(query,true);
  assert.equal(manager.request(query),a);
  assert.equal((await a).gym,'greenwich');
  assert.equal(calls,1);
});

test('switching gyms cancels a delayed read, and timeout or HTTP error allows retry', async () => {
  let attempt = 0;
  const manager = gym.createRequestManager({token, timeoutMs:20, fetchImpl:async () => {
    if (++attempt < 3) return new Promise(()=>{});
    if (attempt === 3) return {ok:false,status:429};
    return {ok:true,json:async()=>raw};
  }});
  const old = manager.request(query);
  const fresh = manager.request({...query,gym:'movement'});
  await assert.rejects(old,{name:'AbortError'});
  await assert.rejects(fresh,{name:'TimeoutError'});
  await assert.rejects(manager.request(query),{status:429});
  assert.equal((await manager.request(query)).current.people,0);
});

test('each attendance request requires device approval before any network call', async () => {
  let sent = false;
  for (const missing of [undefined, '', 'x'.repeat(43), token + 'x', 'Bearer ' + token]) {
    const manager = gym.createRequestManager({token: missing, fetchImpl: () => { sent = true; }});
    await assert.rejects(manager.request(query), {status: 401});
  }
  assert.equal(sent, false);
});

test('pairing posts only the one-time code to the fixed host and keeps only the new device credential', async () => {
  const code = '_'.repeat(43);
  const expiresAt = iso(Date.now() + hour);
  const device = await gym.pairDevice(code, async (url, options) => {
    assert.equal(url, gateway + '/api/pair');
    assert.equal(options.method, 'POST');
    assert.deepEqual(JSON.parse(options.body), {code});
    assert.deepEqual(options.headers, {Accept:'application/json', 'Content-Type':'application/json'});
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'error');
    assert.equal(options.referrerPolicy, 'no-referrer');
    assert.equal(options.cache, 'no-store');
    return {ok:true, json:async()=>({token, expiresAt, code, deviceId:'test-only'})};
  });
  assert.deepEqual(device, {token, expiresAt});
});

test('invalid input including PINs never leaves LiftLog', async () => {
  let sent = false;
  for (const code of ['12345678','',null, 'a'.repeat(42), 'a'.repeat(44), 'a'.repeat(42)+'+']) {
    await assert.rejects(gym.pairDevice(code, async () => { sent = true; }), {status:400});
  }
  assert.equal(sent, false);
});

test('reject expired or malformed approvals and never reflect server messages', async () => {
  const now = Date.now();
  const code = 'c'.repeat(43);
  for (const record of [null, {token,expiresAt:iso(now)}, {token,expiresAt:'tomorrow'},
    {token:code,expiresAt:iso(now+hour)}, {token:null,expiresAt:iso(now+hour)}]) {
    assert.equal(gym.approvedDevice(record, now), null);
    await assert.rejects(gym.pairDevice(code, async () => ({ok:true, json:async()=>record})), /Invalid approval response/);
  }
  const mock = async () => ({ok:false,status:401,json:async()=>{throw Error('unexpected body read');}});
  await assert.rejects(gym.pairDevice(code,mock), {status:401,message:'Device request failed'});
  await assert.rejects(gym.createRequestManager({token,fetchImpl:mock}).request(query), {status:401});
});

test('self-revocation sends a bearer token only to the protected endpoint and reports unconfirmed failures', async () => {
  assert.equal(await gym.unpairDevice(token,async (url, opts)=>{
    assert.equal(url,gateway+'/api/unpair');
    assert.equal(opts.method,'POST');
    assert.equal(opts.body,undefined);
    assert.equal(opts.headers.Authorization, 'Bearer '+token);
    assert.equal(opts.credentials,'omit');
    assert.equal(opts.redirect,'error');
    return {ok:true,json:async()=>({unpaired:true})};
  }),true);
  assert.equal(await gym.unpairDevice(token,async()=>({ok:false,status:401})),true);
  assert.equal(await gym.unpairDevice(token,async()=>({ok:false,status:503})),false);
  assert.equal(await gym.unpairDevice(token,async()=>{throw Error('offline');}),false);
});

test('only deliberate Gyms visits and manual refreshes request an approval extension', () => {
  const params = (...args) => Object.fromEntries(new URL(gym.requestURL(...args)).searchParams);
  assert.deepEqual(params({...query,open:'1',refresh:'1'}),query);
  assert.deepEqual(params(query,false,true),{...query,open:'1'});
  assert.deepEqual(params(query,true,true),{...query,refresh:'1'});
  assert.deepEqual(params(query,true),{...query,refresh:'1'});
});

test('a deliberate visit supersedes a pending background check and receives the server deadline', async () => {
  const calls = [], deviceExpiresAt = iso(start + 230 * 24 * hour);
  const manager = gym.createRequestManager({token, fetchImpl:async (url,options) => {
    calls.push({url,signal:options.signal});
    if (calls.length === 1) return new Promise(()=>{});
    return {ok:true,json:async()=>({...raw,deviceExpiresAt})};
  }});
  const background = manager.request(query);
  await Promise.resolve();
  const active = manager.request(query,false,true);
  assert.equal(manager.request(query),active);
  await assert.rejects(background,{name:'AbortError'});
  assert.equal((await active).deviceExpiresAt,deviceExpiresAt);
  assert.equal(calls[0].signal.aborted,true);
  assert.equal(calls.length,2);
  assert.equal(calls[1].url,gym.requestURL(query,false,true));
  assert.equal(gym.normalizeResponse({...raw,deviceExpiresAt:'invalid'},query).deviceExpiresAt,null);
});

test('inspection preserves actual quarter times and snaps future taps to hourly predictions', () => {
  const quarter=hour/4, now=start+12.4*hour;
  const data=gym.normalizeResponse({...raw,period:{...raw.period,bucketMinutes:15,predictionMinutes:60},
    recorded:[{at:iso(start+10.24*hour),people:0},{at:iso(start+10.27*hour),people:4},{at:iso(start+10.93*hour),people:23}],
    predicted:[{at:iso(start+13*hour),people:30},{at:iso(start+14*hour),people:40}]},query);
  assert.equal(gym.inspectionAt(data,start+10*hour,now).people,0);
  assert.equal(gym.inspectionAt(data,start+10.48*hour,now).people,4);
  assert.equal(gym.inspectionAt(data,start+10.55*hour,now).kind,'gap');
  assert.equal(gym.inspectionAt(data,start+10.8*hour,now).at,start+10.93*hour);
  assert.equal(gym.inspectionAt(data,start+13.8*hour,now).people,30);
  assert.equal(gym.inspectionAt(data,start+14.99*hour,now).people,40);
  assert.equal(gym.adjacentBucket(start+12.25*hour,1,now,quarter),start+13*hour);
  assert.equal(gym.adjacentBucket(start+13*hour,-1,now,quarter),start+12.25*hour);
  assert.equal(gym.adjacentBucket(start+13*hour,1,now,quarter),start+14*hour);
  assert.equal(gym.adjacentBucket(start+11*hour,-1,now,quarter),start+10.75*hour);
  assert.equal(gym.seriesSegments(data.recorded,15).length,2);
  assert.equal(gym.seriesSegments(data.predicted,60).length,1);
  assert.throws(()=>gym.normalizeResponse({...raw,period:{...raw.period,bucketMinutes:15,predictionMinutes:15}},query));
});

test('long London week exposes every quarter including both occurrences of the repeated hour', () => {
  const request={...query,date:'2026-10-25',view:'week'};
  const p=gym.periodFor(request.view,request.date);
  const recorded=Array.from({length:676},(_,n)=>({at:iso(p.start+(n*15+7)*60000),people:n}));
  const data=gym.normalizeResponse({...raw,period:{start:iso(p.start),end:iso(p.end),bucketMinutes:15},recorded},request);
  assert.equal(data.recorded.length,676);
  const a=Date.parse('2026-10-25T00:00:00Z');
  assert.equal(gym.inspectionAt(data,a+hour,p.end).people-gym.inspectionAt(data,a,p.end).people,4);
  assert.notEqual(gym.formatTime(a),gym.formatTime(a+hour));
  assert.equal(gym.inspectionAt(data,p.end,p.end).people,675);
});

const minute = 60_000, step = 10 * minute;
const cutover = Date.parse('2027-01-01T15:00:00Z');
function tenMinuteData(request, recorded, predicted=[]) {
  const period = gym.periodFor(request.view,request.date);
  return gym.normalizeResponse({...raw, period:{start:iso(period.start),end:iso(period.end),bucketMinutes:10,predictionMinutes:60},recorded,predicted},request);
}

test('the new client requests ten minutes and still accepts earlier 15 and 60 minute response formats', () => {
  const url = new URL(gym.requestURL({...query, interval:'15'}));
  assert.equal(url.searchParams.get('interval'),'10');
  for (const bucketMinutes of [10,15,60]) {
    assert.equal(gym.normalizeResponse({...raw,period:{...raw.period,bucketMinutes}},query).period.bucketMinutes,bucketMinutes);
  }
  assert.throws(() => gym.normalizeResponse({...raw,period:{...raw.period,bucketMinutes:10,predictionMinutes:10}},query));
});

test('the chart and arrows keep quarter hours distinct across the ten-minute transition', () => {
  const request={...query,date:'2027-01-01'};
  const recorded=[-46,-44,-17,-2,1,19,21,39,41,57].map((m,people)=>({at:iso(cutover+m*minute),people}));
  const data=tenMinuteData(request,recorded), now=cutover+2*hour;
  const slots=[-60,-45,-30,-15,0,10,20,30,40,50].map(m=>cutover+m*minute);
  assert.equal(gym.seriesSegments(data.recorded,10).length,1);
  for (const [i,slot] of slots.entries()) {
    for (const select of [slot, (slots[i+1]??cutover+hour)-1]) {
      const item=gym.inspectionAt(data,select,now);
      assert.equal(item.at,Date.parse(recorded[i].at));
      assert.equal(item.people,i);
      assert.equal(item.bucket,slot);
    }
    if (i>0) assert.equal(gym.adjacentBucket(slot,-1,now,step),slots[i-1]);
    if (i<slots.length-1) assert.equal(gym.adjacentBucket(slot,1,now,step),slots[i+1]);
  }
  for (const i of [1,3,4,6]) {
    const incomplete=tenMinuteData(request,recorded.filter((_,n)=>i!==n));
    assert.equal(gym.seriesSegments(incomplete.recorded,10).length,2);
    assert.equal(gym.inspectionAt(incomplete,slots[i],now).kind,'gap');
  }
});

test('a ten-minute recorded slot leads to hourly forecasts and arrows return to the active slot', () => {
  const request={...query,date:'2027-01-01'};
  const data=tenMinuteData(request,[{at:iso(cutover+24*minute),people:0}],
    [{at:iso(cutover+hour),people:31},{at:iso(cutover+2*hour),people:42}]);
  const now=cutover+28*minute;
  assert.equal(gym.inspectionAt(data,cutover+22*minute,now).people,0);
  assert.equal(gym.inspectionAt(data,cutover+35*minute,now).kind,'gap');
  assert.equal(gym.inspectionAt(data,cutover+119*minute,now).people,31);
  assert.equal(gym.adjacentBucket(cutover+20*minute,1,now,step),cutover+hour);
  assert.equal(gym.adjacentBucket(cutover+hour,1,now,step),cutover+2*hour);
  assert.equal(gym.adjacentBucket(cutover+hour,-1,now,step),cutover+20*minute);
  assert.equal(gym.adjacentBucket(cutover,-1,cutover-minute,step),cutover-15*minute);
});

test('spring and autumn London weeks retain every real ten-minute interval', () => {
  for(const [date,n] of [['2027-03-28',1002],['2027-10-31',1014]]) {
    const request={...query,date,view:'week'};
    const p=gym.periodFor(request.view,request.date);
    const recorded=Array.from({length:n},(_,i)=>({at:iso(p.start+step*i+minute),people:i}));
    const data=tenMinuteData(request,recorded);
    assert.equal(data.recorded.length,n);
    assert.equal(gym.seriesSegments(data.recorded,10).length,1);
    assert.equal(gym.inspectionAt(data,p.end,p.end).people,n-1);
    if (n===1014) {
      const first=Date.parse('2027-10-31T00:00:00Z');
      assert.equal(gym.inspectionAt(data,first+hour,p.end).people-gym.inspectionAt(data,first,p.end).people,6);
      assert.notEqual(gym.formatTime(first),gym.formatTime(first+hour));
    }
  }
});
