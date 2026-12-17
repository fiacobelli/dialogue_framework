/**
 * SpeechManager - Handles speech recognition and synthesis.
 *
 * VAD (Silero) owns the mic exclusively. On speech end, audio is encoded as
 * WAV and sent to Flask /api/transcribe (Groq Whisper) for transcription.
 * This avoids the Android Chrome mic conflict that broke Web Speech API.
 */

function float32ToWav(samples) {
    const sampleRate = 16000; // VAD always resamples to 16kHz internally
    const buffer = new ArrayBuffer(44 + samples.length * 2);
    const view = new DataView(buffer);
    const writeStr = (off, s) => { for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i)); };
    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + samples.length * 2, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);  // PCM
    view.setUint16(22, 1, true);  // mono
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, 'data');
    view.setUint32(40, samples.length * 2, true);
    let offset = 44;
    for (let i = 0; i < samples.length; i++) {
        const s = Math.max(-1, Math.min(1, samples[i]));
        view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7FFF, true);
        offset += 2;
    }
    return new Blob([buffer], { type: 'audio/wav' });
}

class SpeechManager {
    constructor(turnManager) {
        this.turnManager = turnManager;
        this.synthesis = window.speechSynthesis || null;
        this.voices = [];
        this.listeners = {};
        this.lang = 'en-US';
        this.voiceConfig = { lang: 'en', gender: 'female' };

        this._vad = null;
        this._vadReady = false;
        this._vadLoading = false;
        this._micStream = null;

        this._audioChunks = [];
        this._transcribing = false;
        this._early = null; // transcription started while still waiting to see if the patient goes on
        this._speechDetectedCount = 0;
        this._finalizationSnapshot = {};
        this._finalizer = new TurnFinalizer({
            onIdlePrompt: (snapshot) => this._onTurnIdlePrompt(snapshot),
            onPostSpeechPrompt: (snapshot) => this._onPostSpeechPrompt(snapshot),
            onCommit: (snapshot) => this._commitFinalizedAudio(snapshot),
            onAbort: (snapshot) => this._abortListening(snapshot),
        });

        this._turnEvents = [];
        this._speakStartTime = null;
        this._speakEndTime = null;
        this._vadFireTime = null;

        this._late = null; // LateSpeech: listening on after an answer, until LUDI's reply starts (holdTurn)
        this._turnEndedAt = null;
        this._reopenCount = 0;
        // LUDI's own audio, so its voice heard by the microphone is not taken for the patient's.
        document.addEventListener('sitePalAudioStarted', () => this._late?.ludiAudioStarted());
        document.addEventListener('sitePalTalkEnded', () => this._late?.ludiAudioEnded());

        this._loadVoices();
    }

    _log(step, details = {}) {
        let payload = '';
        try {
            payload = JSON.stringify(details);
        } catch (_) {
            payload = String(details || '');
        }
        console.info(`[SpeechManager] ${step} ${payload}`);
    }

    _loadVoices() {
        if (!this.synthesis || typeof this.synthesis.getVoices !== 'function') {
            this.voices = [];
            console.warn('[SpeechManager] speechSynthesis unavailable; using fallback voice handling');
            return;
        }
        this.voices = this.synthesis.getVoices();
        if ('onvoiceschanged' in this.synthesis) {
            this.synthesis.onvoiceschanged = () => {
                try {
                    this.voices = this.synthesis.getVoices();
                } catch (_) {
                    this.voices = [];
                }
            };
        }
    }

    _stopMicStream() {
        if (this._micStream) {
            this._micStream.getTracks().forEach(t => {
                try { t.stop(); } catch (_) {}
            });
            this._micStream = null;
        }
    }

    async preflightMicrophone() {
        const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
        const isSecure = window.isSecureContext || ['localhost', '127.0.0.1'].includes(window.location.hostname);
        const metadata = {
            status: 'checking',
            secure_context: Boolean(isSecure),
            speech_recognition_supported: Boolean(SR),
            media_devices_supported: Boolean(navigator.mediaDevices?.getUserMedia),
            vad_available: Boolean(window.vad?.MicVAD),
            permission_state: 'unsupported',
            audioinput_count: 0,
            device_labels_available: false,
            active_track_label: '',
            active_track_state: '',
            device_labels: '',
            bluetooth_input_detected: false,
        };

        this._log('preflight:start', {
            secure_context: metadata.secure_context,
            speech_recognition_supported: metadata.speech_recognition_supported,
            media_devices_supported: metadata.media_devices_supported,
            vad_available: metadata.vad_available,
        });

        if (!isSecure) {
            this._log('preflight:blocked', { reason: 'insecure_context' });
            return { ok: false, metadata: { ...metadata, status: 'insecure_context' } };
        }
        if (!navigator.mediaDevices?.getUserMedia) {
            this._log('preflight:blocked', { reason: 'get_user_media_unsupported' });
            return { ok: false, metadata: { ...metadata, status: 'get_user_media_unsupported' } };
        }

        try {
            if (navigator.permissions?.query) {
                try {
                    const permission = await navigator.permissions.query({ name: 'microphone' });
                    metadata.permission_state = permission.state || 'unknown';
                    this._log('preflight:permission-state', { state: metadata.permission_state });
                } catch (_) {
                    metadata.permission_state = 'unsupported';
                    this._log('preflight:permission-state', { state: 'unsupported' });
                }
            }

            this._stopMicStream();
            const preferredConstraints = {
                audio: {
                    channelCount: 1,
                    echoCancellation: true,
                    autoGainControl: true,
                    noiseSuppression: true,
                }
            };
            const fallbackConstraints = { audio: true };
            let stream;
            try {
                this._log('preflight:getUserMedia:start', { mode: 'preferred', constraints: preferredConstraints });
                stream = await navigator.mediaDevices.getUserMedia(preferredConstraints);
                metadata.capture_mode = 'preferred';
            } catch (firstErr) {
                this._log('preflight:getUserMedia:error', {
                    mode: 'preferred',
                    error_name: firstErr?.name || 'unknown',
                    error_message: firstErr?.message || 'Microphone request failed',
                });
                const shouldRetry = ['NotReadableError', 'OverconstrainedError', 'AbortError'].includes(firstErr?.name);
                if (!shouldRetry) throw firstErr;
                try {
                    this._log('preflight:getUserMedia:start', { mode: 'fallback', constraints: fallbackConstraints });
                    stream = await navigator.mediaDevices.getUserMedia(fallbackConstraints);
                    metadata.capture_mode = 'fallback';
                } catch (fallbackErr) {
                    fallbackErr.first_error_name = firstErr?.name || 'unknown';
                    fallbackErr.first_error_message = firstErr?.message || 'Microphone request failed';
                    throw fallbackErr;
                }
            }
            this._micStream = stream;
            this._log('preflight:getUserMedia:success', {
                mode: metadata.capture_mode || 'unknown',
                track_count: stream.getAudioTracks().length,
            });

            const tracks = stream.getAudioTracks();
            const activeTrack = tracks[0];
            metadata.active_track_label = activeTrack?.label || '';
            metadata.active_track_state = activeTrack?.readyState || '';
            metadata.active_track_enabled = Boolean(activeTrack?.enabled);
            metadata.active_track_muted = Boolean(activeTrack?.muted);
            this._log('preflight:track', {
                label: metadata.active_track_label,
                state: metadata.active_track_state,
                enabled: metadata.active_track_enabled,
                muted: metadata.active_track_muted,
            });

            let audioInputs = [];
            if (navigator.mediaDevices?.enumerateDevices) {
                const devices = await navigator.mediaDevices.enumerateDevices();
                audioInputs = devices.filter(device => device.kind === 'audioinput');
            }
            const labels = audioInputs.map(device => device.label).filter(Boolean);
            const labelText = labels.join(' | ');
            metadata.audioinput_count = audioInputs.length;
            metadata.device_labels_available = labels.length > 0;
            metadata.device_labels = labelText.slice(0, 500);
            metadata.bluetooth_input_detected = /bluetooth|headset|hands-free|handsfree|airpods|galaxy buds|jabra|poly|plantronics|sony|bose/i.test(labelText);
            this._log('preflight:devices', {
                audioinput_count: metadata.audioinput_count,
                labels_available: metadata.device_labels_available,
                bluetooth_input_detected: metadata.bluetooth_input_detected,
                labels: metadata.device_labels,
            });

            const ok = tracks.some(track => track.readyState === 'live');
            this._log('preflight:result', {
                ok,
                status: ok ? 'ready' : 'no_live_audio_track',
            });
            return {
                ok,
                stream,
                metadata: {
                    ...metadata,
                    status: ok ? 'ready' : 'no_live_audio_track',
                    permission_state: metadata.permission_state === 'prompt' ? 'granted_after_prompt' : metadata.permission_state,
                }
            };
        } catch (err) {
            this._log('preflight:error', {
                error_name: err?.name || 'unknown',
                error_message: err?.message || 'Microphone request failed',
                first_error_name: err?.first_error_name || '',
                first_error_message: err?.first_error_message || '',
            });
            this._stopMicStream();
            return {
                ok: false,
                metadata: {
                    ...metadata,
                    status: 'failed',
                    error_name: err?.name || 'unknown',
                    error_message: err?.message || 'Microphone request failed',
                    first_error_name: err?.first_error_name || '',
                    first_error_message: err?.first_error_message || '',
                }
            };
        }
    }

    /**
     * Download the voice-detection runtime (10 MB) while the patient is still choosing an avatar. The
     * page keeps it, because browsers do not reliably cache a file this big.
     */
    preloadVADRuntime() {
        this._vadRuntimeUrl = fetch(appUrl(`/static/js/vad/${VAD_RUNTIME_FILE}`))
            .then((resp) => {
                if (!resp.ok) throw new Error(`vad runtime ${resp.status}`);
                return resp.arrayBuffer();
            })
            .then(bytes => URL.createObjectURL(new Blob([bytes], { type: 'application/wasm' })))
            .catch(() => null); // the library downloads it itself
    }

    async initVAD(preflightStream = null) {
        this._vadLoading = true;
        try {
            await this._loadVAD(preflightStream);
        } finally {
            this._vadLoading = false;
        }
    }

    async _loadVAD(preflightStream) {
        if (this._vadReady && this._vad) return;
        if (!window.vad || !window.vad.MicVAD) {
            console.warn('[SpeechManager] VAD library not loaded');
            this._log('vad:init:blocked', { reason: 'library_not_loaded' });
            return;
        }

        const isSecure = window.isSecureContext || ['localhost', '127.0.0.1'].includes(window.location.hostname);
        if (!isSecure) {
            console.warn('[SpeechManager] VAD requires HTTPS');
            this._log('vad:init:blocked', { reason: 'insecure_context' });
            return;
        }
        if (!navigator.mediaDevices?.getUserMedia) {
            console.warn('[SpeechManager] getUserMedia unavailable');
            this._log('vad:init:blocked', { reason: 'get_user_media_unavailable' });
            return;
        }

        try {
            this._log('vad:init:start', { has_preflight_stream: Boolean(preflightStream) });
            const vadAssetPath = typeof appUrl === 'function' ? appUrl('/static/js/vad/') : '/static/js/vad/';
            const runtimeUrl = await this._vadRuntimeUrl;
            let restoreGetUserMedia = null;
            const options = {
                baseAssetPath: vadAssetPath,
                onnxWASMBasePath: runtimeUrl ? { [VAD_RUNTIME_FILE]: runtimeUrl } : vadAssetPath,
                model: 'legacy',
                redemptionFrames: VAD_REDEMPTION_FRAMES,
                preSpeechPadFrames: VAD_PRE_PAD_FRAMES,
                onSpeechStart: () => this._onVADSpeechStart(),
                onSpeechEnd: (audio) => this._onVADSpeechEnd(audio),
                onVADMisfire: () => this._onVADMisfire(),
            };
            if (preflightStream) {
                options.stream = preflightStream;
                this._micStream = preflightStream;
            } else {
                const self = this;
                const origGUM = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
                restoreGetUserMedia = () => { navigator.mediaDevices.getUserMedia = origGUM; };
                navigator.mediaDevices.getUserMedia = async (constraints) => {
                    try {
                        const stream = await origGUM(constraints);
                        self._micStream = stream;
                        return stream;
                    } finally {
                        restoreGetUserMedia();
                    }
                };
            }

            try {
                this._vad = await window.vad.MicVAD.new(options);
            } finally {
                if (restoreGetUserMedia) restoreGetUserMedia();
            }
            this._vadReady = true;
            this.recordEvent('vad_init', { state: 'ready' });
            this._log('vad:init:ready');
            console.log('[SpeechManager] VAD ready');
        } catch (err) {
            console.warn('[SpeechManager] VAD init failed:', err);
            this._log('vad:init:error', {
                error_name: err?.name || 'unknown',
                error_message: err?.message || 'VAD init failed',
            });
            this._vad = null;
            this._vadReady = false;
            this.recordEvent('vad_init', { state: 'failed', reason: err?.message || 'unknown' });
        }
    }

    _onVADSpeechStart() {
        if (this._late) {
            this._late.soundStarted();
            return;
        }
        this._speechDetectedCount++;
        this._emit('speechStart');   // the patient's voice is on (AvatarBehaviour nods)
        if (this._vadFireTime === null) {
            this._vadFireTime = performance.now();
        }
        this.recordEvent('vad_fired', { count: this._speechDetectedCount });
        if (!this._transcribing) this._finalizer.speechStart();
    }

    _onVADSpeechEnd(audio) {
        if (this._late) {
            this._onLateSound(audio);
            return;
        }
        this.recordEvent('vad_speech_end');
        this._emit('speechEnd');
        if (this._transcribing) return;
        if (!audio || !audio.length) return;
        this._audioChunks.push(audio);
        this._finalizer.speechEnd(Math.round(audio.length / 16));
        // Short answers are sent at once, so only open answers gain from an early start.
        if (!SHORT_ANSWER_KINDS.includes(this._expectedAnswerKind)) this._startEarlyTranscript();
    }

    /**
     * Transcribe what was said so far during the silence that ends an answer. If the patient goes
     * on, the next speech end replaces it; nothing is used until the answer is final.
     */
    _startEarlyTranscript() {
        this._dropEarlyTranscript();
        const controller = new AbortController();
        const promise = this._requestTranscript(this._audioChunks, controller.signal)
            .catch(() => null); // failed or aborted: the final request tries again
        const early = { controller, promise };
        this._early = early;
        // Only while the patient is still silent: App starts the reply early (prefetch).
        promise.then(result => {
            const stillSilent = this._finalizer.state === TurnFinalizerState.POST_SPEECH_PAUSE;
            if (result?.text && this._early === early && stillSilent) this._emit('earlyTranscript', result);
        });
    }

    _dropEarlyTranscript() {
        if (this._early) this._early.controller.abort();
        this._early = null;
    }

    async _requestTranscript(chunks, signal) {
        const merged = new Float32Array(chunks.reduce((sum, a) => sum + a.length, 0));
        let off = 0;
        for (const chunk of chunks) { merged.set(chunk, off); off += chunk.length; }
        const wav = float32ToWav(merged);
        const audioBytes = wav.size || 0;
        if (audioBytes > 10 * 1024 * 1024) {
            throw new Error('audio_too_large');
        }
        const form = new FormData();
        form.append('audio', wav, 'audio.wav');
        form.append('language', this.lang.split('-')[0]);
        if (typeof conversationAPI !== 'undefined' && conversationAPI.getSessionId) {
            form.append('session_id', conversationAPI.getSessionId() || '');
        }
        if (typeof conversationAPI !== 'undefined' && conversationAPI.getPatientToken) {
            form.append('patient_token', conversationAPI.getPatientToken() || '');
        }

        const resp = await fetch(appUrl('/api/transcribe'), { method: 'POST', body: form, signal });
        if (!resp.ok) throw new Error(`transcribe ${resp.status}`);
        const { transcript, skip_phrase: skipPhrase } = await resp.json();
        return { text: (transcript || '').trim(), skipPhrase: Boolean(skipPhrase), audioBytes };
    }

    _onVADMisfire() {
        if (this._late) {
            this.recordEvent('late_speech', this._late.soundMisfired());
            return;
        }
        this.recordEvent('vad_misfire');
        this._emit('speechEnd');   // a sound too short to be speech: it has ended too
        this._finalizer.speechMisfire();
    }

    _onTurnIdlePrompt(snapshot) {
        this.recordEvent('listening_idle_prompt', snapshot);
        this._emit('listeningIdle', snapshot);
    }

    _onPostSpeechPrompt(snapshot) {
        this.recordEvent('post_speech_pause', snapshot);
        this._emit('postSpeechPause', snapshot);
    }

    _commitFinalizedAudio(snapshot = {}) {
        this._finalizationSnapshot = snapshot;
        this._turnEndedAt = performance.now();
        this._pauseVAD();
        this._transcribeAndFinish(snapshot);
    }

    /**
     * The answer has gone on to LUDI: listen on until LUDI's reply starts, to hear speech that comes
     * late (LateSpeech.js). Returns this listening window, for closeTurn().
     */
    holdTurn() {
        if (!this._vadReady || !this._vad) return null;
        this._late = new LateSpeech(this._turnEndedAt);
        this._vad.start();
        return this._late;
    }

    /** When the pause after the last answer ended (the answer went to transcription), or null. */
    turnEndedAt() {
        return this._turnEndedAt;
    }

    /** LUDI is asking for its reply: from now on, late speech is only logged. */
    replyRequested() {
        this._late?.requestReply();
    }

    /** Stop listening after the answer, unless that window has already closed (e.g. a new turn began). */
    closeTurn(late) {
        if (late && this._late === late) this._closeLateWindow();
    }

    _closeLateWindow() {
        if (!this._late) return;
        this._pauseVAD();
        this._late = null;
    }

    _onLateSound(audio) {
        const entry = this._late.soundEnded(Math.round((audio?.length || 0) / 16));
        this.recordEvent('late_speech', entry);
        if (entry.reason === 'speech' && this._canReopen()) this._reopen(audio, entry);
    }

    _canReopen() {
        return TURN_REOPEN_ENABLED && !this._late.replyRequested && this._reopenCount < MAX_REOPENS_PER_ANSWER
            && this._finalizer.state === TurnFinalizerState.COMMITTED
            && this.turnManager.getState() === TurnState.PROCESSING;
    }

    /** The patient went on before LUDI asked for its reply: the same answer goes on, with all its audio. */
    _reopen(audio, entry) {
        this._late = null; // a listening turn again: the VAD keeps running
        this._reopenCount += 1;
        this.turnManager.reopenUserTurn();
        this._audioChunks.push(audio);
        this._finalizer.reopen(Math.round(audio.length / 16));
        if (!SHORT_ANSWER_KINDS.includes(this._expectedAnswerKind)) this._startEarlyTranscript();
        this.recordEvent('turn_reopened', { count: this._reopenCount, after_turn_end_ms: entry.after_turn_end_ms });
        this._emit('reopened', {});
    }

    /** A sound is going on after the answer ended: it may be the patient going on (TurnHold.js). */
    isHearing() {
        return Boolean(this._late?.hearing);
    }

    /** Pause the VAD. It drops a sound it is hearing without an event, so that sound is logged here. */
    _pauseVAD() {
        if (this._late?.hearing) this.recordEvent('late_speech', this._late.soundCut());
        if (this._vadReady && this._vad) this._vad.pause();
    }

    _abortListening(snapshot = {}) {
        this._pauseVAD();
        this._dropEarlyTranscript();
        this._audioChunks = [];
        this.turnManager.reset();
        this.recordEvent('listening_aborted', snapshot);
        this._emit('listeningAborted', snapshot);
    }

    async _transcribeAndFinish(finalization = {}) {
        if (this.turnManager.getState() !== TurnState.USER_SPEAKING) return;
        if (this._audioChunks.length === 0) {
            this.turnManager.reset();
            this._emit('empty', { reason: 'no_audio', finalization });
            return;
        }
        this._transcribing = true;
        this._pauseVAD();

        const chunks = this._audioChunks.slice(); // kept until the next answer: this one may re-open
        const early = this._early; // always covers exactly these chunks
        this._early = null;
        const audioDurationMs = Math.round(chunks.reduce((sum, a) => sum + a.length, 0) / 16);

        const transcribeStartedAt = performance.now();
        const baseMetadata = {
            finalization_reason: finalization.reason || 'unknown',
            finalized_by: finalization.reason || 'unknown',
            vad_segment_count: finalization.vad_segment_count,
            speech_duration_ms: finalization.speech_duration_ms,
            time_to_first_speech_ms: finalization.time_to_first_speech_ms,
            post_speech_pause_ms: finalization.post_speech_pause_ms,
            turn_elapsed_ms: finalization.turn_elapsed_ms,
            idle_prompt_count: finalization.idle_prompt_count,
            audio_duration_ms: audioDurationMs,
        };
        this.recordEvent('transcribe_started', baseMetadata);
        this._emit('transcribing', {});
        try {
            const { text, skipPhrase, audioBytes } = (early && await early.promise)
                || await this._requestTranscript(chunks);

            this.recordEvent('transcribe_ended', {
                ...baseMetadata,
                status: 'ok',
                duration_ms: Math.round(performance.now() - transcribeStartedAt),
                transcript_words: text ? text.split(/\s+/).length : 0,
                audio_bytes: audioBytes,
                transcribe_result: text ? 'transcript' : 'empty_transcript'
            });
            this.recordEvent('listening_ended', {
                ...baseMetadata,
                transcript_words: text ? text.split(/\s+/).length : 0,
                audio_bytes: audioBytes,
                transcribe_result: text ? 'transcript' : 'empty_transcript'
            });
            if (text && this.turnManager.getState() === TurnState.USER_SPEAKING) {
                this._transcribing = false; // the finalizer stays committed: the answer may still re-open
                this.turnManager.endUserTurn();
                this._emit('complete', { transcript: text, skipPhrase });
            } else {
                this._endTranscribing();
                this.turnManager.reset();
                this._emit('empty', { reason: 'empty_transcript', finalization });
            }
        } catch (err) {
            this.recordEvent('transcribe_error', {
                ...baseMetadata,
                status: 'failed',
                duration_ms: Math.round(performance.now() - transcribeStartedAt),
                error_message: err?.message || 'Transcription failed',
                transcribe_result: 'failed'
            });
            this._endTranscribing();
            this.turnManager.reset();
            this._emit('empty', { reason: err?.message || 'transcribe_failed', finalization });
        }
    }

    /** Must run before 'empty' is emitted: that restarts listening, and a later reset would kill it. */
    _endTranscribing() {
        this._transcribing = false;
        this._finalizer.reset();
    }

    setLanguage(langCode) {
        this.lang = langCode;
    }

    setVoiceConfig(config) {
        this.voiceConfig = { ...this.voiceConfig, ...config };
    }

    // The kind of answer LUDI's last question expects (e.g. 'readiness' = yes/no)
    isVADReady() {
        return Boolean(this._vadReady && this._vad);
    }

    getExpectedAnswer() {
        return this._expectedAnswerKind;
    }

    setExpectedAnswer(kind) {
        this._expectedAnswerKind = kind || null;
    }

    startListening() {
        if (!this.turnManager.canUserSpeak()) return false;
        if (this._vadLoading) return false; // App listens as soon as it has loaded
        if (!this._vadReady) {
            this._emit('error', { type: 'vad_unavailable', message: 'Voice detection unavailable on this device.' });
            return false;
        }

        const isSecure = window.isSecureContext || ['localhost', '127.0.0.1'].includes(window.location.hostname);
        if (!isSecure) {
            this.turnManager.reset();
            this._emit('error', {
                type: 'insecure_context',
                message: 'Microphone access requires HTTPS. Please use the secure site.'
            });
            return false;
        }

        this._dropEarlyTranscript();
        this._audioChunks = [];
        this._transcribing = false;
        this._speechDetectedCount = 0;
        this._vadFireTime = null;

        if (!this.turnManager.startUserTurn()) return false;
        this._late = null; // a new answer: what the VAD hears now belongs to it
        this._reopenCount = 0;
        this._vad.start();

        this.recordEvent('listening_started');
        const shortAnswer = SHORT_ANSWER_KINDS.includes(this._expectedAnswerKind);
        this._finalizer.start({ postSpeechGraceMs: shortAnswer ? SHORT_ANSWER_GRACE_MS : TURN_POST_SPEECH_GRACE_MS });
        this._emit('listening', {});
        return true;
    }

    stopListening() {
        if (this._audioChunks.length > 0 && !this._transcribing) {
            this._finalizer.commit('manual_done');
        } else {
            this._finalizer.abort('user_cancel');
        }
    }

    /**
     * The pieces sent to the avatar, so it can start sooner: the first sentence on its own, and a long
     * first sentence cut once more at a comma. [text] when splitting would not help.
     */
    _speechParts(text) {
        if (!canSpeakFiller()) return [text];
        // The first piece ends at the first sentence end at least SPLIT_SPEECH_MIN_CHARS in, so a very
        // short sentence ("Thank you, Sam.") goes with the next one.
        const match = text.match(new RegExp(`^(.{${SPLIT_SPEECH_MIN_CHARS},}?[.!?])\\s+(.+)$`, 's'));
        const parts = match ? [match[1], match[2]] : [text];
        const first = parts[0];
        if (first.length <= SPLIT_LONG_SENTENCE_CHARS) return parts;
        const sentenceEnd = (first.match(/^.+?[.!?](\s|$)/s) || [first])[0].length;
        const comma = first.slice(0, sentenceEnd).match(new RegExp(`^(.{${SPLIT_CLAUSE_MIN_CHARS},}?,)\\s+`, 's'));
        if (!comma || sentenceEnd - comma[0].length < SPLIT_CLAUSE_REST_MIN_CHARS) return parts;
        return [comma[1], first.slice(comma[0].length), ...parts.slice(1)];
    }

    /**
     * Speak text and resolve when LUDI has finished. "Talk ended" also fires in any gap between queued
     * audios (a wait phrase, then the parts of the reply), so it only counts once none is left to start.
     */
    speak(text) {
        if (!text) return Promise.resolve();
        if (!this.turnManager.startSystemTurn()) {
            return Promise.reject(new Error('Cannot speak now'));
        }

        // After an answer, keep listening until the reply itself is heard, not a backchannel word queued
        // before it. The browser voice has no audio-start event, so it stops listening now.
        let queuedBefore = window.sitePalWaiting || 0;
        let lateTimer = null;
        if (this._late && canSpeakFiller()) {
            lateTimer = setTimeout(() => this._closeLateWindow(), QUEUED_SPEECH_TIMEOUT_MS);
        } else {
            this._pauseVAD();
            this._late = null;
        }

        const parts = this._speechParts(text);
        this.recordEvent('tts_started', { first_part_chars: parts[0].length });
        this._speakStartTime = performance.now();
        this._emit('speakStart', { text });

        return new Promise((resolve) => {
            let giveUpTimer = null;
            let finished = false;
            let firstAudio = true;
            const finish = (notify = true) => {
                if (finished) return;
                finished = true;
                clearTimeout(giveUpTimer);
                clearTimeout(lateTimer);
                this._closeLateWindow();
                window.sitePalWaiting = 0;
                document.removeEventListener('sitePalAudioStarted', onAudioStart);
                document.removeEventListener('sitePalTalkEnded', onEnd);
                document.removeEventListener('sitePalAudioError', onError);
                this._speakEndTime = performance.now();
                this.recordEvent('tts_ended');
                this.turnManager.endSystemTurn();
                setTimeout(() => {
                    if (notify) this._emit('speakEnd', { text });
                    resolve();
                }, 400);
            };
            const onAudioStart = () => {
                clearTimeout(giveUpTimer);
                if (queuedBefore > 0) {
                    queuedBefore -= 1; // a backchannel word queued before this reply
                    return;
                }
                if (firstAudio) {
                    firstAudio = false;
                    clearTimeout(lateTimer);
                    this._closeLateWindow();
                    this.recordEvent('reply_audio_started');
                    this._emit('replyAudioStarted');
                }
            };
            // The reply is already on screen, so on an error or a stall LUDI stops waiting and listens again.
            const onError = () => {
                this.recordEvent('reply_audio_error');
                if (typeof stopSpeakText === 'function') stopSpeakText();
                finish();
            };
            const onEnd = () => {
                clearTimeout(giveUpTimer);
                if (window.sitePalWaiting > 0) {
                    giveUpTimer = setTimeout(onError, QUEUED_SPEECH_TIMEOUT_MS);
                } else {
                    finish();
                }
            };
            document.addEventListener('sitePalAudioStarted', onAudioStart);
            document.addEventListener('sitePalTalkEnded', onEnd);
            document.addEventListener('sitePalAudioError', onError);
            const sitePal = canSpeakFiller(); // the browser voice has no audio-start event to wait for
            parts.forEach(part => speakText(part));
            // SitePal sometimes never starts the audio: stop waiting instead of freezing the interview.
            if (sitePal) giveUpTimer = setTimeout(onError, QUEUED_SPEECH_TIMEOUT_MS);
        });
    }

    recordEvent(type, metadata = {}) {
        this._turnEvents.push({ type, ts: Math.round(performance.now()), metadata });
    }

    consumeTurnEvents() {
        const events = this._turnEvents.slice();
        this._turnEvents = [];
        return events;
    }

    getResponseLatency() {
        if (this._speakEndTime === null || this._vadFireTime === null) return null;
        return Math.round(this._vadFireTime - this._speakEndTime);
    }

    getLastSpeakEndTime() {
        return this._speakEndTime;
    }

    getLastTtsDuration() {
        if (this._speakStartTime === null || this._speakEndTime === null) return null;
        return Math.round(this._speakEndTime - this._speakStartTime);
    }

    pauseListening() {
        this._finalizer.abort('user_cancel');
        this._audioChunks = [];
        this._pauseVAD();
        if (this.turnManager.getState() === TurnState.USER_SPEAKING) {
            this.turnManager.reset();
        }
    }

    stopSpeaking() {
        if (typeof stopSpeakText === 'function') {
            try { stopSpeakText(); } catch (_) {}
        }
        document.dispatchEvent(new Event('sitePalTalkEnded'));
    }

    destroy() {
        this._finalizer.abort('destroy');
        if (this._vad) {
            try { this._vad.pause(); } catch (_) {}
            try { this._vad.destroy(); } catch (_) {}
            this._vad = null;
            this._vadReady = false;
        }
        this._stopMicStream();
    }

    on(event, callback) {
        if (!this.listeners[event]) this.listeners[event] = [];
        this.listeners[event].push(callback);
    }

    off(event, callback) {
        if (!this.listeners[event]) return;
        this.listeners[event] = this.listeners[event].filter(cb => cb !== callback);
    }

    once(event, callback) {
        const wrapper = (data) => {
            this.off(event, wrapper);
            callback(data);
        };
        this.on(event, wrapper);
    }

    _emit(event, data) {
        if (this.listeners[event]) this.listeners[event].forEach(cb => cb(data));
    }
}
