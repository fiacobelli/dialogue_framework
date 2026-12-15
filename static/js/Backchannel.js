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
        this._timers = [];
    }

    /** Load the words once, in the chosen voice, so they play instantly later. */
    preloadShared() {
        [...this._words(), T(DECLINE_PHRASE)].forEach(text => preloadFillerText(text));
    }

    /**
     * Choose this turn's reaction without playing it, and return its word ('' for none). Called when
     * the reply is started early; the same choice is then played by say(), so the reply matches it.
     */
    decide({ declined = false } = {}) {
        if (!canSpeakFiller()) return '';
        if (this._choice?.declined !== declined) this._choice = this._choose(declined);
        return this._choice.word;
    }

    /** React (or not). Returns the word said (sent with the answer so the reply does not repeat it), or ''. */
    say({ declined = false } = {}) {
        const word = this.decide({ declined });
        const choice = canSpeakFiller() ? this._choice : null;
        this._choice = null;
        if (!choice) return '';
        this._reactedLastTurn = Boolean(word || choice.gesture);
        if (word && !declined) this._lastWord = word;
        if (this._reactedLastTurn) this._play(word, choice.gesture);
        return word;
    }

    _choose(declined) {
        if (declined) return { declined, word: T(DECLINE_PHRASE), gesture: '' };
        const kind = this._reactedLastTurn ? 'none' : this._roll();
        const word = (kind === 'word' || kind === 'both') ? this._pickWord() : '';
        // No word list for this language: a gesture instead.
        const gesture = kind !== 'none' && (kind !== 'word' || !word) ? pick(Object.keys(BACKCHANNEL_GESTURES)) : '';
        return { declined, word, gesture };
    }

    /** The reply is here (or the wait is over): cancel anything still to come. */
    stop() {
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
        speechManager.recordEvent('backchannel_played', { phrase: word, gesture });
        if (gesture) this._gesture(gesture);
        if (word && gesture) this._later(BACKCHANNEL_WORD_DELAY_MS, () => speakFillerText(word));
        else if (word) speakFillerText(word);
    }

    _gesture(name) {
        const canExpress = typeof setFacialExpression === 'function' && typeof is3D === 'function' && is3D();
        const g = BACKCHANNEL_GESTURES[name];
        if (g.expression && canExpress) {
            setFacialExpression(g.expression, g.amplitude, g.seconds);
            return;
        }
        const gaze = g.expression ? BACKCHANNEL_GESTURES.nod : g; // 2D avatar: nod instead of eyebrows
        if (typeof setGaze !== 'function') return;
        setGaze(gaze.degrees, 1, gaze.amplitude);
        this._later(gaze.holdMs, () => typeof recenter === 'function' && recenter());
    }

    _later(ms, fn) {
        this._timers.push(setTimeout(fn, ms));
    }
}

function pick(items) {
    return items[Math.floor(Math.random() * items.length)];
}

const backchannel = new Backchannel();
