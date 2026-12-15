/**
 * App - Main orchestration layer for transplant donor-page interviews.
 */

class App {
    constructor() {
        this.micrositeUrl = '';
        this.photoPollingInterval = null;
        this.photoPollingErrors = 0;
        this.lastPhotoCount = 0;
        this.pendingPhotoReplaceFilename = '';
        this.generationInProgress = false;
        this.conversationActive = false;
        this._lastSpokenText = '';
        this._emptyCount = 0;
        this._paused = false;
        this._agentPaused = false;
        this._speechActivated = false;
        this._retryCount = 0;
        this._typedStartedAt = null;
        this._typedEvents = [];
        this._startupReady = false;
        this._startupInProgress = false;
        this._startupStartedAt = null;
        this._startupTimeoutHandle = null;
        this._replyPending = false;
    }

    async init() {
        ui.init();
        this._setupTurnStateHandlers();
        this._setupSpeechHandlers();
        this._setupUIEvents();
        // The interview starts from the avatar picker's Start button (AvatarPicker.js).
    }

    _setupTurnStateHandlers() {
        turnManager.on('stateChange', ({ from, to }) => {
            console.log(`Turn: ${from} -> ${to}`);
        });

        turnManager.on(TurnState.IDLE, () => {
            if (!this._agentPaused && !this._paused) ui.showIdle();
        });
        turnManager.on(TurnState.USER_SPEAKING, () => {
            ui.showListening();
            ui.hideRepeatButton();
        });
        turnManager.on(TurnState.PROCESSING, () => {
            ui.showProcessing();
            ui.hideRepeatButton();
        });
        turnManager.on(TurnState.SYSTEM_SPEAKING, () => ui.showSpeaking());
    }

    _setupSpeechHandlers() {
        speechManager.on('transcript', ({ full }) => ui.showTranscript(full, false));

        // Start the reply during the listening pause; the server drops it if the patient goes on.
        speechManager.on('earlyTranscript', ({ text, skipPhrase, declined }) => {
            if (dictation.active || skipPhrase || STREAM_REPLIES || this._replyPending) return;
            const word = backchannel.decide({ declined });
            speechManager.recordEvent('prefetch_sent', { words: text.split(/\s+/).length });
            conversationAPI.prefetch(text, word ? { backchannel: word } : {}).catch(() => {});
        });

        speechManager.on('complete', async ({ transcript, skipPhrase, declined }) => {
            if (dictation.active) return;
            this._emptyCount = 0;
            ui.showTranscript(transcript, false);
            // LUDI says a short phrase while the reply is prepared (Backchannel.js).
            const phrase = (skipPhrase || STREAM_REPLIES) ? '' : backchannel.say({ declined });
            await this._processUserInput(transcript, 'voice', phrase ? { backchannel: phrase } : {});
        });

        speechManager.on('empty', async ({ reason } = {}) => {
            if (dictation.active) return;
            this._emptyCount++;
            this._retryCount++;
            if (reason === 'user_cancel') {
                ui.showPaused();
                return;
            }
            if (this.conversationActive && !this._paused && this._emptyCount < 2 && reason !== 'audio_too_large') {
                ui.setStatus(T("I didn't catch that clearly. I'll keep listening; you can also type your answer."));
                speechManager.startListening();
            } else {
                this._emptyCount = 0;
                const message = reason === 'audio_too_large'
                    ? T('That answer was longer than this recorder can send at once. Please try again in a shorter response, or type your answer.')
                    : T("I didn't catch that clearly. Please try speaking again, or type your answer.");
                ui.setStatus(message);
                ui.showIdle();
            }
        });

        speechManager.on('listeningIdle', () => {
            ui.showListeningIdle();
            if (SHOW_HELPER_TEXT) ui.setStatus(T('Still listening. Take your time.'));
        });

        speechManager.on('postSpeechPause', () => {
            ui.showPostSpeechPause();
            if (SHOW_HELPER_TEXT) ui.setStatus(T('I am listening in case you want to add more.'));
        });

        speechManager.on('listeningAborted', ({ reason } = {}) => {
            if (dictation.active) return;
            if (reason === 'max_wait_for_speech' && SHOW_HELPER_TEXT) {
                ui.setStatus(T('I paused listening so the microphone would not stay open too long. Tap the mic or type below when ready.'));
            }
            ui.showIdle();
        });

        speechManager.on('transcribing', () => {
            ui.showTranscribing();
        });

        speechManager.on('speakStart', ({ text }) => {
            ui.showSpeaking();
            if (text) ui.showMessageAnimated(text);
        });

        speechManager.on('speakEnd', () => {
            ui.stopMessageAnimation();
            ui.setStatus('');
            if (this._agentPaused) {
                ui.showPaused();
            } else {
                if (this._lastSpokenText) ui.showRepeatButton();
                if (this.conversationActive && !this._paused) {
                    speechManager.startListening();
                } else {
                    ui.showIdle();
                }
            }
        });


        speechManager.on('error', ({ type, message }) => {
            console.error('Speech error:', type, message);
            if (dictation.active) return;
            if (type !== 'no-speech' && type !== 'aborted') {
                ui.setStatus(T(message || "I had a little trouble with the microphone. You can try again or type your answer."));
            }
            turnManager.reset();
        });

        dictation.bind();
    }

    _setupUIEvents() {
        const micBtn = document.getElementById('micBtn');
        if (micBtn) micBtn.addEventListener('click', () => this.toggleMic());

        const input = document.getElementById('input');
        if (input) {
            input.addEventListener('input', () => this._markTypedStarted(input.value));
            input.addEventListener('keypress', (e) => {
                if (e.key === 'Enter') this.sendTextInput();
            });
        }

        const sendBtn = document.getElementById('sendBtn');
        if (sendBtn) sendBtn.addEventListener('click', () => this.sendTextInput());

        const skipQuestionBtn = document.getElementById('skipQuestionBtn');
        if (skipQuestionBtn) skipQuestionBtn.addEventListener('click', () => this.skipCurrentQuestion());

        document.getElementById('conversationToggleBtn')?.addEventListener('click', () => ui.toggleConversationPanel());

        document.getElementById('restartBtn')?.addEventListener('click', () => this._openRestartDialog());
        document.getElementById('continueInterviewBtn')?.addEventListener('click', () => this._closeRestartDialog());
        document.getElementById('confirmRestartBtn')?.addEventListener('click', () => this._restartConversation());
        document.getElementById('restartDialog')?.addEventListener('cancel', (event) => {
            event.preventDefault();
            this._closeRestartDialog();
        });

        const photoInput = document.getElementById('photoInput');
        if (photoInput) photoInput.addEventListener('change', () => this.uploadPhoto());
        document.querySelectorAll('.photo-section .photo-slot').forEach(slot => {
            slot.addEventListener('click', (e) => {
                this.pendingPhotoReplaceFilename = slot.dataset.filename || '';
                photoInput?.click();
            });
            slot.addEventListener('keydown', (e) => {
                if (!['Enter', ' '].includes(e.key)) return;
                e.preventDefault();
                this.pendingPhotoReplaceFilename = slot.dataset.filename || '';
                photoInput?.click();
            });
        });

        const generateBtn = document.getElementById('generateBtn');
        if (generateBtn) generateBtn.addEventListener('click', () => this.generate());

        const continueWithPhotosBtn = document.getElementById('continueWithPhotosBtn');
        if (continueWithPhotosBtn) {
            continueWithPhotosBtn.addEventListener('click', () => this.continueWithPartialPhotos());
        }

        const publishBtn = document.getElementById('publishBtn');
        if (publishBtn) publishBtn.addEventListener('click', () => this.publish());

        const reviseDraftBtn = document.getElementById('reviseDraftBtn');
        if (reviseDraftBtn) reviseDraftBtn.addEventListener('click', () => this.reviseDraft());
        // "Other": the patient says the change; it fills the box and updates the preview.
        const speakChangeBtn = document.getElementById('speakChangeBtn');
        if (speakChangeBtn) speakChangeBtn.addEventListener('click', () => {
            readAloud.stop();
            dictation.toggle(speakChangeBtn, (text) => {
                document.getElementById('revisionInstruction').value = text;
                this.reviseDraft();
            });
        });
        document.querySelectorAll('.revision-preset[data-instruction]').forEach((button) => {
            button.addEventListener('click', () => this.reviseDraft(button.dataset.instruction));
        });

        const copyBtn = document.getElementById('copyLinkBtn');
        if (copyBtn) copyBtn.addEventListener('click', () => this.copyLink());

        const unpublishBtn = document.getElementById('unpublishBtn');
        if (unpublishBtn) unpublishBtn.addEventListener('click', () => this.unpublish());

        const repeatBtn = document.getElementById('repeatBtn');
        if (repeatBtn) repeatBtn.addEventListener('click', () => {
            speechManager.recordEvent('repeat_clicked');
            this.repeatLastMessage();
        });

        window.addEventListener('pageshow', () => this.refreshPhotoStatusIfVisible());
        window.addEventListener('focus', () => this.refreshPhotoStatusIfVisible());
        document.addEventListener('visibilitychange', () => {
            if (!document.hidden) this.refreshPhotoStatusIfVisible();
        });

        const beginBtn = document.getElementById('beginBtn');
        if (beginBtn) beginBtn.addEventListener('click', () => {
            if (!this._startupReady) {
                this.startConversation();
                return;
            }
            this.beginInterview();
        });
    }

    _waitForSitePal(timeoutMs = 15000) {
        if (window.sitePalReady) return Promise.resolve();
        return new Promise((resolve) => {
            const timer = setTimeout(() => {
                document.removeEventListener('sitePalReady', onReady);
                resolve();
            }, timeoutMs);
            const onReady = () => {
                clearTimeout(timer);
                resolve();
            };
            document.addEventListener('sitePalReady', onReady, { once: true });
        });
    }

    async startConversation() {
        if (this._startupInProgress) return;
        this._startupInProgress = true;
        this._startupReady = false;
        const avatarProfile = window.AVATAR_PROFILE || {};
        speechManager.setLanguage((LANG_CONFIG[window.APP_LANG] || LANG_CONFIG.en).recognition);
        speechManager.setVoiceConfig({
            lang: window.APP_LANG,
            gender: avatarProfile.gender || 'female'
        });

        ui.hideConversation();
        ui.showBeginOverlay();
        ui.setBeginLoading(true, T('Loading Ludi...'));
        ui.showMicPreflight('checking', T('Getting Ludi ready...'), T('Connecting to your interview session and avatar.'));
        ui.setStatus(T('Loading...'));
        this._startupStartedAt = performance.now();

        try {
            const urlParams = new URLSearchParams(window.location.search);
            const avatarId = window.AVATAR_ID || urlParams.get('avatar') || 'black_female';
            const participantCode = sessionStorage.getItem('participantCode');
            const startupTimeoutMs = 25000;
            // Ask for the microphone while the session loads; beginInterview waits for the answer.
            this._micCheckStartedAt = Math.round(performance.now());
            this._micCheck = speechManager.preflightMicrophone();
            const [data] = await Promise.all([
                conversationAPI.startSession(window.APP_LANG, avatarId, participantCode, startupTimeoutMs),
                this._waitForSitePal()
            ]);
            const elapsedMs = this._startupStartedAt === null ? null : Math.max(0, Math.round(performance.now() - this._startupStartedAt));
            console.info('[microsite] startup ready', { elapsedMs, avatarId });

            this.conversationActive = false;
            this._paused = false;
            this._lastSpokenText = data.prompt;
            speechManager.setExpectedAnswer(data.expected_answer_kind);
            this._startupReady = true;
            ui.updateProgress(data.progress);
            ui.clearMessage();
            ui.setStatus('');
            // The Start tap on the avatar page usually lets this page play sound, so begin right away.
            // If the browser still blocks audio, fall back to a single Begin button.
            if (this._audioAllowed()) {
                this.beginInterview();
            } else {
                ui.showMicPreflight('ready', T('Ludi is ready.'), T('Tap begin interview when you are ready.'));
                ui.setBeginLoading(false, T('Begin interview'));
                ui.showBeginOverlay();
            }
        } catch (err) {
            const elapsedMs = this._startupStartedAt === null ? null : Math.max(0, Math.round(performance.now() - this._startupStartedAt));
            console.warn('[microsite] startup failed', { elapsedMs, error: err?.message || String(err) });
            this._startupReady = false;
            ui.setBeginLoading(false, T('Retry loading Ludi'));
            ui.showMicPreflight(
                'error',
                T('Could not load Ludi.'),
                err?.message === 'Session loading timed out.'
                    ? T('The server took too long to respond. Check the connection and tap retry.')
                    : T('Check the connection and tap retry.')
            );
            ui.setStatus('');
            console.error(err);
        } finally {
            this._startupInProgress = false;
            this._startupStartedAt = null;
            if (this._startupTimeoutHandle) {
                clearTimeout(this._startupTimeoutHandle);
                this._startupTimeoutHandle = null;
            }
        }
    }

    _audioAllowed() {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (!Ctx) return false;
        const ctx = new Ctx();
        const allowed = ctx.state === 'running';
        ctx.close();
        return allowed;
    }

    async beginInterview() {
        if (!this._startupReady) {
            await this.startConversation();
            return;
        }
        if (this._speechActivated) return;
        this._speechActivated = true;
        ui.setBeginLoading(true, T('Checking microphone...'));
        ui.clearMessage();
        ui.setStatus('');
        ui.showMicPreflight('checking', T('Checking microphone...'), T('Please allow microphone access if your browser asks.'));

        try {
            const startedAt = this._micCheck ? this._micCheckStartedAt : Math.round(performance.now());
            const preflight = await (this._micCheck || speechManager.preflightMicrophone());
            this._micCheck = null; // a retry checks again
            console.info('[microsite] mic preflight result', preflight.metadata);
            this._recordClientEvents([
                { type: 'mic_preflight_started', ts: startedAt },
                { type: 'mic_preflight_result', ts: Math.round(performance.now()), metadata: preflight.metadata }
            ]);

            if (!preflight.ok) {
                throw this._microphonePreflightError(preflight.metadata);
            }

            ui.showMicPreflight('ready', T('Microphone ready.'), this._microphoneReadyDetail(preflight.metadata));
            console.info('[microsite] initializing VAD', {
                preflight_status: preflight.metadata?.status,
                track_state: preflight.metadata?.active_track_state,
                audioinput_count: preflight.metadata?.audioinput_count,
            });
            // Voice detection can take seconds to load, so it gets ready while LUDI is greeting.
            speechManager.initVAD(preflight.stream).then(() => this._listenIfWaiting());
            this.conversationActive = true;
            this._paused = false;
            ui.showConversation();
            document.getElementById('restartRow').style.display = 'block';
            ui.setStatus('');
            const greeting = speechManager.speak(this._lastSpokenText);
            backchannel.preloadShared();
            await greeting;
        } catch (err) {
            console.error('Failed to begin interview:', err, {
                userMessage: err?.userMessage,
                userDetail: err?.userDetail,
            });
            this._speechActivated = false;
            this.conversationActive = false;
            ui.showBeginOverlay();
            ui.setBeginLoading(false);
            ui.showMicPreflight(
                'error',
                err.userMessage || T('Microphone is not ready.'),
                err.userDetail || T('You can fix microphone access and try again, or type your answers after starting.')
            );
            ui.setStatus('');
        }
    }

    /** Voice detection is ready: if LUDI has already finished talking, start listening now. */
    _listenIfWaiting() {
        if (this.conversationActive && !this._paused && !this._agentPaused) speechManager.startListening();
    }

    async _recordClientEvents(events) {
        try {
            await conversationAPI.sendClientEvents(events);
        } catch (err) {
            console.warn('Failed to save client diagnostics:', err);
        }
    }

    _microphoneReadyDetail(metadata = {}) {
        const parts = [];
        if (metadata.active_track_label) parts.push(T('Using: {label}', { label: metadata.active_track_label }));
        if (metadata.audioinput_count !== undefined) parts.push(`${metadata.audioinput_count} audio input(s) found`);
        if (metadata.bluetooth_input_detected) parts.push(T('Bluetooth input detected'));
        return parts.join(' · ');
    }

    _microphonePreflightError(metadata = {}) {
        const err = new Error(metadata.status || 'microphone_preflight_failed');
        const name = metadata.error_name || metadata.status || 'microphone_preflight_failed';
        const messages = {
            insecure_context: [
                T('Microphone requires the secure site.'),
                T('Open the HTTPS version of the page, then try again.')
            ],
            speech_recognition_unsupported: [
                T('Speech recognition is not supported in this browser.'),
                T('Use Chrome on the tablet, or type answers instead.')
            ],
            get_user_media_unsupported: [
                T('This browser cannot request microphone access.'),
                T('Use Chrome on the tablet, or type answers instead.')
            ],
            no_live_audio_track: [
                T('No active microphone was detected.'),
                T('Check that the tablet or Bluetooth microphone is connected, then try again.')
            ],
            failed: [
                name === 'NotAllowedError' ? T('Microphone permission is blocked.') : T('Microphone check failed.'),
                name === 'NotAllowedError'
                    ? T('Allow microphone access for this site in the browser settings, then try again.')
                    : `${metadata.error_message || T('Check the microphone connection and try again.')}${metadata.error_name ? ` (${metadata.error_name})` : ''}`
            ]
        };
        const [userMessage, userDetail] = messages[metadata.status] || messages.failed;
        err.userMessage = userMessage;
        err.userDetail = userDetail;
        return err;
    }

    toggleMic() {
        const state = turnManager.getState();

        if (!this._speechActivated && this.conversationActive) {
            this.beginInterview();
            return;
        }

        if (state === TurnState.SYSTEM_SPEAKING) {
            this._agentPaused = true;
            speechManager.recordEvent('pause_clicked');
            ui.showPaused();
            speechManager.stopSpeaking();
            return;
        }

        if (this._agentPaused) {
            if (this._replyPending) return;
            this._agentPaused = false;
            speechManager.recordEvent('resume_clicked');
            speechManager.speak(this._lastSpokenText);
            return;
        }

        if (state === TurnState.USER_SPEAKING) {
            if (speechManager._vadReady) {
                speechManager.stopListening();
            } else {
                this._paused = true;
                speechManager.pauseListening();
                ui.showPaused();
            }
            return;
        }

        if (state !== TurnState.IDLE) return;

        if (this._paused) {
            this._paused = false;
            speechManager.recordEvent('resume_clicked');
            ui.showResumed();
            if (this.conversationActive) speechManager.startListening();
        } else if (this.conversationActive) {
            this._paused = true;
            speechManager.recordEvent('pause_clicked');
            speechManager.pauseListening();
            ui.showPaused();
        } else {
            speechManager.startListening();
        }
    }

    async sendTextInput() {
        const input = document.getElementById('input');
        const text = input.value.trim();
        if (!text) return;

        if (!conversationAPI.getSessionId()) {
            ui.setStatus(T('No active session. Please refresh.'));
            return;
        }

        const state = turnManager.getState();
        if ([TurnState.PROCESSING, TurnState.SYSTEM_SPEAKING].includes(state)) {
            ui.setStatus(T('Please wait for Ludi to finish.'));
            return;
        }
        if (state === TurnState.USER_SPEAKING) speechManager.pauseListening();

        ui.clearTranscript();
        ui.showProcessing();
        this._markTypedSent();
        await this._processUserInput(text, 'typed');
    }

    async skipCurrentQuestion() {
        if (!this.conversationActive || !conversationAPI.getSessionId()) return;
        if (!window.confirm(T('Skip this question and move to the next part of your story?'))) return;

        const state = turnManager.getState();
        if ([TurnState.PROCESSING, TurnState.SYSTEM_SPEAKING].includes(state)) return;
        if (state === TurnState.USER_SPEAKING) speechManager.pauseListening();

        speechManager.recordEvent('skip_clicked');
        ui.clearTranscript();
        ui.showProcessing();
        await this._processUserInput('[skip]', 'typed', { skip_requested: true });
    }

    _markTypedStarted(value) {
        if (!value || this._typedStartedAt !== null) return;
        this._typedStartedAt = performance.now();
        this._typedEvents.push({ type: 'typed_started', ts: Math.round(this._typedStartedAt) });
    }

    _markTypedSent() {
        const now = performance.now();
        if (this._typedStartedAt === null) {
            this._typedStartedAt = now;
            this._typedEvents.push({ type: 'typed_started', ts: Math.round(now) });
        }
        this._typedEvents.push({ type: 'typed_sent', ts: Math.round(now) });
    }

    _durationBetween(events, startType, endType) {
        const start = [...events].reverse().find(e => e.type === startType);
        const end = [...events].reverse().find(e => e.type === endType);
        if (!start || !end) return null;
        return Math.max(0, Math.round(end.ts - start.ts));
    }

    _buildTurnMetadata(inputModality, extra = {}) {
        const speechEvents = speechManager.consumeTurnEvents();
        const typedEvents = this._typedEvents.slice();
        const events = [...speechEvents, ...typedEvents];
        const typedStarted = typedEvents.find(e => e.type === 'typed_started');
        const typedSent = [...typedEvents].reverse().find(e => e.type === 'typed_sent');
        const speakEnd = speechManager.getLastSpeakEndTime();
        let responseLatency = inputModality === 'voice'
            ? speechManager.getResponseLatency()
            : null;
        let answerDuration = inputModality === 'voice'
            ? this._durationBetween(events, 'listening_started', 'listening_ended')
            : null;

        if (inputModality === 'typed' && typedSent) {
            const responsePoint = typedStarted || typedSent;
            responseLatency = speakEnd === null ? null : Math.max(0, Math.round(responsePoint.ts - speakEnd));
            answerDuration = typedStarted ? Math.max(0, Math.round(typedSent.ts - typedStarted.ts)) : 0;
        }

        const metadata = {
            input_modality: inputModality,
            response_latency_ms: responseLatency,
            answer_duration_ms: answerDuration,
            speech_confidence: inputModality === 'voice' ? speechManager.getSpeechConfidence() : null,
            client_sent_at: new Date().toISOString(),
            retry_count: this._retryCount,
            tts_duration_ms: speechManager.getLastTtsDuration(),
            events,
            ...extra
        };

        this._retryCount = 0;
        this._typedStartedAt = null;
        this._typedEvents = [];
        return metadata;
    }

    async _processUserInput(text, inputModality = 'unknown', metadataExtra = {}) {
        if (!conversationAPI.getSessionId()) {
            ui.setStatus(T('No active session.'));
            ui.showIdle();
            return;
        }

        if (this._replyPending) return;
        this._replyPending = true;
        let streamedAck = '';
        let streamDone = null;
        const requestStarted = performance.now();
        try {
            ui.hideRepeatButton();
            this._lastSpokenText = '';
            ui.clearMessage();

            const onAck = STREAM_REPLIES ? ack => {
                speechManager.recordEvent('stream_ack_received', { duration_ms: Math.round(performance.now() - requestStarted) });
                if (this._paused || this._agentPaused || !window.sitePalReady || !turnManager.canSystemSpeak()) return;
                backchannel.stop();
                streamedAck = ack;
                streamDone = speechManager.speak(ack, { keepOpen: true });
                streamDone.catch(() => {});
            } : null;
            const data = await conversationAPI.sendMessage(text, this._buildTurnMetadata(inputModality, metadataExtra), onAck)
                .finally(() => backchannel.stop());
            this._replyPending = false;
            if (STREAM_REPLIES) speechManager.recordEvent('stream_reply_received', { duration_ms: Math.round(performance.now() - requestStarted) });
            this._lastSpokenText = data.prompt;
            speechManager.setExpectedAnswer(data.expected_answer_kind);
            ui.updateProgress(data.progress);
            ui.showMessage(data.prompt);
            ui.setStatus('');

            if (document.getElementById('restartDialog')?.open) {
                speechManager.cancelStreamedReply();
                this._restartResumeMode = data.phase === 'PHOTOS' ? 'photos' : 'repeat';
                turnManager.reset();
                return;
            }

            if (streamDone) {
                if (this._agentPaused || this._paused) return;
                // The server commits the early acknowledgement into the final reply.
                // If that contract is broken, stop rather than repeat it or guess.
                if (!data.prompt.startsWith(streamedAck)) throw new Error('Streamed acknowledgement mismatch');
                if (data.phase === 'PHOTOS') this.conversationActive = false;
                if (!speechManager.completeStreamedReply(data.prompt.slice(streamedAck.length).trim())) {
                    this._agentPaused = true;
                    ui.showPaused();
                    return;
                }
                await streamDone;
                if (data.phase === 'PHOTOS' && !this._agentPaused && !this._paused) this.startPhotoFlow();
                return;
            }

            if (this._paused || this._agentPaused) return;

            if (data.phase === 'PHOTOS') {
                this.conversationActive = false;
                await speechManager.speak(data.prompt);
                this.startPhotoFlow();
                return;
            }

            await speechManager.speak(data.prompt);
        } catch (err) {
            speechManager.cancelStreamedReply();
            ui.setStatus(T('Failed to send. Please try again.'));
            console.error(err);
            ui.showIdle();
            turnManager.reset();
        } finally {
            this._replyPending = false;
        }
    }

    async startPhotoFlow() {
        ui.updatePhase('PHOTOS');
        speechManager.destroy();

        try {
            const qrData = await conversationAPI.getQRCode();
            ui.setQRCode(qrData.qr_image, qrData.upload_url);
            ui.updatePhotoProgress(0, 3);
            ui.setPhotoStatus(T('Scan the QR code with your phone, or upload photos from this device. This page will update automatically.'), 'info');
            this.startPhotoPolling();
        } catch (err) {
            console.error('Failed to get QR code:', err);
            ui.setPhotoStatus(T('Could not create the phone upload link. You can still upload photos from this device.'), 'error');
        }
    }

    startPhotoPolling() {
        if (this.photoPollingInterval) return;
        this.photoPollingErrors = 0;

        this.photoPollingInterval = setInterval(async () => {
            try {
                const status = await conversationAPI.getPhotoStatus();
                this.photoPollingErrors = 0;
                ui.updatePhotoProgress(status.photo_count, status.max_photos);
                const photoItems = status.photo_items || (status.photos || []).map((url) => ({ url }));
                photoItems.forEach((item, index) => ui.showPhotoSlot(index, item));

                if (status.ready) {
                    this.stopPhotoPolling();
                    ui.showGenerateSection();
                    ui.setPhotoStatus(T('All photos are received. Review each photo slot, then draft your page.'), 'success');
                    ui.setStatus(T('Review the photo slots, then draft your page.'));
                } else if ((status.photo_count || 0) > this.lastPhotoCount) {
                    ui.setPhotoStatus(T(status.photo_count === 1 ? '{count} photo received. You can add more or continue with fewer.' : '{count} photos received. You can add more or continue with fewer.', { count: status.photo_count }), 'success');
                } else if ((status.photo_count || 0) === 0) {
                    ui.setPhotoStatus(T('Waiting for photos. If you uploaded from your phone, keep this desktop page open.'), 'info');
                } else {
                    ui.setPhotoStatus(T(status.photo_count === 1 ? '{count} photo received. Add more photos or continue with the uploaded photos.' : '{count} photos received. Add more photos or continue with the uploaded photos.', { count: status.photo_count }), 'info');
                }
                this.lastPhotoCount = status.photo_count || 0;
            } catch (err) {
                console.error('Photo polling error:', err);
                this.photoPollingErrors += 1;
                if (this.photoPollingErrors >= 3) {
                    ui.setPhotoStatus(T('I cannot check for new phone uploads right now. You can still upload from this device, or refresh the page if needed.'), 'error');
                } else {
                    ui.setPhotoStatus(T('Still checking for phone uploads...'), 'info');
                }
            }
        }, 3000);
    }

    async refreshPhotoStatusIfVisible() {
        const photoSection = document.getElementById('photoSection');
        if (!photoSection?.classList.contains('visible')) return;

        try {
            const status = await conversationAPI.getPhotoStatus();
            this.photoPollingErrors = 0;
            ui.updatePhotoProgress(status.photo_count, status.max_photos);
            const photoItems = status.photo_items || (status.photos || []).map((url) => ({ url }));
            photoItems.forEach((item, index) => ui.showPhotoSlot(index, item));

            if (status.ready) {
                this.stopPhotoPolling();
                ui.showGenerateSection();
                ui.setPhotoStatus(T('All photos are received. Review each photo slot, then draft your page.'), 'success');
                ui.setStatus(T('Review the photo slots, then draft your page.'));
            } else if ((status.photo_count || 0) > 0) {
                this.startPhotoPolling();
                ui.setPhotoStatus(T(status.photo_count === 1 ? '{count} photo received. Add more photos or continue with the uploaded photos.' : '{count} photos received. Add more photos or continue with the uploaded photos.', { count: status.photo_count }), 'info');
            }
            this.lastPhotoCount = status.photo_count || 0;
        } catch (err) {
            console.error('Photo status refresh failed:', err);
        }
    }

    stopPhotoPolling() {
        if (this.photoPollingInterval) {
            clearInterval(this.photoPollingInterval);
            this.photoPollingInterval = null;
        }
    }

    async uploadPhoto() {
        const fileInput = document.getElementById('photoInput');
        const files = Array.from(fileInput.files || []);
        if (!files.length) return;
        const replaceFilename = this.pendingPhotoReplaceFilename;
        const selectedFiles = replaceFilename ? files.slice(0, 1) : files;

        try {
            let latest = null;
            for (const [index, file] of selectedFiles.entries()) {
                const action = replaceFilename ? T('Replacing photo') : T('Uploading photo {number} of {total}', { number: index + 1, total: selectedFiles.length });
                ui.setPhotoStatus(`${action}...`, 'info');
                latest = await conversationAPI.uploadPhoto(file, 'desktop', { replaceFilename });
                if (latest.status === 'ok') {
                    const photoItems = latest.photo_items || [];
                    if (photoItems.length) {
                        photoItems.forEach((item, index) => ui.showPhotoSlot(index, item));
                    } else {
                        ui.showPhotoSlot(latest.photo_count - 1, URL.createObjectURL(file));
                    }
                    ui.updatePhotoProgress(latest.photo_count, latest.max_photos || 3);
                }
                if (latest.ready) break;
            }
            if (latest?.ready) {
                this.stopPhotoPolling();
                ui.showGenerateSection();
                ui.setPhotoStatus(T('All photos are received. Review each photo slot, then draft your page.'), 'success');
                ui.setStatus(T('Review the photo slots, then draft your page.'));
            } else if (latest?.replaced) {
                ui.setPhotoStatus(T('Photo replaced. Review the photo slots before drafting your page.'), 'success');
            } else if (latest?.photo_count) {
                ui.setPhotoStatus(T(latest.photo_count === 1 ? '{count} photo received. Add more photos or continue with the uploaded photos.' : '{count} photos received. Add more photos or continue with the uploaded photos.', { count: latest.photo_count }), 'success');
            }
        } catch (err) {
            ui.setPhotoStatus(T('Upload failed: {error}', { error: T(err.message) }), 'error');
            ui.setStatus(T('Upload failed: {error}', { error: T(err.message) }));
            console.error(err);
        }
        fileInput.value = '';
        this.pendingPhotoReplaceFilename = '';
    }

    collectPhotoMetadata() {
        return Array.from(document.querySelectorAll('.photo-section .photo-slot.filled'))
            .map((slot, index) => ({
                stored_filename: slot.dataset.filename,
                photo_role: slot.dataset.role || ['before', 'during', 'hope'][index] || 'general',
                display_order: index
            }))
            .filter(item => item.stored_filename);
    }

    async savePhotoMetadata() {
        const photos = this.collectPhotoMetadata();
        if (!photos.length) return null;
        try {
            const data = await conversationAPI.updatePhotoMetadata(photos);
            const photoItems = data.photo_items || [];
            photoItems.forEach((item, index) => ui.showPhotoSlot(index, item));
            return data;
        } catch (err) {
            ui.setStatus(T('Could not save photo details: {error}', { error: T(err.message) }));
            console.error(err);
            return null;
        }
    }

    async continueWithPartialPhotos() {
        const status = await conversationAPI.getPhotoStatus();
        const count = status.photo_count || 0;
        if (count <= 0) {
            ui.setStatus(T('Please upload at least one photo before continuing.'));
            return;
        }
        if (count >= (status.max_photos || 3)) {
            await this.generate(false);
            return;
        }

        const ok = window.confirm(
            T(count === 1 ? 'You uploaded {count} photo. Three photos are recommended, but you can continue with fewer. Continue now?' : 'You uploaded {count} photos. Three photos are recommended, but you can continue with fewer. Continue now?', { count })
        );
        if (!ok) return;

        this.stopPhotoPolling();
        await this.generate(true);
    }

    async generate(allowPartialPhotos = false) {
        if (this.generationInProgress) return;
        this.generationInProgress = true;
        const name = document.getElementById('patientName').value || 'Patient';
        ui.showGenerating();
        ui.setStatus(allowPartialPhotos
            ? T('Preparing your page preview with the photos uploaded so far...')
            : T('Preparing your page preview...'));

        try {
            await this.savePhotoMetadata();
            const data = await conversationAPI.generateMicrosite(name, { allowPartialPhotos });
            ui.showDraftReview(data);
            ui.setStatus(T('Review the private preview, then approve it when it looks right.'));
        } catch (err) {
            const message = this._generationErrorMessage(err);
            ui.showGenerateSection();
            ui.setStatus(message);
            ui.setPhotoStatus(message, 'error');
            console.error(err);
        } finally {
            this.generationInProgress = false;
        }
    }

    async publish() {
        ui.showPublishing();

        try {
            const data = await conversationAPI.publishMicrosite(ui.getDraftReviewEdits());
            const fullUrl = data.microsite_absolute_url || absoluteAppUrl(data.microsite_url);
            this.micrositeUrl = fullUrl;
            ui.showPublished();
            ui.showCelebration(fullUrl, data.public_qr_image);
            ui.showMicrositePreview(data);
            ui.setStatus(T('Your link is ready.'));
        } catch (err) {
            ui.setStatus(T('Could not create your link. Please try again.'));
            console.error(err);
            const btn = document.getElementById('publishBtn');
            if (btn) {
                btn.disabled = false;
                btn.textContent = T('Finish and get my link');
            }
        }
    }

    async reviseDraft(presetInstruction = '') {
        const input = document.getElementById('revisionInstruction');
        const btn = document.getElementById('reviseDraftBtn');
        const instruction = presetInstruction || input?.value.trim() || '';
        if (!instruction) {
            ui.setStatus(T('Please describe what you would like changed.'));
            input?.focus();
            return;
        }

        const controls = document.querySelectorAll('.revision-request button');
        controls.forEach((button) => { button.disabled = true; });
        btn.classList.add('is-busy');
        btn.textContent = T('Updating preview...');
        ui.setStatus(T('Updating your private preview...'));
        try {
            const data = await conversationAPI.reviseMicrosite(instruction, ui.getDraftReviewEdits());
            ui.showDraftReview(data);
            ui.setStatus(T('Preview updated. Review it again before approving.'));
            document.getElementById('draftPreview')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        } catch (err) {
            ui.setStatus(T(err.message || 'The preview could not be updated. Please try again.'));
            console.error(err);
        } finally {
            controls.forEach((button) => { button.disabled = false; });
            btn.classList.remove('is-busy');
            btn.textContent = T('Update Preview');
        }
    }

    _generationErrorMessage(err) {
        const detail = err?.detail || {};
        if (detail.error === 'generation_not_ready' && Array.isArray(detail.missing_story_sections)) {
            const sections = detail.missing_story_sections.map((section) => T(section)).join(', ');
            return sections
                ? T('I need one more detail before I can draft the page. Missing section: {sections}.', { sections })
                : T(detail.message || 'Your page is not ready to create yet.');
        }
        if (detail.error === 'invalid_draft_json' || detail.error === 'draft_content_incomplete') {
            return T(detail.message || 'The draft was incomplete. Please try generating again.');
        }
        return T(err?.message || 'Generation failed. Please try again.');
    }

    copyLink() {
        navigator.clipboard.writeText(this.micrositeUrl).then(() => {
            const btn = document.getElementById('copyLinkBtn');
            btn.textContent = T('Copied!');
            setTimeout(() => { btn.textContent = T('Copy Link'); }, 2000);
        });
    }

    async unpublish() {
        const ok = window.confirm(T('Remove this page? The link will stop working.'));
        if (!ok) return;
        const btn = document.getElementById('unpublishBtn');
        if (btn) {
            btn.disabled = true;
            btn.textContent = T('Unpublishing...');
        }
        try {
            await conversationAPI.unpublishMicrosite();
            ui.showUnpublished();
            ui.setStatus(T('The page has been removed. The link no longer works.'));
        } catch (err) {
            console.error(err);
            ui.setStatus(T('Unpublish failed. Please try again.'));
            if (btn) {
                btn.disabled = false;
                btn.textContent = T('Remove Page');
            }
        }
    }

    repeatLastMessage() {
        if (!this._lastSpokenText || turnManager.getState() !== TurnState.IDLE) return;
        ui.hideRepeatButton();
        speechManager.speak(this._lastSpokenText).catch((err) => {
            console.error('Repeat failed:', err);
            ui.showIdle();
        });
    }

    _restartConversation() {
        speechManager.destroy();
        sessionStorage.removeItem('participantCode');
        window.location.assign(appUrl(`/?lang=${encodeURIComponent(window.APP_LANG || 'en')}`));
    }

    _openRestartDialog() {
        const state = turnManager.getState();
        if (this._paused) this._restartResumeMode = 'paused';
        else if (this._agentPaused) this._restartResumeMode = 'agent-paused';
        else if (state === TurnState.SYSTEM_SPEAKING) this._restartResumeMode = 'repeat';
        else if (state === TurnState.PROCESSING) this._restartResumeMode = 'pending';
        else this._restartResumeMode = 'listen';
        this._paused = true;
        backchannel.stop();
        speechManager.pauseListening();
        if (state === TurnState.SYSTEM_SPEAKING) speechManager.stopSpeaking();
        document.getElementById('restartDialog')?.showModal();
    }

    _closeRestartDialog() {
        document.getElementById('restartDialog')?.close();
        this._paused = this._restartResumeMode === 'paused';
        if (this._restartResumeMode === 'photos') {
            this.conversationActive = false;
            speechManager.speak(this._lastSpokenText).then(() => this.startPhotoFlow());
        } else if (!this.conversationActive || ['paused', 'agent-paused', 'pending'].includes(this._restartResumeMode)) {
            return;
        } else if (this._restartResumeMode === 'repeat') {
            speechManager.speak(this._lastSpokenText);
        } else {
            ui.showResumed();
            speechManager.startListening();
        }
    }
}

const speechManager = new SpeechManager(turnManager);
const app = new App();

document.addEventListener('DOMContentLoaded', () => app.init());
