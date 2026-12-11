/**
 * ReadAloud - "Listen" buttons on the patient's private page preview, so patients who have
 * trouble reading can hear each part of their story. Uses the browser voice (the avatar is
 * hidden after the interview). Blocks to read are marked with data-read-aloud in the template.
 */
const readAloud = {
    _current: null,

    /** Add a Listen button to every marked block inside the preview container. */
    attach(container) {
        if (!container || !window.speechSynthesis) return;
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
        const utterance = new SpeechSynthesisUtterance(text);
        utterance.lang = (LANG_CONFIG[window.APP_LANG] || LANG_CONFIG.en).recognition;
        utterance.rate = 0.95;
        utterance.onend = () => this.stop();
        this._current = button;
        button.classList.add('is-playing');
        button.textContent = T('Stop');
        window.speechSynthesis.speak(utterance);
    },

    stop() {
        if (window.speechSynthesis) window.speechSynthesis.cancel();
        if (this._current) {
            this._current.classList.remove('is-playing');
            this._current.textContent = T('Listen');
        }
        this._current = null;
    },
};
