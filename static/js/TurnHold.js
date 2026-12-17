/**
 * TurnHold - after a spoken answer, wait until LUDI's reply is ready before asking for it.
 * The reply was started early (the prefetch). Asking for it (/api/chat) saves the turn, so until then
 * the patient can still go on talking and the answer re-opens (SpeechManager). The server answers one
 * request at a time, so this asks "is it ready?" with short requests, one at a time. A ready reply is
 * held until HOLD_MIN_MS after the pause, while SitePal loads its first words.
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
        let preloaded = false;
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
            // Held from the end of the pause, so the transcription time counts toward HOLD_MIN_MS.
            const held = performance.now() - (speechManager.turnEndedAt() ?? startedAt);
            if (status.ready && status.reply && !preloaded && held < HOLD_MIN_MS) {
                preloaded = true; // load the reply's first words now, so it starts sooner when asked for
                const first = speechManager._speechParts(status.reply)[0];
                preloadFillerText(first);
                speechManager.recordEvent('reply_preloaded', { first_part_chars: first.length });
            }
            // Not while a sound is going on: it may be the patient going on, and re-open the answer.
            if (status.ready && !speechManager.isHearing() && held >= HOLD_MIN_MS) {
                reason = 'ready';
                break;
            }
            // Ready: sleep only for the time left. Otherwise ask again after a poll.
            const sleep = status.ready && held < HOLD_MIN_MS ? HOLD_MIN_MS - held : HOLD_POLL_MS;
            const pause = new Promise(resolve => setTimeout(resolve, sleep));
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
