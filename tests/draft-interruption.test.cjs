const {test} = require('node:test');
const assert = require('node:assert/strict');
const {IDBFactory} = require('fake-indexeddb');
const {createStorage, clone, BASE_DEFAULTS} = require('../storage.js');

function device() {
  const storage = Object.create({
    getItem(key) { return this[key] ?? null; },
    setItem(key, value) { this[key] = value; },
    removeItem(key) { delete this[key]; }
  });
  return {indexedDB: new IDBFactory(), localStorage: storage};
}
const pending = env => Object.keys(env.localStorage).filter(key => key.includes('pending-draft'));
const draft = notes => ({id:'u', start:'2026-10-01T11:00:00Z', order:['bench'], entries:{}, notes,
  logDrafts:{bench:{unit:'kg', rows:[{a:'5.', b:''}], notes}}});
async function setup(t) {
  const env = device(), writer = createStorage(env);
  const initial = await writer.open();
  t.after(() => writer.close());
  const {epoch} = initial;
  const base = draft('saved');
  await writer.saveDraft(base, null, {epoch});
  const reopen = async () => {
    const store = createStorage(env);
    t.after(() => store.close());
    return store.recoverPendingDraft(await store.open());
  };
  return {env, writer, epoch, base, reopen};
}

for (const committed of [false, true]) test('latest typing survives closure with earlier write ' +
  (committed ? 'committed before its callback' : 'still pending'), async t => {
  const {env, writer, epoch, base, reopen} = await setup(t);
  const first = draft('rep'), last = draft('reps felt good');
  writer.stageDraft(first, base, epoch);
  writer.startDraftWrite(first, base);
  writer.stageDraft(last, base, epoch);
  if (committed) await writer.saveDraft(first, base, {epoch});
  writer.close();
  const recovered = await reopen();
  assert.deepEqual(recovered.draft, last);
  assert.equal(pending(env).length, 0);
  assert.equal((await reopen()).revision, recovered.revision);
});

test('an old callback cannot clear newer typing, and the latest save removes its checkpoint', async t => {
  const {env, writer, epoch, base} = await setup(t);
  const first = draft('abc'), last = draft('abcd');
  writer.stageDraft(first, base, epoch);
  writer.startDraftWrite(first, base);
  writer.stageDraft(last, base, epoch);
  await writer.saveDraft(first, base, {epoch});
  writer.finishDraftWrite(first);
  assert.equal(pending(env).length, 1);
  writer.startDraftWrite(last, first);
  await writer.saveDraft(last, first, {epoch});
  writer.finishDraftWrite(last);
  assert.equal(pending(env).length, 0);
});
for (const action of ['discard', 'finish', 'restore', 'another edit', 'corrupt', 'expired']) {
  test('a checkpoint cannot override ' + action, async t => {
    const {env, writer, epoch, base, reopen} = await setup(t);
    writer.stageDraft(draft('pending'), base, epoch);
    if (action === 'discard') await writer.saveDraft(null, base, {epoch});
    if (action === 'finish') await writer.finishWorkout({...base,end:'2026-10-01T12:00:00Z'}, base, {epoch});
    if (action === 'restore') await writer.restore({version:1,data:clone(BASE_DEFAULTS),draft:base}, (await writer.load()).revision);
    if (action === 'another edit') await writer.saveDraft(draft('other window'), base, {epoch});
    const key = pending(env)[0];
    if (action === 'corrupt') env.localStorage[key] = 'invalid';
    if (action === 'expired') env.localStorage[key] = JSON.stringify({...JSON.parse(env.localStorage[key]), at:0});
    const current = await writer.load();
    assert.deepEqual(await reopen(), current);
    assert.equal(pending(env).length, 0);
  });
}
test('when a second tab opens during typing, leave the active writer alone', async t => {
  const {env, writer, epoch, base, reopen} = await setup(t);
  const held = [];
  env.navigator = {locks: {
    request(name, job) { held.push({name}); return job(); },
    async query() { return {held, pending:[]}; }
  }};
  writer.stageDraft(draft('pending'), base, epoch);
  assert.deepEqual((await reopen()).draft, base);
  assert.equal(pending(env).length, 1);
  writer.clearCheckpoint();
  assert.equal(pending(env).length, 0);
});
test('unavailable local storage does not prevent IndexedDB saves', async t => {
  const {env, writer, epoch, base, reopen} = await setup(t);
  const last = draft('working');
  Object.defineProperty(env, 'localStorage', { get() { throw Error('disabled'); } });
  writer.stageDraft(last, base, epoch);
  await writer.saveDraft(last, base, {epoch});
  assert.deepEqual((await reopen()).draft, last);
});

test('when quota blocks recovery, Retry keeps the checkpoint and confirmed Load saved data can bypass it', async t => {
  const {env, writer, base, epoch, reopen} = await setup(t);
  writer.stageDraft(draft('pending edit'), base, epoch);
  writer.close();
  const store = createStorage(env);
  t.after(() => store.close());
  const saved = await store.open();
  const {IDBObjectStore} = require('fake-indexeddb');
  const original = IDBObjectStore.prototype.put;
  try {
    IDBObjectStore.prototype.put = () => { throw new DOMException('Full', 'QuotaExceededError'); };
    await assert.rejects(store.recoverPendingDraft(saved), {code:'STORAGE'});
    assert.equal(pending(env).length, 1);
    assert.deepEqual(await store.recoverPendingDraft(saved, {discardPending:true}), saved);
    assert.equal(pending(env).length, 0);
  } finally {
    IDBObjectStore.prototype.put = original;
  }
  assert.deepEqual((await reopen()).draft, base);
});
