/**
 * ConversationAPI - Handles all backend communication
 * Clean separation of network logic from UI
 */

// This tab's session, so a page reload can resume it (App.startConversation). sessionStorage ends with
// the tab, so a later patient on a shared device does not open this one's story.
const SAVED_SESSION_KEY = 'transplantMicrositeSession';

class ConversationAPI {
    constructor(baseUrl = window.APP_BASE_PATH || '') {
        this.baseUrl = baseUrl.replace(/\/$/, '');
        this.sessionId = null;
        this.patientToken = null;
        this.uploadToken = null;
    }

    _url(path) {
        const normalizedPath = path.startsWith('/') ? path : `/${path}`;
        return `${this.baseUrl}${normalizedPath}`;
    }

    _authPayload(extra = {}) {
        return {
            session_id: this.sessionId,
            patient_token: this.patientToken,
            ...extra
        };
    }

    _authQuery(path) {
        const separator = path.includes('?') ? '&' : '?';
        return `${path}${separator}patient_token=${encodeURIComponent(this.patientToken || '')}`;
    }

    /** Start new session and get opening prompt. */
    async startSession(lang, avatarId, participantCode, timeoutMs = 20000) {
        const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
        let res;
        try {
            res = await fetch(this._url('/api/session'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ lang, avatar: avatarId, participant_code: participantCode }),
                signal: controller?.signal
            });
        } catch (err) {
            if (err?.name === 'AbortError') {
                throw new Error('Session loading timed out.');
            }
            throw err;
        } finally {
            if (timer) clearTimeout(timer);
        }
        if (!res.ok) throw new Error('Failed to start session');

        const data = await res.json();
        this.sessionId = data.session_id;
        this.patientToken = data.patient_token || null;
        sessionStorage.setItem(SAVED_SESSION_KEY, JSON.stringify(
            { sessionId: this.sessionId, patientToken: this.patientToken, avatarId, savedAt: Date.now() }));
        return {
            sessionId: data.session_id,
            patientToken: data.patient_token,
            phase: data.phase,
            prompt: data.prompt,
            progress: data.progress,
            expected_answer_kind: data.expected_answer_kind
        };
    }

    savedSession() {
        let saved = null;
        try {
            saved = JSON.parse(sessionStorage.getItem(SAVED_SESSION_KEY));
        } catch (_) { /* not ours: start over */ }
        if (saved && Date.now() - saved.savedAt < SAVED_SESSION_MAX_AGE_MS) return saved;
        this.forgetSession();
        return null;
    }

    forgetSession() {
        sessionStorage.removeItem(SAVED_SESSION_KEY);
    }

    /** The step a saved session is at, and what that step needs (web/routes_resume.py). */
    async resumeSession({ sessionId, patientToken }, timeoutMs) {
        const res = await fetch(this._url('/api/session/resume'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ session_id: sessionId, patient_token: patientToken }),
            signal: AbortSignal.timeout?.(timeoutMs)
        });
        if (!res.ok) {
            const err = new Error(`resume ${res.status}`);
            err.status = res.status;
            if (res.status === 403 || res.status === 404) this.forgetSession(); // gone, or not this tab's
            throw err;
        }
        this.sessionId = sessionId;
        this.patientToken = patientToken;
        return res.json();
    }

    /**
     * Start the reply to an answer the patient may still be finishing (nothing is saved).
     * Resolves {started, ready}: ready once the reply to exactly this answer is done.
     */
    async prefetch(text, metadata = {}) {
        if (!this.sessionId) return { started: false };
        const res = await fetch(this._url('/api/chat/prefetch'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(this._authPayload({ input: text, ...metadata }))
        });
        return res.ok ? res.json() : { started: false };
    }

    /** Send user message and get response. */
    async sendMessage(text, metadata = {}) {
        if (!this.sessionId) throw new Error('No active session');

        const res = await fetch(this._url('/api/chat'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(this._authPayload({
                input: text,
                ...metadata
            }))
        });

        if (!res.ok) throw new Error('Failed to send message');
        return await res.json();
    }

    /** Persist client-side diagnostics that are not part of a user answer turn. */
    async sendClientEvents(events = []) {
        if (!this.sessionId) throw new Error('No active session');
        if (!events.length) return { status: 'skipped' };

        const res = await fetch(this._url('/api/client-events'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(this._authPayload({
                events
            }))
        });

        if (!res.ok) throw new Error('Failed to save client diagnostics');
        return await res.json();
    }

    /** Upload photo file to server. */
    async uploadPhoto(file, source = 'desktop', options = {}) {
        if (!this.sessionId) throw new Error('No active session');

        const formData = new FormData();
        formData.append('session_id', this.sessionId);
        formData.append('patient_token', this.patientToken || '');
        if (this.uploadToken) {
            formData.append('upload_token', this.uploadToken);
        }
        formData.append('photo', file);
        formData.append('source', source);
        if (options.replaceFilename) {
            formData.append('replace_filename', options.replaceFilename);
        }

        const res = await fetch(this._url('/api/upload'), {
            method: 'POST',
            body: formData
        });

        let data = {};
        try {
            data = await res.json();
        } catch (_) {}
        if (!res.ok) throw new Error(data.error || 'Failed to upload photo');
        return data;
    }

    /** Generate microsite from conversation. */
    async generateMicrosite(name) {
        if (!this.sessionId) throw new Error('No active session');

        const res = await fetch(this._url('/api/generate'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(this._authPayload({ name }))
        });

        if (!res.ok) {
            let detail = {};
            try {
                detail = await res.json();
            } catch (_) {}
            const err = new Error(detail.message || 'Failed to create the page');
            err.status = res.status;
            err.detail = detail;
            throw err;
        }
        return await res.json();
    }

    /** Publish a reviewed donor-page draft. */
    async publishMicrosite(edits) {
        if (!this.sessionId) throw new Error('No active session');

        const res = await fetch(this._url('/api/publish'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(this._authPayload({
                edits: edits || {}
            }))
        });

        if (!res.ok) {
            let detail = {};
            try {
                detail = await res.json();
            } catch (_) {}
            const err = new Error(detail.message || 'Failed to create your link');
            err.status = res.status;
            err.detail = detail;
            throw err;
        }
        return await res.json();
    }

    async reviseMicrosite(instruction, edits) {
        if (!this.sessionId) throw new Error('No active session');

        const res = await fetch(this._url('/api/revise'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(this._authPayload({ instruction, edits: edits || {} }))
        });
        const data = await res.json();
        if (!res.ok) {
            const err = new Error(data.message || 'Failed to revise the page');
            err.detail = data;
            throw err;
        }
        return data;
    }

    async unpublishMicrosite(reason = 'user_request') {
        if (!this.sessionId) throw new Error('No active session');

        const res = await fetch(this._url('/api/unpublish'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(this._authPayload({
                reason
            }))
        });

        const data = await res.json();
        if (!res.ok) throw new Error(data.message || data.error || 'Failed to remove the page');
        return data;
    }

    async getQRCode() {
        if (!this.sessionId) throw new Error('No active session');
        const res = await fetch(this._url(this._authQuery(`/api/qr/${this.sessionId}`)));
        if (!res.ok) throw new Error('Failed to get QR code');
        const data = await res.json();
        this.uploadToken = data.upload_token || null;
        return data;
    }

    async getPhotoStatus() {
        if (!this.sessionId) throw new Error('No active session');
        const res = await fetch(this._url(this._authQuery(`/api/photos/${this.sessionId}`)));
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Failed to get photo status');
        return data;
    }

    async updatePhotoMetadata(photos = []) {
        if (!this.sessionId) throw new Error('No active session');
        const res = await fetch(this._url(`/api/photos/${this.sessionId}/metadata`), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(this._authPayload({ photos }))
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Failed to update photo details');
        return data;
    }

    getSessionId() {
        return this.sessionId;
    }

    getPatientToken() {
        return this.patientToken;
    }
}

// Singleton instance
const conversationAPI = new ConversationAPI();
