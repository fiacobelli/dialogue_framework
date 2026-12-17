"""Start the interview model call while the patient may still be finishing an answer.

The browser sends the early transcript during the listening pause after the patient stops. The
model runs on a background thread with copies of the interview data, and nothing is saved.
/api/chat uses the result only when its model request is exactly the same (run_turn in
goal_interview.py); if the patient went on talking, the request differs and the result is dropped.
"""
import copy
import time
from concurrent.futures import ThreadPoolExecutor

from .goal_interview import (_can_probe, _join_reply, _text, ack_then_question, build_model_request, call_model,
                             model_request_key, section_question)
from .i18n import tr
from .interview_flow_config import FINAL_PHOTOS_PROMPT, INTERVIEW_STEPS
from .interview_state import current_step, normalize_state

# The server answers one request at a time, so the model call must not run inside the request.
_executor = ThreadPoolExecutor(max_workers=4, thread_name_prefix='interview-prefetch')
# Turns whose model reply is started early (readiness asks the model only when the answer is not a clear yes).
MODEL_TURNS = {'name', 'main_answer', 'followup_answer'}


def start_prefetch(session: dict, user_input: str, turn_meta: dict) -> str | None:
    """Start the model call for this answer unless the same one is already running.

    Returns 'running', 'ready' (the reply to exactly this answer is done), or None when this answer is
    not answered by the model. The browser asks again until 'ready' before it sends the answer, so the
    patient can still go on talking until then (static/js/TurnHold.js).
    """
    user = session['info_state'].user
    state = normalize_state(copy.deepcopy(user.query('interview_state') or {}))
    if not user_input or state.get('awaiting') not in MODEL_TURNS:
        return None
    goal = session['goal_mgr'].goal
    session_id = user.query('session_id') or 'unknown'
    llm_history, prompt, can_probe = build_model_request(
        state,
        copy.deepcopy(user.query('conversation_history') or []),
        user_input,
        turn_meta,
        user.query('language') or 'en',
        (user.query('avatar_profile') or {}).get('name', 'Assistant'),
        goal.system_prompt,
    )
    key = model_request_key(llm_history, prompt)
    current = session['msg'].get('_prefetch')
    if current and current[0] == key and not _failed(current[1]):
        return 'ready' if current[1].done() else 'running'
    if current:
        current[1].cancel()  # out of date: drop it if it has not started (a running call cannot be stopped)
    future = _executor.submit(_timed_call, goal.llm, llm_history, prompt, can_probe, session_id)
    session['msg']['_prefetch'] = (key, future, time.perf_counter())
    return 'running'


def prefetched_reply(session: dict) -> str:
    """What LUDI will say once the ready reply is asked for, built as run_turn and emit build it, so the
    browser can load its first words while it still holds the turn (static/js/TurnHold.js). '' when not
    known. Story answers only: other answers are rewritten by the code."""
    current = session['msg'].get('_prefetch')
    if not current or not current[1].done() or _failed(current[1]):
        return ''
    user = session['info_state'].user
    state = normalize_state(copy.deepcopy(user.query('interview_state') or {}))
    awaiting, step, turn = state.get('awaiting'), current_step(state), current[1].result()
    if awaiting not in {'main_answer', 'followup_answer'} or not step or not turn.get('valid'):
        return ''
    lang = user.query('language') or 'en'
    can_probe = _can_probe(state, awaiting, step)
    if can_probe and turn.get('needs_followup') and _text(turn.get('followup_question')):
        return _join_reply(turn.get('ack'), turn.get('followup_question'))
    following = int(state.get('step_index') or 0) + 1
    if following >= len(INTERVIEW_STEPS):
        return tr(FINAL_PHOTOS_PROMPT, lang)
    reply = (_text(turn.get('ack')) or _text(turn.get('reply'))) if can_probe else (turn.get('reply') or turn.get('ack') or '')
    return ack_then_question(reply, section_question(following, True, lang))


def _failed(future) -> bool:
    return future.done() and future.exception() is not None


def _timed_call(*args) -> dict:
    """The model call, with how long it took: the reply's llm_latency_ms when /api/chat uses it."""
    started = time.perf_counter()
    turn = call_model(*args)
    return {**turn, 'model_ms': int((time.perf_counter() - started) * 1000)}
