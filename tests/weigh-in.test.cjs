const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const app = fs.readFileSync(require.resolve('../app.js'), 'utf8');
const source = app.slice(app.indexOf('function clearBodyweightError('), app.indexOf('// Bodyweight period tabs'));

for (const useLbs of [true, false]) {
  const unit = useLbs ? 'lbs' : 'kg';
  test('invalid weigh-ins never reach the save queue and a correction works in ' + unit, () => {
    const DB = { user: {useLbs}, bodyweight: [] };
    const button = {addEventListener(name, listener) { this[name] = listener; }};
    const input = {...button, setAttribute(key, value) { this[key] = value; },
      removeAttribute(key) { delete this[key]; }, focus() { this.focused = true; }};
    const error = {hidden: true};
    const controls = {'#bwInput': input, '#bwInputError': error, '#btnLogBW': button};
    let writes = 0;
    vm.runInNewContext(source, {DB, $: key => controls[key], LiftLogDates: require('../dates.js'),
      LBS_TO_KG: .453592, getWeightUnit: () => unit, saveDB() { writes++; },
      drawBodyweightChart() {}, renderBodyweightEntries() {}});
    for (const bad of ['', '0', '-70', '72foo', 'NaN', '1e999']) {
      input.value = bad;
      button.click();
      assert.equal(error.hidden, false);
      assert.match(error.textContent, new RegExp(unit));
      assert.equal(input['aria-invalid'], 'true');
      assert.equal(input.focused, true);
      assert.equal(writes, 0);
      assert.deepEqual(DB.bodyweight, []);
    }
    input.value = '74.25';
    input.input();
    assert.equal(error.hidden, true);
    assert.equal(input['aria-invalid'], undefined);
    button.click();
    assert.equal(writes, 1);
    assert.equal(DB.bodyweight[0].kg, 74.25 * (useLbs ? .453592 : 1));
    assert.equal(input.value, '');
  });
}
