"""Start the interview model call while the patient may still be finishing an answer.

The browser sends the early transcript during the listening pause after the patient stops. The
model runs on a background thread with copies of the interview data, and nothing is saved.
/api/chat uses the result only when its model request is exactly the same (run_turn in
goal_interview.py); if the patient went on talking, the request differs and the result is dropped.
"""
import copy
import time
from concurrent.futures import ThreadPoolExecutor

from .goal_interview import build_model_request, call_model, model_request_key
from .interview_state import normalize_state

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


def _failed(future) -> bool:
    return future.done() and future.exception() is not None


def _timed_call(*args) -> dict:
    """The model call, with how long it took: the reply's llm_latency_ms when /api/chat uses it."""
    started = time.perf_counter()
    turn = call_model(*args)
    return {**turn, 'model_ms': int((time.perf_counter() - started) * 1000)}
