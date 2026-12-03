"""Offline tests for the automated isolated 888 QA runner."""

import asyncio
import importlib.util
import sys
import tempfile
import unittest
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
