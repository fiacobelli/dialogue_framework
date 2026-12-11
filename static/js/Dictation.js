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
        this._buttonHtml = '';
        this._onText = null;
    }

    /** Called by App after its own speech handlers, so those see `active` and skip dictated text. */
    bind() {
        speechManager.on('complete', ({ transcript }) => this._finish(transcript));
        speechManager.on('empty', () => this._finish(''));
        speechManager.on('error', () => this._finish(''));
        speechManager.on('listeningAborted', () => this._finish(''));
    }

    /** First tap: start listening. Tap again: send what was said so far. */
    async toggle(button, onText) {
        if (this.active) {
            speechManager.stopListening();
            return;
        }
        this.active = true;
        this._button = button;
        this._buttonHtml = button.innerHTML;
        this._onText = onText;
        button.classList.add('is-listening');
        button.textContent = T('Listening... tap when you are done');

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
        this._button.innerHTML = this._buttonHtml;
        if (text) {
            this._onText(text);
        } else {
            ui.setStatus(T("I didn't catch that clearly. Please try speaking again, or type your answer."));
        }
    }
}

const dictation = new Dictation();
