/**
 * Backchannel - LUDI's short reaction once the patient has finished, while the reply is prepared:
 * a word ("mhm") with a gesture (nod), or nothing, picked at random (chance and lists in config.js).
 * Words only play through SitePal; the browser-voice fallback is skipped because its "ended"
 * event would open the microphone early.
 */
class Backchannel {
    constructor() {
        this._choice = null; // this turn's reaction, chosen once (decide) and played once (say)
        this._pendingWord = ''; // a word waiting for its gesture
        this._timers = [];
    }

    /** Load the words once, in the chosen voice, so they play instantly later. */
    preloadShared() {
        this._words().forEach(text => preloadFillerText(text));
    }

    /**
     * Choose this turn's reaction without playing it, and return its word ('' for none). Called when
     * the reply is started early; the same choice is then played by say(), so the reply matches it.
     */
    decide() {
        if (!canSpeakFiller()) return '';
        if (!this._choice) this._choice = this._choose();
        return this._choice.word;
    }

    /** React (or not). Returns the word said (sent with the answer so the reply does not repeat it), or ''. */
    say() {
        const word = this.decide();
        const choice = canSpeakFiller() ? this._choice : null;
        this._choice = null;
        if (word) this._play(word, choice.gesture);
        return word;
    }

    _choose() {
        const words = this._words();
        if (!words.length || Math.random() >= BACKCHANNEL_CHANCE) return { word: '', gesture: '' };
        return { word: pick(words), gesture: pick(Object.keys(BACKCHANNEL_GESTURES)) };
    }

    /** The reply is here (or the wait is over): cancel anything still to come. */
    stop() {
        if (this._pendingWord) speechManager.recordEvent('backchannel_word_dropped', { phrase: this._pendingWord });
        this._pendingWord = '';
        this._timers.forEach(clearTimeout);
        this._timers = [];
    }

    _words() {
        return BACKCHANNEL_WORDS[window.APP_LANG] || [];
    }

    _play(word, gesture) {
        const shown = this._gesture(gesture);
        speechManager.recordEvent('backchannel_played', { phrase: word, gesture: shown });
        this._pendingWord = word; // stop() records it as dropped if the reply comes first
        this._later(BACKCHANNEL_WORD_DELAY_MS, () => {
            this._pendingWord = '';
            this._logStart(word);
            speakFillerText(word);
        });
    }

    /**
     * Record when the word is actually heard. Audio already queued ahead of it starts first; if speech
     * is stopped, or nothing starts in time, nothing is recorded.
     */
    _logStart(word) {
        let ahead = window.sitePalWaiting || 0;
        const calledAt = performance.now();
        const done = () => {
            clearTimeout(timer);
            document.removeEventListener('sitePalAudioStarted', onStart);
            document.removeEventListener('sitePalAudioError', done);
            document.removeEventListener('sitePalSpeechStopped', done);
        };
        const onStart = () => {
            if (ahead > 0) { ahead -= 1; return; }
            done();
            speechManager.recordEvent('backchannel_audio_started', {
                phrase: word, delay_ms: Math.round(performance.now() - calledAt),
            });
        };
        const timer = setTimeout(done, QUEUED_SPEECH_TIMEOUT_MS);
        document.addEventListener('sitePalAudioStarted', onStart);
        document.addEventListener('sitePalAudioError', done);
        document.addEventListener('sitePalSpeechStopped', done);
    }

    /** Returns the gesture actually shown ('' if none could be). */
    _gesture(name) {
        const canExpress = typeof setFacialExpression === 'function' && typeof is3D === 'function' && is3D();
        const g = BACKCHANNEL_GESTURES[name];
        if (g.expression && canExpress) {
            setFacialExpression(g.expression, g.amplitude, g.seconds);
            return name;
        }
        const shown = g.expression ? 'nod' : name; // 2D avatar: nod instead of eyebrows
        const gaze = BACKCHANNEL_GESTURES[shown];
        if (typeof setGaze !== 'function') return '';
        setGaze(gaze.degrees, 1, gaze.amplitude);
        this._later(gaze.holdMs, () => typeof recenter === 'function' && recenter());
        return shown;
    }

    _later(ms, fn) {
        this._timers.push(setTimeout(fn, ms));
    }
}

function pick(items) {
    return items[Math.floor(Math.random() * items.length)];
}

const backchannel = new Backchannel();
