"""No-network regressions for original-voice synthesis and full completion."""
import asyncio
from contextlib import contextmanager
import importlib.util
import io
import json
import pathlib
import tempfile
import types
import unittest
from unittest.mock import patch

import aiohttp
from edge_tts.exceptions import NoAudioReceived

ROOT = pathlib.Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("ai_tts", ROOT / "scripts" / "speak-ai.py")
tts = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(tts)
RECORDING = (ROOT / "public" / "audio" / "greeting-01.mp3").read_bytes()


class FakeProvider:
    def __init__(self, scenarios):
        self.scenarios = iter(scenarios)
        self.calls = []
        self.delays = []
        self.turn = None

    @contextmanager
    def completion(self):
        self.turn = tts.TurnObservation()
        yield self.turn

    def factory(self, text, voice, **options):
        self.calls.append((text, voice, options))
        scenario = next(self.scenarios)
        observation = self.turn

        async def stream():
            if isinstance(scenario, Exception):
                raise scenario
            if scenario.get("hang"):
                await asyncio.sleep(10)
            yield {"type": "audio", "data": scenario.get("audio", RECORDING)}
            yield {"type": options["boundary"], "text": scenario.get("text", text), "offset":scenario.get("offset",0), "duration":scenario.get("duration",0)}
            observation.complete = scenario.get("complete", True)

        return types.SimpleNamespace(stream=stream)

    async def sleep(self, delay):
        self.delays.append(delay)


class SynthesisTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.directory = tempfile.TemporaryDirectory(prefix="ong-ba-tts-")
        self.addCleanup(self.directory.cleanup)
        self.destination = pathlib.Path(self.directory.name) / "speech.mp3"

    async def run_provider(self, provider, text="Ông mời con uống trà.", **options):
        return await tts.generate(
            text, self.destination, communicate_factory=provider.factory,
            completion_factory=provider.completion, sleep=provider.sleep,
            jitter=lambda delay: delay, **options,
        )

    async def test_default_word_boundary_preserves_original_voice_and_words(self):
        provider = FakeProvider([{}])
        result = await self.run_provider(provider)
        self.assertTrue(result["completed"])
        self.assertEqual(result["boundary"], "WordBoundary")
        self.assertEqual(result["durationMs"], tts.validate_mp3(self.destination))
        self.assertEqual(provider.calls[0], (
            "Ông mời con uống trà.", "vi-VN-NamMinhNeural",
            {"rate": "-10%", "pitch": "-12Hz", "boundary": "WordBoundary", "connect_timeout": 4, "receive_timeout": 10},
        ))

    async def test_transient_failover_changes_only_metadata_mode(self):
        provider = FakeProvider([NoAudioReceived("empty"), ConnectionResetError(), {}])
        result = await self.run_provider(provider)
        self.assertEqual(result["attempts"], 3)
        self.assertEqual([call[2]["boundary"] for call in provider.calls], list(tts.BOUNDARIES))
        self.assertEqual({(call[0], call[1], call[2]["rate"], call[2]["pitch"]) for call in provider.calls}, {("Ông mời con uống trà.", tts.VOICE, "-10%", "-12Hz")})
        self.assertEqual(provider.delays, [0.4, 1.0])

    async def test_valid_early_frames_without_turn_end_are_never_published(self):
        provider = FakeProvider([{"complete": False}] * 3)
        with self.assertRaises(tts.IncompleteAudioError):
            await self.run_provider(provider)
        self.assertFalse(self.destination.exists())
        self.assertEqual(list(self.destination.parent.iterdir()), [])

    async def test_turn_end_without_all_spoken_words_is_rejected(self):
        provider = FakeProvider([{"text": "Ông mời"}] * 3)
        with self.assertRaises(tts.IncompleteAudioError):
            await self.run_provider(provider)
        self.assertEqual(list(self.destination.parent.iterdir()), [])

    async def test_valid_frame_prefix_shorter_than_last_word_time_is_rejected(self):
        provider = FakeProvider([{"duration": 100_000_000}] * 3)
        with self.assertRaises(tts.IncompleteAudioError):
            await self.run_provider(provider)
        self.assertEqual(list(self.destination.parent.iterdir()), [])

    async def test_invalid_or_truncated_mp3_is_deleted_before_retry(self):
        provider = FakeProvider([{"audio": RECORDING[:-2]}, {}])
        result = await self.run_provider(provider)
        self.assertEqual(result["attempts"], 2)
        self.assertEqual(self.destination.read_bytes(), RECORDING)

    async def test_auth_and_quota_failures_are_not_retried_by_our_layer(self):
        for status in (400, 401, 403, 404, 429):
            with self.subTest(status=status):
                provider = FakeProvider([aiohttp.ClientResponseError(None, (), status=status)])
                with self.assertRaises(aiohttp.ClientResponseError):
                    await self.run_provider(provider)
                self.assertEqual(len(provider.calls), 1)
                self.assertFalse(self.destination.exists())

    async def test_server_5xx_can_retry_with_same_profile(self):
        provider = FakeProvider([aiohttp.ClientResponseError(None, (), status=503), {}])
        self.assertEqual((await self.run_provider(provider))["attempts"], 2)

    async def test_shared_deadline_cancels_network_and_cleans_partial_file(self):
        provider = FakeProvider([{"hang": True}])
        with self.assertRaises(asyncio.TimeoutError):
            await self.run_provider(provider, deadline=0.02)
        self.assertEqual(len(provider.calls), 1)
        self.assertEqual(list(self.destination.parent.iterdir()), [])

    async def test_external_cancellation_also_cleans_file(self):
        provider = FakeProvider([{"hang": True}])
        operation = asyncio.create_task(self.run_provider(provider))
        await asyncio.sleep(0)
        operation.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await operation
        self.assertEqual(list(self.destination.parent.iterdir()), [])

    async def test_cli_failure_reports_only_safe_code_and_attempt_count(self):
        error = NoAudioReceived("Provider diagnostic must never appear in output")
        error.tts_attempts = 3
        stream = types.SimpleNamespace(buffer=io.BytesIO("Ông mời con uống trà.".encode("utf-8")))
        stdout, stderr = io.StringIO(), io.StringIO()
        with patch.object(tts.sys, "argv", ["speak-ai.py", str(self.destination)]), patch.object(tts.sys, "stdin", stream), patch.object(tts.sys,"stdout",stdout), patch.object(tts.sys,"stderr",stderr), patch.object(tts, "generate", side_effect=error):
            self.assertEqual(await tts.main(),1)
        self.assertEqual(json.loads(stdout.getvalue()), {"completed":False,"attempts":3,"errorCode":"NO_AUDIO"})
        self.assertNotIn("Provider diagnostic",stdout.getvalue()+stderr.getvalue())

    async def test_turn_end_observer_uses_protocol_header_and_restores_sdk(self):
        messages = iter([
            aiohttp.WSMessage(aiohttp.WSMsgType.TEXT, "Path:turn.start\r\n\r\n{}", ""),
            aiohttp.WSMessage(aiohttp.WSMsgType.TEXT, "Path:audio.metadata\r\n\r\n{}", ""),
            aiohttp.WSMessage(aiohttp.WSMsgType.TEXT, "Path:turn.end\r\n\r\n{}", ""),
        ])

        async def receive(socket):
            return next(messages)

        with patch.object(aiohttp.ClientWebSocketResponse, "receive", receive):
            with tts.observe_turn_end() as turn:
                wrapped = aiohttp.ClientWebSocketResponse.receive
                await wrapped(None)
                await wrapped(None)
                self.assertFalse(turn.complete)
                await wrapped(None)
                self.assertTrue(turn.complete)
            self.assertIs(aiohttp.ClientWebSocketResponse.receive, receive)


if __name__ == "__main__":
    unittest.main()
