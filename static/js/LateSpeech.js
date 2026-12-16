/**
 * LateSpeech - what the microphone hears after an answer has ended, until LUDI's reply starts.
 * Pure logic (no VAD, audio or network), like TurnFinalizer: SpeechManager reports each sound and
 * LUDI's own audio. This decides whether a sound was the patient or LUDI's own voice picked up by
 * the microphone (echo), and builds the 'late_speech' log entry.
 */
class LateSpeech {
    constructor(turnEndedAt = null, now = () => performance.now()) {
        this._now = now;
        this.turnEndedAt = turnEndedAt ?? now();
        this.replyRequested = false; // LUDI has asked for its reply: late speech can no longer join the answer
        this.hearing = false;        // a sound has started and not ended yet
        this._soundStartedAt = null;
        this._ludiAudio = [];        // [start, end] of each audio LUDI played; end is null while playing
    }

    requestReply() {
        this.replyRequested = true;
    }

    ludiAudioStarted() {
        this._ludiAudio.push([this._now(), null]);
    }

    ludiAudioEnded() {
        const last = this._ludiAudio[this._ludiAudio.length - 1];
        if (last && last[1] === null) last[1] = this._now();
    }

    soundStarted() {
        this.hearing = true;
        this._soundStartedAt = this._now();
    }

    /**
     * A sound ended with audio. The VAD's audio holds VAD_PRE_PAD_FRAMES before the speech and the silent
     * tail after it. The speech in between is LUDI's echo only if it lies inside LUDI's own audio; when
     * unsure, it is the patient. Returns the log entry; its reason is 'speech' or 'echo'.
     */
    soundEnded(audioMs) {
        const end = this._now();
        const entry = this._entry(end - audioMs + VAD_PRE_PAD_FRAMES * VAD_FRAME_MS, end - VAD_TAIL_MS);
        entry.reason = entry.speech_duration_ms - entry.overlap_ms <= VAD_FRAME_MS ? 'echo' : 'speech';
        return entry;
    }

    /** What sounded like speech was too short to count (the VAD's misfire). */
    soundMisfired() {
        return { ...this._entry(this._soundStartedAt, this._now()), reason: 'misfire' };
    }

    /** The microphone was paused during a sound: the VAD drops it without an event. */
    soundCut() {
        return { ...this._entry(this._soundStartedAt, this._now()), reason: 'cut' };
    }

    _entry(start, end) {
        this.hearing = false;
        start = start ?? end;
        end = Math.max(start, end);
        return {
            state: this.replyRequested ? 'after_reply_request' : 'before_reply_request',
            after_turn_end_ms: Math.round(start - this.turnEndedAt),
            speech_duration_ms: Math.round(end - start),
            overlap_ms: Math.round(this._overlapWithLudi(start, end)),
        };
    }

    /** How much of [start, end] fell inside LUDI's audio, or within ECHO_TAIL_MS after it. */
    _overlapWithLudi(start, end) {
        const now = this._now();
        return this._ludiAudio.reduce((sum, [from, to]) => {
            const until = (to ?? now) + ECHO_TAIL_MS;
            return sum + Math.max(0, Math.min(end, until) - Math.max(start, from));
        }, 0);
    }
}
