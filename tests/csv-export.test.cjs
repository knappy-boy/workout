const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const app = fs.readFileSync(require.resolve('../app.js'), 'utf8');

function parseCSV(text) {
  const rows = [];
  let row = [], value = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '"') {
      if (quoted && text[i + 1] === '"') { value += '"'; i++; }
      else quoted = !quoted;
    } else if (!quoted && char === ',') {
      row.push(value); value = '';
    } else if (!quoted && char === '\r' && text[i + 1] === '\n') {
      row.push(value); rows.push(row); row = []; value = ''; i++;
    } else value += char;
  }
  row.push(value); rows.push(row);
  return rows;
}

function run(db) {
  const before = JSON.stringify(db);
  const context = vm.createContext({DB: db, LiftLogDates: require('../dates.js'), LiftLogExerciseLoad: require('../exercise-load.js')});
  const start = app.indexOf('function csvCell(');
  vm.runInContext(app.slice(start, app.indexOf('$("#btnExportCSV").addEventListener', start)), context);
  const text = context.exportCSV(), rows = parseCSV(text);
  assert.equal(JSON.stringify(db), before, 'exports must not edit saved data');
  function table(name) {
    const index = rows.findIndex(row => row[0] === name), headers = rows[index], body = [];
    for (let i = index + 1; i < rows.length && !(rows[i].length === 1 && rows[i][0] === ''); i++) {
      body.push(Object.fromEntries(headers.map((header, column) => [header, rows[i][column]])));
    }
    return body;
  }
  return {rows, text, sets: table('Date'), workouts: table('Workout ID'), routines: table('Routine group')};
}

const session = overrides => ({
  id: 'one', templateId: 'push', templateName: 'Push',
  start: '2026-10-01T10:00Z', end: '2026-10-01T10:45:30Z',
  order: ['lift'], entries: {lift: [{w: 0, r: 8}]}, ...overrides
});
const database = sessions => ({
  user: {useLbs: true},
  exercises: {
    lift: {name: 'Press', type: 'strength', muscle: 'Chest', equip: 'barbell'},
    run: {name: 'Run', type: 'cardio'}
  },
  templates: {push: {name: 'Renamed push'}}, sessions,
  bodyweight: [{date: '2026-10-01', kg: 80}]
});

test('CSV keeps first15 columns and kg/zero values, adding metadata and missing-order entries', () => {
  const data = database([session({entries: {lift: [{w: 0, r: 8}], run: [{time: 5, dist: 0}]}})]);
  const result = run(data);
  assert.equal(result.rows[0][14], 'Estimated load (kg)');
  assert.equal(result.rows[0][15], 'Workout ID');
  assert.equal(result.sets.length, 2);
  assert.equal(result.sets[0]['Weight (kg)'], '0');
  assert.equal(result.sets[0]['Workout start'], data.sessions[0].start);
  assert.equal(result.sets[0]['Workout duration (minutes)'], '45.5');
  assert.equal(result.sets[0]['Muscle group'], 'Chest');
  assert.equal(result.sets[0].Equipment, 'barbell');
  assert.equal(result.workouts[0]['Completed sets'], '2');
  assert.equal(result.workouts[0]['Total strength reps'], '8');
  assert.deepEqual(result.rows.at(-1), ['2026-10-01', '80']);
});

test('volume uses effective snapshots by mode and never assistance kilograms as lifted volume', () => {
  const result = run(database([session({entries: {lift: [
    {w: 10, r: 5},
    {w: 0, r: 10, loadType: 'bodyweight', bodyweightKg: 80},
    {w: 20, r: 5, loadType: 'assisted', bodyweightKg: 80},
    {w: 10, r: 4, loadType: 'weighted', bodyweightKg: 80},
    {w: 999, r: 99, completed: false}
  ]}})]));
  const workout = result.workouts[0];
  assert.equal(workout['Completed sets'], '4');
  assert.equal(workout['Total strength reps'], '24');
  assert.equal(workout['External volume (kg reps)'], '50');
  assert.equal(workout['Estimated assisted volume (kg reps)'], '300');
  assert.equal(workout['Estimated snapshot volume (kg reps)'], '1460');
  assert.equal(workout['Total volume (kg reps, includes estimates)'], '1510');
});

test('missing loads stay blank, recorded zero stays zero, and absent modes total zero', () => {
  const result = run(database([
    session({entries: {lift: [{r: 8}, {w: 20, r: 5, loadType: 'assisted'}]}}),
    session({id: 'zero'})
  ]));
  const workout = result.workouts[0];
  assert.equal(workout['External volume (kg reps)'], '');
  assert.equal(workout['Estimated assisted volume (kg reps)'], '');
  assert.equal(workout['Total volume (kg reps, includes estimates)'], '');
  assert.equal(workout['Strength sets missing volume load'], '2');
  assert.equal(result.workouts[1]['Total volume (kg reps, includes estimates)'], '0');
});

test('routine IDs survive renames; duration means use only raw measured intervals', () => {
  const result = run(database([
    session({templateName: 'Old', end: '2026-10-01T10:00:00.060Z'}),
    session({id: 'two', templateName: 'New', start: '2026-10-02T10:00Z', end: '2026-10-02T10:00:00.480Z'}),
    session({id: 'missing', end: null}),
    session({id: 'legacy', templateId: null, templateName: 'New'}),
    session({id: 'free', templateId: null, templateName: 'Freestyle'})
  ]));
  const group = result.routines.find(row => row['Routine group'] === 'id:push');
  assert.equal(group.Workouts, '3');
  assert.equal(group['Workouts with measured duration'], '2');
  assert.equal(group['Average workout duration (minutes)'], '0');
  assert.equal(result.routines.length, 3);
});

test('durations reject invalid/date-only intervals and support minute, offset, local and zero times', () => {
  const intervals = [
    {start: '2026-10-01', end: '2026-10-02'},
    {end: null},
    {start: '2026-02-30T10:00Z', end: '2026-03-02T11:00Z'},
    {end: '2026-10-01T09:00Z'},
    {start: '2026-10-01T11:00+01:00', end: '2026-10-01T10:00Z'},
    {start: '2026-10-01T10:00', end: '2026-10-01T10:01:30'}
  ];
  const result = run(database(intervals.map((interval, i) => session({id: String(i), ...interval}))));
  assert.deepEqual(result.workouts.map(row => row['Workout duration (minutes)']), ['', '', '', '', '0', '1.5']);
});

test('formula text, leading whitespace, Unicode, quotes and newlines remain safe CSV data', () => {
  const data = database([session({templateName: ' \t=SUM(1,2)\n"💪"'})]);
  data.exercises.lift.equip = '@東京';
  const result = run(data);
  assert.equal(result.sets[0].Routine, "' \t=SUM(1,2)\n\"💪\"");
  assert.equal(result.sets[0].Equipment, "'@東京");
  assert.equal(result.workouts[0].Routine, result.sets[0].Routine);
  assert.doesNotMatch(result.text, /undefined|NaN|Infinity/);
});

test('derived volumes avoid binary floating noise while raw decimal kilograms remain exact', () => {
  const result = run(database([session({entries: {lift: [
    {w: 12.3456, r: 5, loadType: 'weighted', bodyweightKg: 80},
    {w: 20, r: 7, loadType: 'assisted', bodyweightKg: 80}
  ]}})]));
  assert.equal(result.sets[0]['Weight (kg)'], '12.3456');
  assert.equal(result.workouts[0]['Total volume (kg reps, includes estimates)'], '881.728');
});

test('deleted cardio definitions retain their saved type without inventing a load or distance unit', () => {
  const result = run(database([session({order: [], entries: {deleted: [{
    type: 'cardio', time: 5, dist: 0, loadType: 'weighted', bodyweightKg: 80, bodyweightDate: '2026-10-01'
  }]}})]));
  const set = result.sets[0];
  assert.equal(set['Exercise type'], 'cardio');
  for (const field of ['Distance unit', 'Load type', 'Bodyweight snapshot (kg)', 'Bodyweight snapshot date', 'Estimated load (kg)', 'Set volume (kg reps)']) {
    assert.equal(set[field], '', field);
  }
  assert.equal(result.workouts[0]['Completed sets'], '1');
  assert.equal(result.workouts[0]['Total strength reps'], '0');
});
