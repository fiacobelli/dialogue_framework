/**
 * AvatarBehaviour - LUDI's silent movements around the conversation (SitePal API; settings in config.js).
 * - Listening nods: while the patient is speaking, a small nod now and then, at random. Pauses are left
 *   to the backchannel (Backchannel.js).
 * - Thinking look: once an answer is over, a light "Thinking" expression on some answers, at random,
 *   until LUDI's voice starts or the patient goes on.
 * - Idle movement: how much the head moves when LUDI is quiet, set when the avatar loads.
 */
class AvatarBehaviour {
    constructor(speech) {
        this._speaking = false;   // the microphone hears the patient now
        this._nodTimer = null;
        this._thinking = false;
        speech.on('listening', () => { this._clearThinking(); this._startNods(); });
        speech.on('reopened', () => { this._clearThinking(); this._startNods(); });
        speech.on('speechStart', () => { this._speaking = true; });
        speech.on('speechEnd', () => { this._speaking = false; });
        speech.on('transcribing', () => { this._stopNods(); this._think(); });
        speech.on('listeningAborted', () => this._stopNods());
        speech.on('speakStart', () => this._stopNods());
        speech.on('replyAudioStarted', () => this._clearThinking());
        speech.on('speakEnd', () => this._clearThinking());
    }

    /** Called when the avatar has loaded (interview.html). */
    applyIdle() {
        if (typeof setIdleMovement !== 'function') return;
        setIdleMovement(AVATAR_IDLE_MOVEMENT.frequency, AVATAR_IDLE_MOVEMENT.amplitude);
    }

    _startNods() {
        this._stopNods();
        this._scheduleNod();
    }

    /** The next nod chance. Only the speech events change _speaking, so long speech keeps its nods. */
    _scheduleNod() {
        const [min, max] = LISTENING_NODS.everyMs;
        this._nodTimer = setTimeout(() => {
            if (this._speaking && Math.random() < LISTENING_NODS.chance) this._nod();
            this._scheduleNod();
        }, min + Math.random() * (max - min));
    }

    _stopNods() {
        clearTimeout(this._nodTimer);
        this._nodTimer = null;
        this._speaking = false;
    }

    _nod() {
        if (typeof setGaze !== 'function') return;
        const { degrees, amplitude, holdMs } = LISTENING_NODS.gaze;
        setGaze(degrees, 1, amplitude);
        setTimeout(() => typeof recenter === 'function' && recenter(), holdMs);
    }

    _think() {
        if (!this._canExpress() || Math.random() >= THINKING_LOOK.chance) return;
        this._thinking = true;
        setFacialExpression(THINKING_LOOK.expression, THINKING_LOOK.weight, THINKING_LOOK.seconds);
    }

    _clearThinking() {
        if (!this._thinking) return;
        this._thinking = false;
        if (this._canExpress() && typeof clearExpressionList === 'function') clearExpressionList();
    }

    _canExpress() {
        return typeof setFacialExpression === 'function' && typeof is3D === 'function' && is3D();
    }
}

const avatarBehaviour = new AvatarBehaviour(speechManager);
if (window.sitePalReady) avatarBehaviour.applyIdle(); // the avatar loaded before this script
