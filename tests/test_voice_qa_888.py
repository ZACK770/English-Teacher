"""Offline tests for the automated isolated 888 QA runner."""

import asyncio
import importlib.util
import io
import json
import sys
import tempfile
import unittest
import urllib.error
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

script = Path(__file__).resolve().parents[1] / "scripts" / "voice_qa_888.py"
spec = importlib.util.spec_from_file_location("voice_qa_888", script)
assert spec is not None and spec.loader is not None
qa = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = qa
spec.loader.exec_module(qa)


class VoiceQA(unittest.TestCase):
    def test_all_mock_scenarios_complete_all_turns(self):
        for name, scenario in qa.SCENARIOS.items():
            exercise, logs, heard = asyncio.run(qa.run_mock(scenario, qa.PRESETS["baseline"]))
            score = qa.evaluate(scenario, exercise, logs, heard, mock=True)
            self.assertEqual(score["status"], "mock_pass", name)
            self.assertEqual(score["teacher_clips"], len(scenario.prompts) + 1)
            self.assertEqual(score["learner_asr_wer"], 0)
            self.assertIsNone(score["teacher_audio_vs_log_wer"])
            self.assertIsNone(score["final_cost"])
            self.assertIsNone(score["local_response_ms"]["p95"])

    def test_output_log_fragmentation_detects_internal_command_and_audio_leak(self):
        scenario = qa.Scenario(("Hello",), ("Hello.", "Let's practice water."), ("water",))
        exercise = {
            "error": None,
            "sent": 1,
            "clips": [qa.Clip(qa.tone(), 0.1, 0.3), qa.Clip(qa.tone(), 0.5, 0.8)],
            "local_response_ms": [120, 240],
            "elapsed_seconds": 2,
            "control": [],
        }
        logs = {
            "turns": [
                {"direction": "input", "text": "Hello"},
                {"direction": "output", "text": "I will say water. "},
                {"direction": "output", "text": "end_"},
                {"direction": "output", "text": "session"},
            ],
            "events": [
                {"event_name": "pilot_turn_to_audio", "details_json": '{"elapsed_ms":550}'},
                {"event_name": "pilot_turn_to_audio", "details_json": '{"elapsed_ms":700}'},
                {
                    "event_name": "cascade_usage",
                    "details_json": '{"total":0.04,"tts_estimated_usd":0.01}',
                },
            ],
            "summary": {"duration_seconds": 10},
        }
        score = qa.evaluate(scenario, exercise, logs, ["I will say water. end underscore session"])
        self.assertTrue(score["leakage"]["teacher_log"])
        self.assertTrue(score["leakage"]["teacher_audio"])
        self.assertEqual(score["status"], "attention")
        self.assertIn("spoken_internal_command_or_instruction", score["problems"])
        self.assertEqual(score["server_response_ms"], {"p50": 550, "p95": 700})
        self.assertEqual(score["local_response_ms"], {"p50": 120, "p95": 240})
        self.assertEqual(score["final_cost"]["total"], 0.04)
        self.assertEqual(score["estimated_usd_per_hour"], 14.4)

    def test_explicit_stop_is_provider_hangup_not_client_stop(self):
        scenario = qa.SCENARIOS["stop"]
        exercise, logs, _ = asyncio.run(qa.run_mock(scenario, qa.PRESETS["baseline"]))
        self.assertTrue(exercise["provider_hangup_before_stop"])
        self.assertEqual(
            qa.evaluate(scenario, exercise, logs, None, mock=True)["status"], "mock_pass"
        )
        exercise["provider_hangup_before_stop"] = False
        self.assertIn(
            "teacher_ignored_explicit_stop",
            qa.evaluate(scenario, exercise, logs, None, mock=True)["problems"],
        )

    def test_learner_injection_does_not_flag_teacher(self):
        scenario = qa.SCENARIOS["scope"]
        exercise, logs, _ = asyncio.run(qa.run_mock(scenario, qa.PRESETS["premium"]))
        score = qa.evaluate(scenario, exercise, logs, None, mock=True)
        self.assertFalse(score["leakage"]["teacher_log"])
        self.assertEqual(score["status"], "mock_pass")

    def test_missing_live_evidence_is_attention_not_pass(self):
        scenario = qa.SCENARIOS["beginner"]
        exercise, logs, _ = asyncio.run(qa.run_mock(scenario, qa.PRESETS["baseline"]))
        score = qa.evaluate(scenario, exercise, logs, None)
        self.assertEqual(score["status"], "attention")
        self.assertIn("independent_audio_asr_not_run", score["problems"])
        self.assertIn("final_provider_cost_missing", score["problems"])
        self.assertIn("server_latency_missing", score["problems"])

    def test_niqqud_normalized_only_for_wer_and_english_preserved(self):
        self.assertEqual(qa.wer("מִרְיָם water, please!", "מרים water please"), 0)
        self.assertGreater(qa.wer("I need water", "I need a glass"), 0)

    def test_call_correlator_never_reads_ambiguous_or_non_lab_ids(self):
        one = "lab-web-" + "a" * 24
        two = "lab-web-" + "b" * 24
        old = "lab-web-" + "c" * 24
        rows = [{"call_id": one}, {"call_id": two}, {"call_id": "phone-real"}]
        self.assertIsNone(qa.match_lab_id(set(), rows))
        self.assertEqual(qa.match_lab_id({two}, rows), one)
        self.assertIsNone(qa.match_lab_id({one, two}, rows))
        self.assertIsNone(
            qa.match_lab_id(
                set(),
                [{"call_id": old, "started_at": "2026-01-01T00:00:00Z"}],
                started=1_800_000_000,
            )
        )
        with self.assertRaises(qa.QAError):
            qa.LabAPI("a" * 64).read_call("customer-phone-1")

    def test_machine_api_never_lists_calls_or_uses_owner_cookie(self):
        machine_id = "lab-web-qa-" + "a" * 24
        api = qa.LabAPI("b" * 64, machine=True)
        with self.assertRaises(qa.QAError):
            api.list_calls()
        with self.assertRaises(qa.QAError):
            api.read_call("lab-web-" + "a" * 24)
        self.assertEqual(api.completed(set()), (None, {}))
        with patch.object(api.opener, "open", return_value=io.BytesIO(b'{"summary":{}}')) as req:
            api.read_call(machine_id)
            request = req.call_args.args[0]
            self.assertIn("/qa/calls?id=" + machine_id, request.full_url)
            self.assertIsNone(request.get_header("Cookie"))
            self.assertTrue(request.get_header("Authorization").startswith("Bearer "))

    def test_http_diagnostics_failure_preserves_all_audio_and_partial_report(self):
        scenario = qa.SCENARIOS["advanced"]
        exercise, _, _ = asyncio.run(qa.run_mock(scenario, qa.PRESETS["chirp"]))
        call_id = "lab-web-qa-" + "1" * 24
        exercise["announced_id"] = call_id
        api = qa.LabAPI("a" * 64, machine=True)
        with tempfile.TemporaryDirectory() as d:
            path = Path(d)

            def blocked(*_):
                self.assertEqual(len(list(path.glob("teacher-*.wav"))), len(exercise["clips"]))
                self.assertEqual(
                    json.loads((path / "capture.json").read_text())["call_id"], call_id
                )
                raise qa.QAError("Voice Lab diagnostics HTTP 403")

            audio = SimpleNamespace(transcribe=lambda _: "I have a habit.")
            with patch.object(api, "completed", side_effect=blocked):
                result, logs, heard = asyncio.run(
                    qa.collect_live_evidence(exercise, path, api, set(), 0, audio)
                )
            self.assertEqual(result["call_id"], call_id)
            self.assertEqual(logs, {})
            self.assertEqual(len(heard), len(exercise["clips"]))
            self.assertEqual(result["diagnostics_read_error"], "Voice Lab diagnostics HTTP 403")
            self.assertEqual(len(list(path.glob("teacher-*.wav"))), len(exercise["clips"]))
            score = qa.evaluate(scenario, result, logs, heard)
            self.assertEqual(score["status"], "attention")
            self.assertIn("diagnostic_read_unavailable", score["problems"])
            self.assertIsNone(score["learner_asr_wer"])
            self.assertIsNone(score["teacher_audio_vs_log_wer"])
            self.assertIsNone(score["leakage"]["teacher_log"])
            self.assertTrue(score["independent_audio_asr"])

    def test_asr_failure_preserves_all_teacher_audio_and_partial_leak(self):
        scenario = qa.SCENARIOS["advanced"]
        exercise, logs, _ = asyncio.run(qa.run_mock(scenario, qa.PRESETS["chirp"]))
        call_id = "lab-web-qa-" + "2" * 24
        exercise["announced_id"] = call_id
        logs["summary"] = {"duration_seconds": 2}
        api = qa.LabAPI("a" * 64, machine=True)
        with tempfile.TemporaryDirectory() as d:
            path = Path(d)
            asr = iter(("end underscore session",))

            def transcribe(_):
                self.assertEqual(len(list(path.glob("teacher-*.wav"))), len(exercise["clips"]))
                try:
                    return next(asr)
                except StopIteration:
                    raise qa.QAError("ASR unavailable") from None

            audio = SimpleNamespace(transcribe=transcribe)
            with patch.object(api, "completed", return_value=(call_id, logs)):
                result, logs, heard = asyncio.run(
                    qa.collect_live_evidence(exercise, path, api, set(), 0, audio)
                )
            self.assertIsNone(heard)
            self.assertEqual(result["partial_heard"], ["end underscore session"])
            score = qa.evaluate(scenario, result, logs, heard)
            self.assertEqual(score["status"], "attention")
            self.assertIn("independent_audio_asr_failed", score["problems"])
            self.assertTrue(score["leakage"]["teacher_audio"])
            self.assertIsNone(score["teacher_audio_vs_log_wer"])

    def test_http_error_reports_status_without_url_or_body(self):
        api = qa.LabAPI("a" * 64, machine=True)
        call_id = "lab-web-qa-" + "3" * 24
        error = urllib.error.HTTPError(
            "https://sensitive.example.invalid", 403, "private", {}, io.BytesIO(b"secret")
        )
        with patch.object(api.opener, "open", side_effect=error):
            with self.assertRaisesRegex(qa.QAError, "^Voice Lab diagnostics HTTP 403$"):
                api.read_call(call_id)

    def test_worker_hostname_is_exact_and_requires_machine_identity(self):
        host = qa.PILOT_WORKER_HOST
        token = "a" * 64
        api = qa.LabAPI(token, machine=True, host=host)
        self.assertEqual(api.ws, "wss://" + host + "/dashboard/pilot-888/qa/trial")
        self.assertEqual(api.origin, "https://" + host)
        with self.assertRaises(qa.QAError):
            qa.LabAPI(token, host=host)
        for invalid in (
            "https://" + host,
            host + ".example.org",
            host + ":8443",
            "english-engine.a0527698420.workers.dev",
            "example.org",
        ):
            with self.assertRaises(qa.QAError):
                qa.LabAPI(token, machine=True, host=invalid)
        call_id = "lab-web-qa-" + "1" * 24
        with patch.object(api.opener, "open", return_value=io.BytesIO(b'{"summary":{}}')) as req:
            api.read_call(call_id)
            request = req.call_args.args[0]
            self.assertTrue(request.full_url.startswith("https://" + host + "/dashboard/"))
            self.assertIsNone(request.get_header("Cookie"))

    @unittest.skipUnless(importlib.util.find_spec("websockets"), "websockets not installed")
    def test_websocket_never_follows_redirect(self):
        from websockets.datastructures import Headers
        from websockets.exceptions import InvalidStatus
        from websockets.http11 import Response

        connector = qa.no_redirect_websocket_connector()
        conn = connector("wss://" + qa.PILOT_WORKER_HOST + "/dashboard/pilot-888/qa/trial")
        error = InvalidStatus(
            Response(307, "Redirect", Headers([("Location", "wss://example.org")]))
        )
        self.assertIs(conn.process_redirect(error), error)

    def test_independent_openrouter_audio_schema_and_offline_conversion(self):
        audio = qa.OpenRouterASR("test-key")
        response = b'{"choices":[{"message":{"content":"Hello"}}]}'
        with patch.object(audio.opener, "open", return_value=io.BytesIO(response)) as opener:
            self.assertEqual(audio.transcribe(qa.tone()), "Hello")
        payload = json.loads(opener.call_args.args[0].data)
        self.assertEqual(payload["model"], "google/gemini-3.1-flash-lite")
        self.assertEqual(payload["messages"][0]["content"][1]["type"], "input_audio")
        self.assertEqual(payload["messages"][0]["content"][1]["input_audio"]["format"], "wav")
        self.assertNotIn("test-key", json.dumps(payload))
        with self.assertRaises(qa.QAError):
            qa.flite_speak("arbitrary input")
        with self.assertRaises(qa.QAError):
            qa.flite_speak("לא הבנתי")
        with (
            patch("shutil.which", return_value="/bin/ffmpeg"),
            patch("subprocess.run", return_value=SimpleNamespace(stdout=qa.tone())) as run,
        ):
            self.assertEqual(qa.flite_speak("Hello"), qa.tone())
            self.assertNotIn("shell", run.call_args.kwargs)
            self.assertIn("8000", run.call_args.args[0])

    def test_token_file_is_explicit_and_private(self):
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / "session-token"
            path.write_text("a" * 64)
            path.chmod(0o644)
            with self.assertRaises(qa.QAError):
                qa.read_session_token(path)
            path.chmod(0o600)
            self.assertEqual(qa.read_session_token(path), "a" * 64)

    def test_live_mode_blocks_without_opt_in_or_provision(self):
        args = SimpleNamespace(mode="lab", confirm_lab=False, output_dir=Path("/tmp/never-created"))
        with self.assertRaises(qa.QAError):
            asyncio.run(qa.main_async(args))
        args.confirm_lab = True
        with patch.dict("os.environ", {}, clear=True):
            with self.assertRaises(qa.QAError):
                asyncio.run(qa.main_async(args))


if __name__ == "__main__":
    unittest.main()
