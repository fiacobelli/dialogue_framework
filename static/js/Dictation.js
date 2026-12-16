/**
 * Dictation - lets the patient speak instead of type on the review screen.
 *
 * Reuses the interview microphone pipeline (voice detection -> /api/transcribe Whisper -> silence
 * timeout). The interview releases the microphone before the photo step, so it is set up again on
 * the first tap. While dictation is active, App ignores speech events (see App._setupSpeechHandlers).
 */
class Dictation {
    constructor() {
        this.active = false;
        this._button = null;
        this._field = null;
        this._placeholder = '';
        this._onText = null;
    }

    /** Called by App after its own speech handlers, so those see `active` and skip dictated text. */
    bind() {
        speechManager.on('complete', ({ transcript }) => this._finish(transcript));
        speechManager.on('empty', () => this._finish(''));
        speechManager.on('error', () => this._finish(''));
        speechManager.on('listeningAborted', () => this._finish(''));
    }

    /**
     * First tap: start listening. Tap again: send what was said so far. The button keeps its icon;
     * the text box (field) says that LUDI is listening.
     */
    async toggle(button, onText, field = null) {
        if (this.active) {
            speechManager.stopListening();
            return;
        }
        this.active = true;
        this._button = button;
        this._field = field;
        this._onText = onText;
        button.classList.add('is-listening');
        button.setAttribute('aria-pressed', 'true');
        if (field) {
            this._placeholder = field.placeholder;
            field.placeholder = T('Listening... tap the microphone when you are done');
        }

        try {
            if (!speechManager.isVADReady()) {
                const preflight = await speechManager.preflightMicrophone();
                if (!preflight.ok) throw new Error('microphone_unavailable');
                await speechManager.initVAD(preflight.stream);
            }
            speechManager.setExpectedAnswer('main_answer');
            turnManager.reset();
            if (!speechManager.startListening()) throw new Error('listening_not_started');
        } catch (err) {
            console.warn('[Dictation] could not start', err);
            this._finish('');
            ui.setStatus(T('Microphone is not ready.'));
        }
    }

    _finish(text) {
        if (!this.active) return;
        this.active = false;
        turnManager.reset();
        this._button.classList.remove('is-listening');
        this._button.setAttribute('aria-pressed', 'false');
        if (this._field) this._field.placeholder = this._placeholder;
        if (text) {
            this._onText(text);
        } else {
            ui.setStatus(T("I didn't catch that clearly. Please try speaking again, or type your answer."));
        }
    }
}

const dictation = new Dictation();
