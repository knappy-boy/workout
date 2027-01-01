"""Test the embedded workflow offline using Python's standard library."""
import contextlib
import io
import json
import os
import time
import unittest
import urllib.error
import urllib.request
from datetime import datetime, timezone
from email.message import Message
from pathlib import Path
from textwrap import dedent
from unittest.mock import patch

workflow = Path(__file__).resolve().parents[1] / 'workflows' / 'collect-attendance.yml'
text = workflow.read_text()
code = compile(dedent(text.split("python3 - <<'PY'\n", 1)[1]).rsplit('\nPY', 1)[0], str(workflow), 'exec')
identity_url = 'https://test.actions.githubusercontent.com/token'
cutover = datetime(2027, 1, 1, 15, tzinfo=timezone.utc).timestamp()
target = 'https://liftlog-attendance-api.biltong.chatgpt.site/api/collect-hourly'


class CollectorTests(unittest.TestCase):
    def exercise(self, responses, *, minute=3, success=True, retries=0, pause=0):
        issued, sent, waits = [], [], []
        output = io.StringIO()
        clock = [cutover + minute * 60]

        def sleep(seconds):
            waits.append(seconds)
            clock[0] += seconds + pause

        def open_request(request, timeout):
            if request.full_url.startswith(identity_url + '?'):
                self.assertEqual(request.get_header('Authorization'), 'Bearer PRIVATE')
                issued.append(f'PRIVATE.{len(issued)}.test')
                payload = {'value': issued[-1]}
            else:
                self.assertEqual(request.full_url, target)
                self.assertEqual(request.data, b'{}')
                sent.append(request.get_header('Authorization'))
                self.assertEqual(sent[-1], 'Bearer ' + issued[-1])
                status = responses[len(sent) - 1]
                if status is None:
                    raise TimeoutError('PRIVATE')
                if status != 200:
                    headers = Message()
                    headers['Content-Type'] = 'application/json'
                    raise urllib.error.HTTPError(target, status, 'PRIVATE', headers,
                        io.BytesIO(b'{"error":"collection_failed","private":"PRIVATE"}'))
                payload = {'ok': True}
            result = io.BytesIO(json.dumps(payload).encode())
            result.status = 200
            return result

        env = {'ACTIONS_ID_TOKEN_REQUEST_URL': identity_url, 'ACTIONS_ID_TOKEN_REQUEST_TOKEN': 'PRIVATE'}
        with patch.dict(os.environ, env, clear=True), patch('urllib.request.build_opener') as mock, \
             patch.object(time, 'time', lambda: clock[0]), patch.object(time, 'sleep', sleep), \
             contextlib.redirect_stdout(output), contextlib.redirect_stderr(output):
            mock.return_value.open.side_effect = open_request
            if success:
                exec(code, {})
            else:
                with self.assertRaises(SystemExit) as exit_error:
                    exec(code, {})
                self.assertEqual(exit_error.exception.code, 1)
        self.assertEqual('Collection succeeded.' in output.getvalue(), success)
        self.assertNotIn('PRIVATE', output.getvalue())
        self.assertNotIn('runtime error', output.getvalue())
        self.assertEqual(waits, [75] * retries)
        self.assertEqual(len(sent), len(responses))
        self.assertEqual(len(issued), len(set(sent)))

    def test_success(self):
        self.exercise([200])

    def test_gateway_and_network_retry_with_new_identity(self):
        for failure in (502, 503, None):
            with self.subTest(status=failure):
                self.exercise([failure, 200], retries=1)

    def test_one_retry_only(self):
        self.exercise([502, 502], retries=1, success=False)

    def test_no_retry_for_auth_errors_or_rate_limits(self):
        for failure in (400, 401, 403, 429):
            with self.subTest(status=failure):
                self.exercise([failure], success=False)

    def test_no_late_retry_across_intervals(self):
        for minute in (-46, -31, -16, -1, 9, 19, 29, 39, 49, 59):
            with self.subTest(minute=minute):
                self.exercise([502], minute=minute, success=False)

    def test_slots_switch_after_the_final_quarter_hour(self):
        self.exercise([502, 200], minute=-7, retries=1)
        self.exercise([502], minute=8, success=False)

    def test_delayed_wake_does_not_start_a_late_retry(self):
        self.exercise([502], minute=7, retries=1, pause=55, success=False)

    def test_both_checks_in_each_ten_minute_window(self):
        import re
        crons = re.findall(r"^    - cron: '([0-9,]+) [*] [*] [*] [*]'", text, re.MULTILINE)
        minutes = sorted(int(n) for cron in crons for n in cron.split(','))
        self.assertEqual(minutes, list(range(3, 60, 5)))
        for minute in minutes:
            with self.subTest(minute=minute):
                if minute % 10 == 3:
                    self.exercise([502, 200], minute=minute, retries=1)
                else:
                    self.exercise([502], minute=minute, success=False)


if __name__ == '__main__':
    unittest.main()
