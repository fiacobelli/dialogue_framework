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
# Turns that are answered by the model (readiness is answered without it).
MODEL_TURNS = {'name', 'main_answer', 'followup_answer'}


def start_prefetch(session: dict, user_input: str, turn_meta: dict) -> bool:
    """Start the model call for this answer unless the same one is already running."""
    user = session['info_state'].user
    state = normalize_state(copy.deepcopy(user.query('interview_state') or {}))
    if not user_input or state.get('awaiting') not in MODEL_TURNS:
        return False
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
    if current and current[0] == key:
        return True
    future = _executor.submit(call_model, goal.llm, llm_history, prompt, can_probe, session_id)
    session['msg']['_prefetch'] = (key, future, time.perf_counter())
    return True
