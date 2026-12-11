/**
 * Backchannel - fills the silence between the end of the patient's answer and LUDI's reply.
 *
 * When an answer is sent, LUDI says a short neutral phrase ("Okay, I see."). If the reply is still
 * not ready when that phrase ends, LUDI says one longer phrase ("Let me think about that.").
 * Once the reply arrives, no new phrase starts; SitePal queues the reply right after the one playing.
 * Phrases only play through SitePal (queued speech); the browser-voice fallback is skipped because
 * its per-phrase "ended" event would open the microphone before the reply is spoken.
 */
class Backchannel {
    constructor() {
        this._waiting = false;
        this._played = [];
        this._last = null;
        this._onTalkEnded = () => this._playSecond();
    }

    _phrases() {
        return BACKCHANNELS[window.APP_LANG] || BACKCHANNELS.en;
    }

    /** Ask SitePal to fetch every phrase now so they play instantly later. */
    preload() {
        const { first, second } = this._phrases();
        [...first, ...second].forEach(text => preloadFillerText(text));
    }

    /** Start filling the silence. Returns the phrase spoken, or '' if none. */
    start() {
        this.stop();
        this._played = [];
        if (!canSpeakFiller()) return '';
        this._waiting = true;
        document.addEventListener('sitePalTalkEnded', this._onTalkEnded);
        return this._say('first');
    }

    /** The reply is ready (or the turn ended): stop adding phrases. */
    stop() {
        this._waiting = false;
        document.removeEventListener('sitePalTalkEnded', this._onTalkEnded);
    }

    _playSecond() {
        if (!this._waiting || this._played.length >= 2) return;
        this._say('second');
    }

    _say(kind) {
        const options = this._phrases()[kind].filter(text => text !== this._last);
        const text = options[Math.floor(Math.random() * options.length)];
        this._last = text;
        this._played.push(text);
        speechManager.recordEvent('backchannel_played', { text, kind });
        speakFillerText(text);
        return text;
    }
}

const backchannel = new Backchannel();
