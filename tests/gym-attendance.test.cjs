const test = require('node:test');
const assert = require('node:assert/strict');
const gym = require('../gym-attendance.js');
const hour = 3600000;
const query = {gym: 'greenwich', view: 'day', date: '2026-12-16'};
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
  assert.equal(url.pathname, '/public/attendance');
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

test('simultaneous taps share one anonymous read and omit cookies, referrer and credentials', async () => {
  let calls = 0;
  const manager = gym.createRequestManager({fetchImpl: async (url, options) => {
    calls++;
    assert.equal(url, gym.requestURL(query,true));
    assert.equal(options.method,'GET');
    assert.deepEqual(options.headers,{Accept:'application/json'});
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
  const manager = gym.createRequestManager({timeoutMs:20, fetchImpl:async () => {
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
