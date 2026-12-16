/**
 * TurnHold - after a spoken answer, wait until LUDI's reply is ready before asking for it.
 * The reply was started early (the prefetch). Asking for it (/api/chat) saves the turn, so until then
 * the patient can still go on talking and the answer re-opens (SpeechManager). The server answers one
 * request at a time, so this asks "is it ready?" with short requests, one at a time.
 */
class TurnHold {
    constructor() {
        this._cancel = null;
    }

    /** The patient went on talking: stop waiting at once. */
    cancel() {
        if (this._cancel) this._cancel();
    }

    /** Resolves 'reopened' if the patient went on, else 'send' (ask for the reply now). */
    async wait(text, metadata = {}) {
        const startedAt = performance.now();
        const cancelled = new Promise(resolve => { this._cancel = () => resolve('reopened'); });
        let polls = 0;
        let reason = 'timeout';
        while (performance.now() - startedAt < HOLD_MAX_MS) {
            const status = await Promise.race([this._check(text, metadata), cancelled]);
            if (status === 'reopened' || status === 'error') {
                reason = status;
                break;
            }
            polls += 1;
            if (!status.started) {
                reason = 'not_started';
                break;
            }
            // Not while a sound is going on: it may be the patient going on, and re-open the answer.
            if (status.ready && !speechManager.isHearing()) {
                reason = 'ready';
                break;
            }
            const pause = new Promise(resolve => setTimeout(resolve, HOLD_POLL_MS));
            if (await Promise.race([pause, cancelled]) === 'reopened') {
                reason = 'reopened';
                break;
            }
        }
        this._cancel = null;
        speechManager.recordEvent('reply_hold', {
            reason, count: polls, duration_ms: Math.round(performance.now() - startedAt),
        });
        return reason === 'reopened' ? 'reopened' : 'send';
    }

    /** The same early-reply request again: the server starts it once and says when it is ready. */
    _check(text, metadata) {
        return conversationAPI.prefetch(text, metadata)
            .then(status => status || { started: false })
            .catch(() => 'error');
    }
}

const turnHold = new TurnHold();
