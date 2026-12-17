"""Resume a session after the page reloads: the step the patient was on, and what that step needs."""

from functools import wraps
from threading import Lock

from flask import Blueprint, jsonify, request

from .config import RESUME_WAIT_SECONDS, WELCOME_BACK
from .goal_interview import _post_question
from .interview_state import build_interview_state, normalize_state, progress_snapshot
from .patient_auth import is_patient_authorized
from .session_store import ensure_session, get_session
from . import database as db
from . import microsite

resume_bp = Blueprint('resume', __name__, url_prefix='/api')


def holds_session_lock(view):
    """For requests that change the page (generate, revise, publish): hold the session's lock, the one
    /api/chat holds, so a resume after a reload waits and shows their result."""
    @wraps(view)
    def wrapped(*args, **kwargs):
        session_id = (request.get_json(silent=True) or {}).get('session_id')
        s = ensure_session(session_id) if session_id else None
        if not s:
            return view(*args, **kwargs)  # the view answers 'Invalid session'
        with s.setdefault('_chat_lock', Lock()):
            return view(*args, **kwargs)
    return wrapped


def _current_question(state: dict, lang: str) -> str:
    """The question now awaiting an answer, as the repeat path asks it (goal_interview.run_turn)."""
    followup = state.get('followup_question') if state.get('awaiting') == 'followup_answer' else None
    return followup or _post_question(state, lang)


def _step(user) -> dict:
    lang = user.query('language') or 'en'
    phase = user.query('interview_phase') or 'WELCOME'
    # As /api/chat reads it (goal_interview.run_turn): a session saved before its opening has no state yet.
    state = normalize_state(user.query('interview_state') or build_interview_state())
    # microsite_draft_status is saved with the page; publication_status may not be (see /api/publish).
    draft_status = user.query('microsite_draft_status')
    out = {'step': 'interview', 'progress': progress_snapshot(state, phase, len(user.query('photos') or []))}
    if draft_status in ('published', 'unpublished') and user.query('microsite'):
        page = dict(user.query('microsite'))
        if page.get('microsite_absolute_url'):
            page['public_qr_image'] = microsite.qr_data_url(page['microsite_absolute_url'])
        out.update(step='published', microsite=page, unpublished=draft_status == 'unpublished')
    elif draft_status == 'draft' and user.query('microsite_draft'):
        out.update(step='review', draft=user.query('microsite_draft'))
    elif phase in ('PHOTOS', 'COMPLETE'):
        out['step'] = 'photos'
    else:
        welcome = WELCOME_BACK.get(lang, WELCOME_BACK['en'])
        out.update(prompt=f'{welcome} {_current_question(state, lang)}'.strip(),
                   expected_answer_kind=state.get('awaiting'))
    return out


@resume_bp.route('/session/resume', methods=['POST'])
def resume_session():
    data = request.get_json(silent=True) or {}
    session_id = data.get('session_id')
    if not session_id or not ensure_session(session_id):
        return jsonify({'error': 'session_not_found'}), 404
    s = get_session(session_id)
    if not is_patient_authorized(s['info_state'], data):
        return jsonify({'error': 'unauthorized_session'}), 403
    # Patients often reload while a reply is still being prepared. Wait for it, so the question
    # asked again is the one their next answer will be filed under.
    lock = s.setdefault('_chat_lock', Lock())
    if lock.acquire(timeout=RESUME_WAIT_SECONDS):
        lock.release()

    user = s['info_state'].user
    out = _step(user)
    db.save_turn_events(user.query('visit_id'), None, None,
                        [{'type': 'session_resumed', 'ts': 0, 'metadata': {'state': out['step']}}])
    return jsonify(out)
