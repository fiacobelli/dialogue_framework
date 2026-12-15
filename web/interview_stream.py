"""Stream one complete acknowledgement, never partial JSON or a provisional question."""
import json
import re
from queue import Empty, Queue
from threading import Thread

from flask import Response, current_app


def complete_acknowledgement(buffer: str, user_input: str = '') -> str | None:
    # Only the first top-level field is eligible. Nested keys and quoted text cannot match.
    match = re.match(r'^\s*\{\s*"ack"\s*:\s*', buffer)
    if not match:
        return None
    try:
        value, end = json.JSONDecoder().raw_decode(buffer, match.end())
    except ValueError:
        return None
    # Wait for the field separator as well as the closing quote.
    if not buffer[end:].lstrip().startswith((',', '}')) or not isinstance(value, str):
        return None
    ack = value.strip()
    if not ack or len(ack) > 500 or any(c in ack for c in ('?', '¿', '\n', '\r', '<', '>')):
        return None
    if ack[-1] not in '.!':
        return None
    answer = user_input.strip().casefold()
    if answer and (ack.casefold() in answer or answer in ack.casefold()):
        return None
    return ack


def streaming_response(work, release):
    """Run an authorized turn once; deliver ack then final via newline-delimited JSON.

    A disconnect does not replay or abandon a partially processed interview turn.
    The worker completes persistence and releases the per-session lock regardless.
    """
    app = current_app._get_current_object()
    queue = Queue()

    def worker():
        try:
            with app.app_context():
                result = work(lambda text: queue.put({'type': 'ack', 'text': text}))
                queue.put({'type': 'final', 'data': result})
        except Exception:
            app.logger.exception('Streaming interview turn failed')
            queue.put({'type': 'error', 'message': 'The reply could not be completed.'})
        finally:
            release()

    # Start before returning the response, so the lock is released even if the
    # WSGI consumer closes the response without ever advancing the iterator.
    try:
        Thread(target=worker, daemon=True).start()
    except Exception:
        release()
        raise

    def events():
        yield json.dumps({'type': 'start'}) + '\n'
        while True:
            try:
                event = queue.get(timeout=5)
            except Empty:
                yield json.dumps({'type': 'keepalive'}) + '\n'
                continue
            yield json.dumps(event, ensure_ascii=False) + '\n'
            if event['type'] in {'final', 'error'}:
                return

    return Response(events(), mimetype='application/x-ndjson', headers={
        'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no',
    })
