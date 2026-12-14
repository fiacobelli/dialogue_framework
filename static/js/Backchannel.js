/**
 * Backchannel - one short phrase that fills the silence while LUDI prepares a reply.
 *
 * The server sends a phrase with each main question (wait_phrase in interview_flow_config.py), chosen
 * to fit the answers people give to it. It is spoken once, as soon as the patient has finished.
 * SitePal queues the reply right after the phrase. Phrases only play through SitePal; the
 * browser-voice fallback is skipped because its "ended" event would open the microphone early.
 */
class Backchannel {
    constructor() {
        this._phrase = '';
    }

    /** Phrase for the question being asked ('' for none). Loaded now so it plays instantly later. */
    set(phrase) {
        this._phrase = phrase || '';
        if (this._phrase) preloadFillerText(this._phrase);
    }

    /** Say it. Returns the phrase (sent with the answer so the reply does not repeat it), or ''. */
    say() {
        const phrase = this._phrase;
        if (!phrase || !canSpeakFiller()) return '';
        this._phrase = '';
        speechManager.recordEvent('backchannel_played', { phrase });
        speakFillerText(phrase);
        return phrase;
    }
}

const backchannel = new Backchannel();
