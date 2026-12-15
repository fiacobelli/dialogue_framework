/**
 * Backchannel - LUDI's short reaction once the patient has finished, while the reply is prepared:
 * a word ("mhm"), a gesture (nod), both, or nothing, picked at random (odds and lists in config.js).
 * LUDI never reacts two turns in a row and never uses the same word twice in a row.
 * Words only play through SitePal; the browser-voice fallback is skipped because its "ended"
 * event would open the microphone early.
 */
class Backchannel {
    constructor() {
        this._reactedLastTurn = false;
        this._lastWord = '';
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
        if (!choice) return '';
        this._reactedLastTurn = Boolean(word || choice.gesture);
        if (word) this._lastWord = word;
        if (this._reactedLastTurn) this._play(word, choice.gesture);
        return word;
    }

    _choose() {
        const kind = this._reactedLastTurn ? 'none' : this._roll();
        const word = (kind === 'word' || kind === 'both') ? this._pickWord() : '';
        // No word list for this language: a gesture instead.
        const gesture = kind !== 'none' && (kind !== 'word' || !word) ? pick(Object.keys(BACKCHANNEL_GESTURES)) : '';
        return { word, gesture };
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

    _roll() {
        let r = Math.random();
        for (const [kind, odds] of Object.entries(BACKCHANNEL_ODDS)) {
            if ((r -= odds) < 0) return kind;
        }
        return 'none';
    }

    _pickWord() {
        const words = this._words().filter(w => w !== this._lastWord);
        return words.length ? pick(words) : '';
    }

    _play(word, gesture) {
        const shown = gesture ? this._gesture(gesture) : '';
        speechManager.recordEvent('backchannel_played', { phrase: word, gesture: shown });
        if (word && gesture) {
            this._pendingWord = word; // stop() records it as dropped if the reply comes first
            this._later(BACKCHANNEL_WORD_DELAY_MS, () => {
                this._pendingWord = '';
                speakFillerText(word);
            });
        } else if (word) speakFillerText(word);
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
