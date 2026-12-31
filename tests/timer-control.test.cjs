const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require.resolve('../app.js'), 'utf8');
const html = fs.readFileSync(require.resolve('../index.html'), 'utf8');

test('one native timer button contains the clock and elapsed time, with Finish separate', () => {
  const timer = html.match(/<button id="btnToggleTimer"[^>]*>[\s\S]*?<\/button>/)?.[0];
  assert.ok(timer);
  for (const attr of ['type="button"', 'aria-label="Hide workout timer"', 'aria-expanded="true"',
    'aria-controls="timerDisplay"', 'aria-describedby="timerDisplay"']) assert.ok(timer.includes(attr));
  assert.match(timer, /<svg [^>]*aria-hidden="true"/);
  assert.match(timer, /id="timerDisplay"[^>]*role="timer"/);
  assert.match(timer, /id="workoutTimer">00:00/);
  assert.doesNotMatch(timer, /btnFinishWorkout/);
  assert.doesNotMatch(source, /\$\("#timerCard"\)\.addEventListener/);
});

test('hiding the timer updates its accessible state and keeps elapsed time running', () => {
  const attrs = {};
  const button = {
    addEventListener(event, callback) { assert.equal(event, 'click'); this.activate = () => callback({currentTarget: this}); },
    classList: {toggle(name, active) { this[name] = active; }},
    setAttribute(name, value) { attrs[name] = value; },
    removeAttribute(name) { delete attrs[name]; }
  };
  const display = {id: 'timerDisplay', hidden: false}, time = {};
  const nodes = {'#btnToggleTimer': button, '#timerDisplay': display, '#workoutTimer': time};
  const section = (from, to) => source.slice(source.indexOf(from), source.indexOf(to, source.indexOf(from)));
  const start = Date.parse('2026-01-02T12:00:00Z');
  let tick, elapsed = 0;
  class Clock extends Date { static now() { return start + elapsed; } }
  vm.runInNewContext(section('function startTimer()', 'function stopTimer()') +
      section('$("#btnToggleTimer").addEventListener', '// Library subviews') + '\nstartTimer();', {
    $: s => nodes[s], WORKOUT_TIMER: null, ACTIVE_SESSION: {start}, Date: Clock,
    setInterval(callback) { tick = callback; return 1; }
  });
  assert.equal(time.textContent, '00:00');
  button.activate();
  assert.equal(display.hidden, true);
  assert.equal(button.classList['timer-hidden'], true);
  assert.deepEqual(attrs, {'aria-expanded': 'false', 'aria-label': 'Show workout timer'});
  elapsed = 3705000;
  tick();
  button.activate();
  assert.equal(display.hidden, false);
  assert.equal(button.classList['timer-hidden'], false);
  assert.deepEqual(attrs, {'aria-expanded': 'true', 'aria-label': 'Hide workout timer', 'aria-describedby': display.id});
  assert.equal(time.textContent, '61:45');
});
