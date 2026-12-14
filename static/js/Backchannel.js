/**
 * Backchannel - short phrases that fill the silence while LUDI prepares a reply.
 *
 * The server sends a phrase with each question (wait_phrase and followup_phrases in
 * interview_flow_config.py), chosen to fit the answers people give to it. It is spoken once, as soon
 * as the patient has finished. If the reply is still not ready when it ends, LUDI says a holding
 * phrase, and later a second one. SitePal queues the reply right after whatever is playing.
 * Phrases only play through SitePal; the browser-voice fallback is skipped because its "ended"
 * event would open the microphone early.
 */
class Backchannel {
    constructor() {
        this._phrase = '';
        this._holds = []; // holding phrases left for the current wait
        this._timer = null;
        document.addEventListener('sitePalAudioStarted', () => clearTimeout(this._timer));
        document.addEventListener('sitePalTalkEnded', () => this._scheduleHold());
    }

    /** Load the phrases that are the same for every question once, in the chosen voice. */
    preloadShared() {
        [...HOLD_PHRASES, DECLINE_PHRASE].forEach(text => preloadFillerText(T(text)));
    }

    /** Phrase for the question being asked ('' for none). Loaded now so it plays instantly later. */
    set(phrase) {
        this._phrase = phrase || '';
        if (this._phrase) preloadFillerText(this._phrase);
    }

    /** Say it. Returns the phrase (sent with the answer so the reply does not repeat it), or ''. */
    say({ declined = false } = {}) {
        if (!this._phrase || !canSpeakFiller()) return '';
        const phrase = declined ? T(DECLINE_PHRASE) : this._phrase;
        this._phrase = '';
        // "Thinking about what you told me" only fits a story answer.
        const storyAnswer = !declined && !SHORT_ANSWER_KINDS.includes(speechManager.getExpectedAnswer());
        this._holds = storyAnswer ? HOLD_PHRASES.slice() : HOLD_PHRASES.slice(1);
        this._play(phrase);
        return phrase;
    }

    /** The reply is here (or the wait is over): say nothing more. */
    stop() {
        clearTimeout(this._timer);
        this._holds = [];
    }

    _scheduleHold() {
        clearTimeout(this._timer);
        if (!this._holds.length) return;
        this._timer = setTimeout(() => {
            if (this._holds.length) this._play(T(this._holds.shift()));
        }, HOLD_DELAY_MS);
    }

    _play(phrase) {
        speechManager.recordEvent('backchannel_played', { phrase });
        speakFillerText(phrase);
    }
}

const backchannel = new Backchannel();
