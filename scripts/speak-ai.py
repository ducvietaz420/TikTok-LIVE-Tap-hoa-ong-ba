"""Read short UTF-8 text from stdin and create complete, original-voice audio.

Requires: python -m pip install edge-tts
Uses only NamMinhNeural at the rate and pitch of the 38 bundled recordings.
"""
import asyncio
from contextlib import contextmanager
import importlib.util
import json
import pathlib
import random
import sys
import unicodedata

import aiohttp
import edge_tts
from edge_tts.exceptions import NoAudioReceived

VOICE = "vi-VN-NamMinhNeural"
RATE = "-10%"
PITCH = "-12Hz"
BOUNDARIES = ("WordBoundary", "SentenceBoundary", "WordBoundary")
DEADLINE_SECONDS = 24
_mp3_validator = None


class IncompleteAudioError(Exception):
    """The server did not complete the requested utterance."""


class TurnObservation:
    def __init__(self):
        self.complete = False


@contextmanager
def observe_turn_end():
    """Observe the SDK transport without replacing or copying its implementation.

    This helper runs one utterance per child process. Its process-local wrapper
    is restored even on cancellation; it never affects another application's SDK.
    The SDK otherwise accepts valid early MP3 frames after an abnormal close.
    """
    original = aiohttp.ClientWebSocketResponse.receive
    observation = TurnObservation()

    async def receive(socket, *args, **kwargs):
        message = await original(socket, *args, **kwargs)
        if message.type == aiohttp.WSMsgType.TEXT:
            header = message.data.partition("\r\n\r\n")[0]
            paths = {line.strip() for line in header.splitlines()}
            if "Path:turn.start" in paths:
                observation.complete = False
            if "Path:turn.end" in paths:
                observation.complete = True
        return message

    aiohttp.ClientWebSocketResponse.receive = receive
    try:
        yield observation
    finally:
        aiohttp.ClientWebSocketResponse.receive = original


def validate_mp3(filename):
    global _mp3_validator
    if _mp3_validator is None:
        spec = importlib.util.spec_from_file_location(
            "voice_manifest", pathlib.Path(__file__).with_name("generate-voice.py")
        )
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        _mp3_validator = module.mp3_duration_ms
    return _mp3_validator(filename)


def normalized_words(text):
    return "".join(
        character for character in unicodedata.normalize("NFC", text).casefold()
        if character.isalnum()
    )


def retryable(error):
    if isinstance(error, aiohttp.ClientResponseError):
        return 500 <= error.status < 600
    return isinstance(error, (
        NoAudioReceived, IncompleteAudioError, asyncio.TimeoutError,
        aiohttp.ClientConnectionError, ConnectionResetError,
    ))


async def generate(text, destination, *, communicate_factory=None,
                   completion_factory=observe_turn_end, validator=validate_mp3,
                   deadline=DEADLINE_SECONDS, sleep=asyncio.sleep, jitter=None):
    """Alternate supported metadata modes; never alter voice, prosody or words."""
    communicate_factory = communicate_factory or edge_tts.Communicate
    jitter = jitter or (lambda delay: delay * random.uniform(0.85, 1.15))
    destination = pathlib.Path(destination)
    partial = destination.with_name(destination.name + ".part")
    succeeded = False
    attempts = 0
    start = asyncio.get_running_loop().time()
    try:
        async with asyncio.timeout(deadline):
            for index, boundary in enumerate(BOUNDARIES):
                metadata = []
                final_word_end_ms = 0
                try:
                    remaining = deadline - (asyncio.get_running_loop().time() - start)
                    async with asyncio.timeout(min(12, remaining)):
                        with completion_factory() as turn:
                            attempts = index + 1
                            communicate = communicate_factory(
                                text, VOICE, rate=RATE, pitch=PITCH, boundary=boundary,
                                connect_timeout=4, receive_timeout=10,
                            )
                            with partial.open("wb") as output:
                                async for chunk in communicate.stream():
                                    if chunk["type"] == "audio":
                                        output.write(chunk["data"])
                                    elif chunk["type"] in ("WordBoundary", "SentenceBoundary"):
                                        metadata.append(str(chunk.get("text", "")))
                                        final_word_end_ms = max(final_word_end_ms, (chunk.get("offset", 0) + chunk.get("duration", 0)) / 10000)
                            if not turn.complete:
                                raise IncompleteAudioError("Missing turn.end")
                            if not metadata or normalized_words("".join(metadata)) != normalized_words(text):
                                raise IncompleteAudioError("Incomplete word coverage")
                            try:
                                duration = validator(partial)
                            except (ValueError, OSError) as error:
                                raise IncompleteAudioError("Invalid MP3 frames") from error
                            if final_word_end_ms > duration + 250:
                                raise IncompleteAudioError("Audio ends before final word")
                            partial.replace(destination)
                            succeeded = True
                            return {
                                "durationMs": duration, "attempts": attempts,
                                "boundary": boundary, "completed": True,
                                "metadataCount": len(metadata), "voice": VOICE,
                                "rate": RATE, "pitch": PITCH,
                            }
                except Exception as error:
                    partial.unlink(missing_ok=True)
                    if not retryable(error) or index + 1 == len(BOUNDARIES):
                        raise
                    await sleep(jitter((0.4, 1.0)[index]))
    except BaseException as error:
        error.tts_attempts = attempts
        raise
    finally:
        partial.unlink(missing_ok=True)
        if not succeeded:
            destination.unlink(missing_ok=True)


async def main():
    destination = pathlib.Path(sys.argv[1])
    text = unicodedata.normalize("NFC", sys.stdin.buffer.read(4096).decode("utf-8")).strip()
    if not text or len(text) > 240 or not normalized_words(text):
        print(json.dumps({"completed": False, "attempts": 0, "errorCode": "INVALID_TEXT"}), flush=True)
        return 2
    try:
        result = await generate(text, destination)
        print(json.dumps(result), flush=True)
        return 0
    except Exception as error:
        if isinstance(error, aiohttp.ClientResponseError):
            code = f"HTTP_{error.status}"
        elif isinstance(error, NoAudioReceived):
            code = "NO_AUDIO"
        elif isinstance(error, IncompleteAudioError):
            code = "INCOMPLETE_AUDIO"
        elif isinstance(error, asyncio.TimeoutError):
            code = "TIMEOUT"
        elif isinstance(error, (aiohttp.ClientConnectionError, ConnectionResetError)):
            code = "CONNECTION"
        else:
            code = "UNAVAILABLE"
        print(json.dumps({"completed": False, "attempts": getattr(error, "tts_attempts", 0), "errorCode": code}), flush=True)
        print("Free Vietnamese voice unavailable", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
