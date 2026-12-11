/**
 * ReadAloud - "Listen" buttons on the patient's private page preview, so patients who have
 * trouble reading can hear each part of their story. Speaks with the avatar's own voice through
 * speakText() in interview.html (SitePal still speaks while the avatar is hidden; the browser voice
 * is only the fallback). Blocks to read are marked with data-read-aloud in the template.
 */
const readAloud = {
    _current: null,
    _onEnded: null,

    /** Add a Listen button to every marked block inside the preview container. */
    attach(container) {
        if (!container || typeof speakText !== 'function') return;
        container.querySelectorAll('[data-read-aloud]').forEach((block) => {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'read-aloud-btn';
            button.textContent = T('Listen');
            button.addEventListener('click', () => this.toggle(block, button));
            block.prepend(button);
        });
    },

    toggle(block, button) {
        const wasPlaying = this._current === button;
        this.stop();
        if (wasPlaying) return;

        const text = [...block.querySelectorAll('h1, h2, h3, p, blockquote')]
            .map(el => el.textContent.trim()).filter(Boolean).join('. ');
        this._current = button;
        button.classList.add('is-playing');
        button.textContent = T('Stop');
        this._onEnded = () => this._reset();
        document.addEventListener('sitePalTalkEnded', this._onEnded, { once: true });
        speakText(text);
    },

    stop() {
        if (!this._current) return;
        stopSpeakText();
        this._reset();
    },

    _reset() {
        if (this._onEnded) document.removeEventListener('sitePalTalkEnded', this._onEnded);
        this._onEnded = null;
        if (this._current) {
            this._current.classList.remove('is-playing');
            this._current.textContent = T('Listen');
        }
        this._current = null;
    },
};
