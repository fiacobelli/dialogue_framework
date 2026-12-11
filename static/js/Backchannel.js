/**
 * Backchannel - fills the silence between the end of the patient's answer and LUDI's reply.
 *
 * If the reply has not started BACKCHANNEL_DELAY_MS after the patient stops, LUDI says one soft
 * listening phrase ("I hear you."). One phrase per wait at most, never on two answers in a row,
 * and never the same phrase twice in a row (repetition irritates listeners).
 * SitePal queues the reply right after the phrase. Phrases only play through SitePal; the
 * browser-voice fallback is skipped because its "ended" event would open the microphone early.
 */
class Backchannel {
    constructor() {
        this._timer = null;
        this._last = null;
        this._playedLastTurn = false;
    }

    _phrases() {
        return BACKCHANNELS[window.APP_LANG] || BACKCHANNELS.en;
    }

    /** Ask SitePal to fetch every phrase now so they play instantly later. */
    preload() {
        this._phrases().forEach(text => preloadFillerText(text));
    }

    /**
     * Schedule a phrase for this wait. Returns the phrase (sent with the answer so the reply does
     * not repeat it), or '' when this turn gets none.
     */
    start() {
        this.stop();
        if (!canSpeakFiller() || this._playedLastTurn) {
            this._playedLastTurn = false;
            return '';
        }
        const options = this._phrases().filter(text => text !== this._last);
        const text = options[Math.floor(Math.random() * options.length)];
        this._timer = setTimeout(() => {
            this._timer = null;
            this._last = text;
            this._playedLastTurn = true;
            speechManager.recordEvent('backchannel_played', { phrase: text });
            speakFillerText(text);
        }, BACKCHANNEL_DELAY_MS);
        return text;
    }

    /** The reply is ready (or the turn ended): cancel a phrase that has not started yet. */
    stop() {
        if (this._timer) clearTimeout(this._timer);
        this._timer = null;
    }
}

const backchannel = new Backchannel();
