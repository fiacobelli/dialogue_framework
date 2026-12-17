/**
 * AvatarPicker - avatar choice and participant ID, shown over the interview page.
 * The chosen avatar loads in SitePal behind this screen, so after Start the interview
 * appears with no loading page. SitePal shows no character if a scene load starts while
 * another is still loading, so loads run one at a time and only the latest choice is kept.
 */
const avatarPicker = {
    selected: null,
    loading: null,
    loaded: null,

    init() {
        this.el = document.getElementById('avatarPicker');
        if (!this.el) return;
        this.input = document.getElementById('participantCode');
        this.hint = document.getElementById('participantHint');
        this.startBtn = document.getElementById('startBtn');
        this._renderCards();
        this._bindLanguageLinks();
        speechManager.preloadVADRuntime();

        this.input.addEventListener('input', () => {
            this.hint.textContent = this.input.value && !this._validId(this.input.value)
                ? T('Use letters and numbers only')
                : '';
            this._updateStartButton();
        });
        this.input.addEventListener('keydown', (event) => {
            if (event.key === 'Enter' && !this.startBtn.disabled) this.start();
        });
        this.startBtn.addEventListener('click', () => this.start());

        const preset = new URLSearchParams(window.location.search).get('avatar');
        if (window.AVATAR_CHOICES[preset]) this.select(preset);

        // Only a reload resumes the session this tab started (App.startConversation). Any other way here
        // (a link, Back, a typed address) starts over: someone else may be using the device now.
        if (performance.getEntriesByType?.('navigation')?.[0]?.type !== 'reload') conversationAPI.forgetSession();
        const saved = conversationAPI.savedSession();
        if (saved && window.AVATAR_CHOICES[saved.avatarId]) this._resume(saved);
    },

    _resume(saved) {
        this.el.style.display = 'none';
        this.select(saved.avatarId);
        app.startConversation(saved);
    },

    /** Shown again when a saved session cannot be resumed. */
    show() {
        this.el.style.display = '';
    },

    _validId(value) {
        return /^[A-Za-z0-9]+$/.test(value.trim());
    },

    _updateStartButton() {
        this.startBtn.disabled = !this.selected || !this._validId(this.input.value);
    },

    // Random card order on every visit (research requirement: no position bias).
    _renderCards() {
        const entries = Object.entries(window.AVATAR_CHOICES);
        for (let i = entries.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [entries[i], entries[j]] = [entries[j], entries[i]];
        }
        const container = document.getElementById('avatarOptions');
        entries.forEach(([id, profile], index) => {
            const card = document.createElement('div');
            card.className = 'avatar-option';
            card.dataset.avatar = id;
            card.setAttribute('aria-label', T('Select {name} avatar', { name: profile.name }));
            card.innerHTML = `
                <div class="avatar-thumb">
                    <img src="${appUrl(`/static/photos/avatars/${profile.scene_id}.png`)}" alt="${T('{name} avatar', { name: profile.name })}"${index > 0 ? ' loading="lazy"' : ''}>
                </div>`;
            card.onclick = () => this.select(id);
            container.appendChild(card);
        });
    },

    // Switching language reloads the page (all text is rendered by the server); keep the choice.
    _bindLanguageLinks() {
        this.el.querySelectorAll('.lang-toggle a[data-lang]').forEach((link) => {
            link.addEventListener('click', (event) => {
                event.preventDefault();
                const url = new URL(window.location.href);
                url.searchParams.set('lang', link.dataset.lang);
                if (this.selected) url.searchParams.set('avatar', this.selected);
                window.location.assign(url.toString());
            });
        });
    },

    select(id) {
        const profile = window.AVATAR_CHOICES[id];
        this.selected = id;
        window.AVATAR_ID = id;
        window.AVATAR_PROFILE = profile;
        // Speech globals declared in interview.html and used by speakText().
        avatarProfile = profile;
        voice = profile.voice;
        language = profile.language;
        engine = profile.engine;
        this.el.querySelectorAll('.avatar-option').forEach((el) => {
            el.classList.toggle('selected', el.dataset.avatar === id);
        });
        this._updateStartButton();
        this._loadNext();
    },

    _loadNext() {
        if (!window.sitePalPortalReady || this.loading || !this.selected) return;
        const sceneId = window.AVATAR_CHOICES[this.selected].scene_id;
        if (sceneId === this.loaded) return;
        window.sitePalReady = false;
        this.loading = sceneId;
        loadSceneByID(sceneId);
    },

    onPortalReady() {
        this._loadNext();
    },

    // Returns true when the scene that finished loading is the one currently chosen.
    onSceneLoaded() {
        this.loaded = this.loading;
        this.loading = null;
        if (!this.selected || window.AVATAR_CHOICES[this.selected].scene_id === this.loaded) return true;
        this._loadNext();
        return false;
    },

    async start() {
        const participantCode = this.input.value.trim();
        if (!this.selected || !this._validId(participantCode) || this.startBtn.disabled) return;
        sessionStorage.setItem('participantCode', participantCode);
        this.startBtn.disabled = true;
        this.startBtn.classList.add('is-busy');
        const started = app.startConversation();
        // Usually the avatar finished loading while the ID was typed, so this resolves at once.
        await app._waitForSitePal();
        this.el.classList.add('is-leaving');
        setTimeout(() => this.el.remove(), 400);
        await started;
    },
};

document.addEventListener('DOMContentLoaded', () => avatarPicker.init());
