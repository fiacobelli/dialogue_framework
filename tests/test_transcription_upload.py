import io
import unittest
from unittest.mock import Mock, patch

from flask import Flask

from web import routes_transcribe
from web.i18n import tr
from web.interview_flow_config import INTERVIEW_STEPS
from web.routes_api import _wait_phrase


class TranscriptionUploadTests(unittest.TestCase):
    def setUp(self):
        app = Flask(__name__)
        app.register_blueprint(routes_transcribe.transcribe_bp)
        self.client = app.test_client()

    def _post_audio(self, size, text='transcribed answer', awaiting='main_answer'):
        info_state = Mock()
        info_state.user.query.return_value = {'awaiting': awaiting}
        response = Mock()
        response.json.return_value = {'text': text}
        with (
            patch.object(routes_transcribe, 'GROQ_API_KEY', 'test-key'),
            patch.object(routes_transcribe, 'ensure_session', return_value=True),
            patch.object(routes_transcribe, 'get_session', return_value={'info_state': info_state}),
            patch.object(routes_transcribe, 'is_patient_authorized', return_value=True),
            patch.object(routes_transcribe.http_requests, 'post', return_value=response) as groq_post,
        ):
            result = self.client.post('/api/transcribe', data={
                'session_id': 'session-1',
                'audio': (io.BytesIO(b'0' * size), 'audio.wav'),
            })
        return result, groq_post

    def test_accepts_long_audio_within_limit(self):
        result, groq_post = self._post_audio(4 * 1024 * 1024)

        self.assertEqual(result.status_code, 200)
        groq_post.assert_called_once()

    def test_rejects_audio_over_ten_megabytes(self):
        result, groq_post = self._post_audio(routes_transcribe.MAX_TRANSCRIBE_AUDIO_BYTES + 1)

        self.assertEqual(result.status_code, 413)
        groq_post.assert_not_called()

    def test_wait_phrase_is_skipped_unless_it_is_a_real_answer(self):
        for text, skip in [
            ('My wife and two sons.', False), ('No.', False), ('Hace dos años.', False),
            ('Can you repeat the question?', True),
            ('I want to kill myself', True), ('¿Puede repetir la pregunta?', True),
        ]:
            with self.subTest(text=text):
                result, _post = self._post_audio(10, text)
                self.assertEqual(result.get_json()['skip_phrase'], skip)

    def test_declined_answers_are_flagged(self):
        for text, awaiting, declined in [
            ('No.', 'followup_answer', True), ("I'd rather not say.", 'main_answer', True),
            ('No.', 'main_answer', False), ('Prefiero no contestar.', 'main_answer', True),
        ]:
            with self.subTest(text=text, awaiting=awaiting):
                result, _post = self._post_audio(10, text, awaiting=awaiting)
                self.assertEqual(result.get_json()['declined'], declined)

    def test_follow_up_phrases_are_translated_and_follow_the_count(self):
        for step in INTERVIEW_STEPS:
            self.assertEqual(bool(step.get('followup_phrases')), step['allow_follow_up'])
            for count, phrase in enumerate(step.get('followup_phrases', ()), start=1):
                state = {'awaiting': 'followup_answer', 'followup_count': count}
                self.assertEqual(_wait_phrase(state, step, {}), phrase)
                self.assertNotEqual(tr(phrase, 'es'), phrase)
        self.assertEqual(_wait_phrase({'awaiting': 'main_answer'}, INTERVIEW_STEPS[0], {'type': 'safety_response'}), '')

    def test_every_main_question_has_a_translated_wait_phrase(self):
        for step in INTERVIEW_STEPS:
            spanish = tr(step['wait_phrase'], 'es')
            self.assertNotEqual(spanish, step['wait_phrase'])
            self.assertLessEqual(max(len(spanish), len(step['wait_phrase'])), 100)


if __name__ == '__main__':
    unittest.main()
