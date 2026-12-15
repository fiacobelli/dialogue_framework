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
        this._timers = [];
    }

    /** Load the words once, in the chosen voice, so they play instantly later. */
    preloadShared() {
        [...this._words(), T(DECLINE_PHRASE)].forEach(text => preloadFillerText(text));
    }

    /** React (or not). Returns the word said (sent with the answer so the reply does not repeat it), or ''. */
    say({ declined = false } = {}) {
        if (!canSpeakFiller()) return '';
        if (declined) {
            this._reactedLastTurn = true;
            return this._play(T(DECLINE_PHRASE), '');
        }
        const kind = this._reactedLastTurn ? 'none' : this._roll();
        this._reactedLastTurn = kind !== 'none';
        if (kind === 'none') return '';
        const word = (kind === 'word' || kind === 'both') ? this._pickWord() : '';
        // No word list for this language: a gesture instead.
        const gesture = (kind !== 'word' || !word) ? pick(Object.keys(BACKCHANNEL_GESTURES)) : '';
        return this._play(word, gesture);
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
        if (!words.length) return '';
        this._lastWord = pick(words);
        return this._lastWord;
    }

    _play(word, gesture) {
        speechManager.recordEvent('backchannel_played', { phrase: word, gesture });
        if (gesture) this._gesture(gesture);
        if (word && gesture) this._later(BACKCHANNEL_WORD_DELAY_MS, () => speakFillerText(word));
        else if (word) speakFillerText(word);
        return word;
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
