/**
 * ConversationAPI - Handles all backend communication
 * Clean separation of network logic from UI
 */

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
        return {
            sessionId: data.session_id,
            patientToken: data.patient_token,
            phase: data.phase,
            prompt: data.prompt,
            progress: data.progress,
            expected_answer_kind: data.expected_answer_kind
        };
    }

    /** Start the reply to an answer the patient may still be finishing (nothing is saved). */
    async prefetch(text, metadata = {}) {
        if (!this.sessionId) return;
        await fetch(this._url('/api/chat/prefetch'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(this._authPayload({ input: text, ...metadata }))
        });
    }

    /** Send user message and get response. */
    async sendMessage(text, metadata = {}, onAcknowledgement = null) {
        if (!this.sessionId) throw new Error('No active session');

        const res = await fetch(this._url('/api/chat'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(this._authPayload({
                input: text,
                ...metadata,
                stream_reply: typeof onAcknowledgement === 'function'
            }))
        });

        if (!res.ok) throw new Error('Failed to send message');
        if (res.headers.get('content-type')?.includes('application/x-ndjson')) {
            return await this._readReplyStream(res, onAcknowledgement);
        }
        return await res.json();
    }

    async _readReplyStream(res, onAcknowledgement) {
        const reader = res.body?.getReader();
        if (!reader) throw new Error('Response streaming is unavailable');
        const decoder = new TextDecoder();
        let pending = '';
        let acknowledged = false;
        let result = null;
        const consume = line => {
            if (!line.trim()) return;
            const event = JSON.parse(line);
            if (event.type === 'ack' && !acknowledged && typeof event.text === 'string') {
                acknowledged = true;
                onAcknowledgement?.(event.text);
            } else if (event.type === 'final') {
                result = event.data;
            } else if (event.type === 'error') {
                throw new Error(event.message || 'Reply stream failed');
            }
        };
        try {
            while (!result) {
                const { value, done } = await reader.read();
                pending += done ? decoder.decode() : decoder.decode(value, { stream: true });
                if (pending.length > 1024 * 1024) throw new Error('Reply stream is too large');
                let end;
                while ((end = pending.indexOf('\n')) >= 0) {
                    consume(pending.slice(0, end));
                    pending = pending.slice(end + 1);
                }
                if (done) {
                    if (pending.trim()) consume(pending);
                    break;
                }
            }
            if (!result || typeof result.prompt !== 'string') throw new Error('Reply stream ended before completion');
            return result;
        } finally {
            // Never resend an interrupted turn: the server may already have saved it.
            await reader.cancel().catch(() => {});
            reader.releaseLock();
        }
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
    async generateMicrosite(name, options = {}) {
        if (!this.sessionId) throw new Error('No active session');

        const res = await fetch(this._url('/api/generate'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(this._authPayload({
                name: name,
                allow_partial_photos: Boolean(options.allowPartialPhotos)
            }))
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
