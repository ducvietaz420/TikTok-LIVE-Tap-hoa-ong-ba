import contextlib
import ast
import importlib.util
import io
import json
import pathlib
import re
import tempfile
import unittest
import uuid
import wave
from unittest import mock

SOURCE = pathlib.Path(__file__).resolve().parents[1] / 'scripts' / 'local-voice-worker.py'
spec = importlib.util.spec_from_file_location('local_voice_worker', SOURCE)
worker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(worker)


def request(text='Con mời ông uống chén trà.', request_id=None):
    return {'id': request_id or str(uuid.uuid4()), 'text': text}


def line(value):
    return (json.dumps(value, ensure_ascii=False) + '\n').encode('utf-8')


def audio():
    return [.12, -.12] * (worker.SAMPLE_RATE // 2)


class FakeBackend:
    def __init__(self, fail=False):
        self.calls = []
        self.fail = fail

    def render(self, text):
        self.calls.append(text)
        print('SDK must not echo ' + text)
        if self.fail:
            raise RuntimeError('private viewer words ' + text)
        return audio(), worker.SAMPLE_RATE


class LocalVoiceWorkerTests(unittest.TestCase):
    def test_parse_vietnamese_and_strip_controls(self):
        value = request('Ông Ba\x00 mời con uống trà.\n')
        request_id, text = worker.parse_request(line(value))
        self.assertEqual(request_id, value['id'])
        self.assertEqual(text, 'Ông Ba mời con uống trà.')

    def test_reject_malformed_ids_payloads_and_long_text(self):
        for value in [
            request(request_id='../secret'), request(request_id=str(uuid.uuid4()).upper()),
            request(text='a' * 241), request(text=' \n\x00'),
            {'id': str(uuid.uuid4()), 'text': 42}, {'id': True, 'text': 'Hello'}, [], None,
        ]:
            with self.subTest(value=value), self.assertRaises(Exception):
                worker.parse_request(line(value))
        with self.assertRaises(Exception):
            worker.parse_request(b'\xff')
        with self.assertRaises(Exception):
            worker.parse_request(b'x' * (worker.MAX_LINE_BYTES + 1))

    def test_atomic_mono_wav_has_exact_uuid_and_duration(self):
        with tempfile.TemporaryDirectory() as directory:
            request_id = str(uuid.uuid4())
            result = worker.write_atomic_audio(directory, request_id, audio(), worker.SAMPLE_RATE)
            self.assertEqual(result, {'filename': request_id + '.wav', 'durationMs': 1000, 'completed': True})
            self.assertEqual([p.name for p in pathlib.Path(directory).iterdir()], [request_id + '.wav'])
            with wave.open(str(pathlib.Path(directory) / result['filename']), 'rb') as wav:
                self.assertEqual((wav.getnchannels(), wav.getsampwidth(), wav.getframerate(), wav.getnframes()), (1, 2, 48000, 48000))

    def test_reject_nonfinite_empty_silent_short_and_long_audio(self):
        class TooLong:
            def __len__(self):
                return worker.SAMPLE_RATE * 30 + 1
        candidates = [([], 48000), ([float('nan')] * 12000, 48000), ([float('inf')] * 12000, 48000),
                      ([0.] * 12000, 48000), ([.1] * 100, 48000), (TooLong(), 48000), (audio(), 24000)]
        with tempfile.TemporaryDirectory() as directory:
            for samples, rate in candidates:
                with self.subTest(rate=rate), self.assertRaises(Exception):
                    worker.write_atomic_audio(directory, str(uuid.uuid4()), samples, rate)
            self.assertEqual(list(pathlib.Path(directory).iterdir()), [])

    @unittest.skipUnless(importlib.util.find_spec('numpy'), 'NumPy exists only in the isolated voice runtime')
    def test_numpy_pcm_is_byte_identical_to_scalar_reference(self):
        import numpy as np
        values = np.random.default_rng(4721).uniform(-1.5, 1.5, worker.SAMPLE_RATE).astype(np.float32)
        values[:7] = [0., -0., 1., -1., 1.5, -1.5, .5]
        scalar, count = worker.pcm_audio(values.tolist(), worker.SAMPLE_RATE)
        vector, vector_count = worker.pcm_audio(values, worker.SAMPLE_RATE)
        self.assertEqual(vector_count, count)
        self.assertEqual(vector, scalar)

    @unittest.skipUnless(importlib.util.find_spec('numpy'), 'NumPy exists only in the isolated voice runtime')
    def test_numpy_pcm_preserves_silence_and_nonfinite_rejection(self):
        import numpy as np
        for values in (np.zeros(12000), np.full(12000, np.nan), np.full(12000, np.inf), np.zeros((12000, 2))):
            with self.subTest(shape=values.shape), self.assertRaises(worker.LocalUnavailable):
                worker.pcm_audio(values, worker.SAMPLE_RATE)

    def test_existing_uuid_is_not_replayed_or_overwritten(self):
        with tempfile.TemporaryDirectory() as directory:
            request_id = str(uuid.uuid4())
            target = pathlib.Path(directory) / (request_id + '.wav')
            target.write_bytes(b'existing file')
            with self.assertRaises(Exception):
                worker.write_atomic_audio(directory, request_id, audio(), worker.SAMPLE_RATE)
            self.assertEqual(target.read_bytes(), b'existing file')

    def test_failed_rename_removes_only_its_temporary_file(self):
        with tempfile.TemporaryDirectory() as directory:
            with mock.patch.object(worker.os, 'replace', side_effect=OSError('private path')):
                with self.assertRaises(Exception):
                    worker.write_atomic_audio(directory, str(uuid.uuid4()), audio(), worker.SAMPLE_RATE)
            self.assertEqual(list(pathlib.Path(directory).iterdir()), [])

    def test_worker_warm_instance_handles_multiple_lines_and_emits_json_only(self):
        first, second = request('Câu nói thứ nhất.'), request('Câu nói tiếp theo.')
        backend, output, noise = FakeBackend(), io.StringIO(), io.StringIO()
        with tempfile.TemporaryDirectory() as directory, contextlib.redirect_stdout(noise):
            worker.serve(backend, directory, io.BytesIO(line(first) + line(second)), output)
        records = [json.loads(value) for value in output.getvalue().splitlines()]
        self.assertEqual(records[0], {'type': 'ready', 'provider': 'local', 'voice': worker.VOICE, 'computeDevice': 'cpu'})
        self.assertEqual([item['id'] for item in records[1:]], [first['id'], second['id']])
        self.assertTrue(all(item['ok'] and item['completed'] for item in records[1:]))
        self.assertTrue(all(isinstance(item['inferenceMs'], int) and item['inferenceMs'] >= 0 for item in records[1:]))
        self.assertTrue(all(item['computeDevice'] == 'cpu' for item in records[1:]))
        self.assertEqual(backend.calls, [first['text'], second['text']])
        self.assertEqual(noise.getvalue(), '')
        self.assertNotIn(first['text'], output.getvalue())

    def test_model_failure_is_sanitized_without_breaking_protocol(self):
        value, output = request('Sensitive viewer content'), io.StringIO()
        with tempfile.TemporaryDirectory() as directory:
            worker.serve(FakeBackend(fail=True), directory, io.BytesIO(line(value)), output)
            self.assertEqual(list(pathlib.Path(directory).iterdir()), [])
        result = json.loads(output.getvalue().splitlines()[-1])
        self.assertEqual(result, {'id': value['id'], 'ok': False, 'errorCode': 'LOCAL_UNAVAILABLE'})
        self.assertNotIn(value['text'], output.getvalue())

    def test_oversized_and_invalid_lines_are_drained_then_next_request_works(self):
        value, output = request(), io.StringIO()
        malformed = b'x' * (worker.MAX_LINE_BYTES * 2) + b'\nnot json\n'
        backend = FakeBackend()
        with tempfile.TemporaryDirectory() as directory:
            worker.serve(backend, directory, io.BytesIO(malformed + line(value)), output)
        records = [json.loads(row) for row in output.getvalue().splitlines()]
        self.assertEqual(len(records), 4)
        self.assertEqual(records[1], {'id': None, 'ok': False, 'errorCode': worker.ERROR})
        self.assertEqual(records[2], {'id': None, 'ok': False, 'errorCode': worker.ERROR})
        self.assertTrue(records[3]['ok'])
        self.assertEqual(len(backend.calls), 1)

    def test_paths_are_confined_to_the_owning_project_runtime(self):
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory)
            (root / 'server.mjs').write_text('test', encoding='utf-8')
            cache = root / '.runtime' / 'cache'
            cache.mkdir(parents=True)
            output = root / '.runtime' / 'test-run' / 'ai-audio'
            self.assertEqual(worker.validate_paths(root, cache, output, script_root=root), (root.resolve(), cache.resolve(), output.resolve()))
            for invalid in [root / 'ai-audio', root / '.runtime' / 'unexpected', root.parent / 'ai-audio']:
                with self.assertRaises(Exception):
                    worker.validate_paths(root, cache, invalid, script_root=root)
            with self.assertRaises(Exception):
                worker.validate_paths(root, root.parent, output, script_root=root)
            with self.assertRaises(Exception):
                worker.validate_paths(root, cache, output, script_root=root.parent)

    def test_missing_cache_fails_without_attempting_sdk_import(self):
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory)
            (root / 'server.mjs').write_text('test', encoding='utf-8')
            with self.assertRaises(Exception):
                worker.validate_paths(root, root / '.runtime' / 'missing', root / '.runtime' / 'ai-audio', script_root=root)

    def test_core_module_does_not_import_online_or_model_dependencies(self):
        # This test suite runs with the system Python which has no NumPy/ONNX.
        self.assertFalse(hasattr(worker, 'hf_hub_download'))
        source = SOURCE.read_text(encoding='utf-8')
        self.assertIn("os.environ['HF_HUB_OFFLINE'] = '1'", source)
        self.assertNotIn('hf_hub_download(', source)
        self.assertNotIn('import torch', source)

    def test_cpu_bounds_cover_numpy_blas_as_well_as_onnx(self):
        with mock.patch.dict(worker.os.environ, {'OPENBLAS_NUM_THREADS': '8'}, clear=False):
            worker.configure_cpu_limits(2)
            for name in ('OPENBLAS_NUM_THREADS', 'OMP_NUM_THREADS', 'MKL_NUM_THREADS', 'NUMEXPR_NUM_THREADS'):
                self.assertEqual(worker.os.environ[name], '2')
            with self.assertRaises(worker.LocalUnavailable):
                worker.configure_cpu_limits(8)

    def test_setup_pins_cli_packages_and_restores_main_refs_for_offline_sdk(self):
        setup = SOURCE.with_name('setup-local-voice.ps1').read_text(encoding='utf-8')
        requirements = re.search(r"\$requirements = @'\n(.*?)\n'@", setup, re.S).group(1).splitlines()
        self.assertTrue(all(re.fullmatch(r'[\w.-]+==[\w.]+', item) for item in requirements))
        self.assertIn('vieneu==3.8.4', requirements)
        self.assertFalse(any(item.lower().startswith(('torch', 'gradio')) for item in requirements))
        download = re.search(r"\$download = @'\n(.*?)\n'@", setup, re.S).group(1)
        syntax = ast.parse(download)
        groups = next(ast.literal_eval(node.value) for node in syntax.body if isinstance(node, ast.Assign) and any(isinstance(target, ast.Name) and target.id == 'groups' for target in node.targets))
        self.assertEqual(sum(size for _, _, files in groups for _, size in files), 636939541)
        self.assertTrue(all(re.fullmatch('[a-f0-9]{40}', revision) for _, revision, _ in groups))
        self.assertIn("(refs/'main').write_text(revision", download)
        self.assertIn('--no-cache-dir --no-deps', setup)

    def test_default_backend_uses_original_cpu_factory_without_touching_cuda(self):
        cpu = mock.Mock(return_value=FakeBackend())
        cuda = mock.Mock(side_effect=AssertionError('CUDA must be lazy'))
        backend = worker.create_backend('root', 'cache', 2, cpu_factory=cpu, cuda_factory=cuda)
        self.assertIs(backend, cpu.return_value)
        cpu.assert_called_once_with('root', 'cache', 2)
        cuda.assert_not_called()

    def test_requested_cuda_keeps_the_same_text_and_reuses_the_selected_backend(self):
        selected = FakeBackend()
        selected.compute_device = 'cuda'
        cpu, cuda = mock.Mock(), mock.Mock(return_value=selected)
        backend = worker.create_backend('root', 'cache', 2, 'cuda', 'models', 'reference.npz', cpu_factory=cpu, cuda_factory=cuda)
        with contextlib.redirect_stdout(io.StringIO()):
            backend.render('Ông mời con chén trà.')
            backend.render('Bánh còn trên kệ đó con.')
        self.assertEqual(backend.compute_device, 'cuda')
        self.assertEqual(selected.calls, ['Ông mời con chén trà.', 'Bánh còn trên kệ đó con.'])
        cuda.assert_called_once_with('root', 'cache', 2, model_dir='models', reference_file='reference.npz')
        cpu.assert_not_called()

    def test_cuda_init_failure_selects_original_cpu_without_echoing_diagnostics(self):
        selected, noise = FakeBackend(), io.StringIO()
        cpu, cuda = mock.Mock(return_value=selected), mock.Mock(side_effect=RuntimeError('private CUDA diagnostic'))
        with contextlib.redirect_stdout(noise):
            backend = worker.create_backend('root', 'cache', 2, 'cuda', 'models', 'reference.npz', cpu_factory=cpu, cuda_factory=cuda)
        self.assertEqual(backend.compute_device, 'cpu')
        self.assertEqual(noise.getvalue(), '')
        cpu.assert_called_once_with('root', 'cache', 2)

    def test_cuda_render_failure_releases_gpu_before_cpu_and_retries_text_only_once(self):
        order = []
        class Gpu:
            def render(self, text):
                order.append(('cuda-render', text))
                raise RuntimeError('private CUDA error')
            def close(self):
                order.append(('cuda-close', None))
        cpu = FakeBackend()
        def make_cpu(*args):
            order.append(('cpu-create', None))
            return cpu
        backend = worker.create_backend('root', 'cache', 2, 'cuda', 'models', 'reference.npz', cpu_factory=make_cpu, cuda_factory=lambda *args, **kwargs: Gpu())
        with contextlib.redirect_stdout(io.StringIO()):
            backend.render('Cùng một câu trả lời.')
            backend.render('Lượt tiếp theo.')
        self.assertEqual(order, [('cuda-render', 'Cùng một câu trả lời.'), ('cuda-close', None), ('cpu-create', None)])
        self.assertEqual(cpu.calls, ['Cùng một câu trả lời.', 'Lượt tiếp theo.'])
        self.assertEqual(backend.compute_device, 'cpu')

    def test_cpu_failure_after_cuda_fallback_does_not_retry_indefinitely(self):
        cpu = FakeBackend(fail=True)
        backend = worker.create_backend('root', 'cache', 2, 'cuda', 'models', 'reference.npz', cpu_factory=lambda *args: cpu, cuda_factory=mock.Mock(side_effect=RuntimeError('no CUDA')))
        with contextlib.redirect_stdout(io.StringIO()), self.assertRaises(RuntimeError):
            backend.render('Câu chỉ thử một lần.')
        self.assertEqual(cpu.calls, ['Câu chỉ thử một lần.'])


if __name__ == '__main__':
    unittest.main()
