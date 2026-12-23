// URL options: ?latency=<seconds of silence that end an answer>&text=1 (show helper hints)
//   &backchannel=gray|pause|none (when LUDI says a short word like "mhm", see BACKCHANNEL_MODE)
const URL_OPTIONS = new URLSearchParams(window.location.search);
const LATENCY_SECONDS = Math.min(10, Math.max(1, parseFloat(URL_OPTIONS.get('latency')) || 3));
const SHOW_HELPER_TEXT = URL_OPTIONS.get('text') === '1';
// gray: right after the microphone button turns gray. pause: earlier, while LUDI is still listening. none: never.
const DEFAULT_BACKCHANNEL_MODE = 'gray';
const BACKCHANNEL_MODE = ['gray', 'pause', 'none'].includes(URL_OPTIONS.get('backchannel'))
    ? URL_OPTIONS.get('backchannel') : DEFAULT_BACKCHANNEL_MODE;
// Show the settings in use in the address bar, so they are easy to see and change.
URL_OPTIONS.set('lang', window.APP_LANG);
URL_OPTIONS.set('latency', LATENCY_SECONDS);
URL_OPTIONS.set('text', SHOW_HELPER_TEXT ? '1' : '0');
URL_OPTIONS.set('backchannel', BACKCHANNEL_MODE);
window.history.replaceState(null, '', `?${URL_OPTIONS}`);

// Turn-finalization thresholds for automatic, low-burden patient speech input.
// These waits only start after the patient has spoken; before that, LUDI keeps listening.
// A speech segment ends after about half a second of silence, so the transcript (and the model reply
// started from it) begins early; the answer itself still ends only after LATENCY_SECONDS of silence.
const VAD_REDEMPTION_FRAMES = 5;
const VAD_FRAME_MS = 96;            // one VAD frame (1536 samples at 16 kHz)
const VAD_TAIL_MS = VAD_REDEMPTION_FRAMES * VAD_FRAME_MS;
// Frames kept before each segment's speech, so a word after a short pause is not clipped.
const VAD_PRE_PAD_FRAMES = 2;
const VAD_RUNTIME_FILE = 'ort-wasm-simd.wasm';
const TURN_IDLE_PROMPT_MS = 8000;
// Total silence before an open answer is sent = LATENCY_SECONDS (VAD tail + this grace).
const TURN_POST_SPEECH_GRACE_MS = Math.max(0, LATENCY_SECONDS * 1000 - VAD_TAIL_MS);
// "Still listening" status after a pause; only shown when the pause is longer than the one that sends the answer.
const TURN_POST_SPEECH_PROMPT_MS = TURN_POST_SPEECH_GRACE_MS + 500;
// Short answers (name, yes/no) are sent after about 1 second of silence.
const SHORT_ANSWER_KINDS = ['name', 'readiness'];
const SHORT_ANSWER_GRACE_MS = Math.max(0, 960 - VAD_TAIL_MS);
const TURN_MAX_WAIT_FOR_SPEECH_MS = 65000;
// After an answer ends, LUDI listens on until its reply starts (LateSpeech.js). A sound that lies inside
// LUDI's own audio, or up to this long after it, is LUDI's voice heard by the microphone, not the patient.
const ECHO_TAIL_MS = 300;
// LUDI asks for its reply only once it is ready (TurnHold.js). Until then, if the patient goes on talking,
// the answer re-opens and the new speech joins it. false: late speech is only logged.
const TURN_REOPEN_ENABLED = true;
const MAX_REOPENS_PER_ANSWER = 3;
const HOLD_POLL_MS = 250;     // how often LUDI asks the server whether the reply is ready
const HOLD_MAX_MS = 20000;    // after this, LUDI asks for the reply anyway
// A ready reply is still not asked for until this long after the pause, so a patient who goes on just after
// it re-opens the answer. Meanwhile SitePal loads the reply's first words, so this adds little or no silence.
const HOLD_MIN_MS = 1000;

// Backchannels: LUDI's short reaction to an answer (Backchannel.js): a word with a gesture, at the moment set by BACKCHANNEL_MODE.
// Each answer gets one or not at random, with this chance, so the patient cannot tell when it will come.
const BACKCHANNEL_CHANCE = 0.5;
const BACKCHANNEL_WORDS = {
    en: ['uh-huh', 'hmmm', 'mm', 'mhm', 'ok', 'I see', 'right', 'got it', 'mm-hmm', 'okay'],
    es: ['ajá', 'mm', 'mhm', 'ya veo', 'claro', 'entiendo', 'okey', 'hum', 'okei', 'eh...', 'este...', 'a ver'],
};
// SitePal has no nod, eyebrow or tilt call. Gaze: degrees (0 up, 90 right, 180 down), amplitude 0-100,
// held for holdMs before recentering. Expression: amplitude 0-1, whole seconds; 3D avatars only (2D nod instead).
const BACKCHANNEL_GESTURES = {
    nod: { degrees: 180, amplitude: 25, holdMs: 400 },
    eyebrows: { expression: 'Surprise', amplitude: 0.3, seconds: 1 },
    tilt: { degrees: 135, amplitude: 20, holdMs: 900 },
};
// The word starts after the gesture, because speaking recenters the avatar's head.
const BACKCHANNEL_WORD_DELAY_MS = 450;

// LUDI's silent movements (AvatarBehaviour.js). All six avatars are 3D, so expressions work on each.
// Listening nods: every everyMs (random in the range), if the patient is speaking, nod with this chance.
const LISTENING_NODS = {
    everyMs: [3000, 6000],
    chance: 0.5,
    gaze: { degrees: 180, amplitude: 15, holdMs: 350 },   // smaller than the backchannel nod
};
// Thinking look: after an answer, on this share of answers, until LUDI's voice starts.
// Weight 0-1 (keep it light); seconds is a cap in case the reply never starts.
const THINKING_LOOK = { chance: 0.5, expression: 'Thinking', weight: 0.4, seconds: 5 };
// Head movement when LUDI is quiet: SitePal's setIdleMovement(frequency, amplitude), each 0-100.
// SitePal's own default is 50, 50; 30, 30 was chosen from a side-by-side clip (it moves about a third as
// often). Blinking is left at SitePal's default (about every 3 s): its setting can only make it faster.
const AVATAR_IDLE_MOVEMENT = { frequency: 30, amplitude: 30 };

// LUDI's first sentence is sent to the avatar on its own when it is at least this long: a shorter piece
// loads faster than the whole reply, and the rest loads while it plays. A shorter one ("Thank you, Sam.")
// goes with the next sentence, since the rest might not load before it ends.
const SPLIT_SPEECH_MIN_CHARS = 20;
// A first sentence longer than this is sent in two pieces, cut at a comma: SitePal takes about 20 ms per
// character to load, so a shorter first piece starts sooner. Both pieces must be at least the given length.
const SPLIT_LONG_SENTENCE_CHARS = 70;
const SPLIT_CLAUSE_MIN_CHARS = 30;
const SPLIT_CLAUSE_REST_MIN_CHARS = 15;
// If LUDI's speech never starts (e.g. SitePal failed to load it), stop waiting for it after this long and listen.
const QUEUED_SPEECH_TIMEOUT_MS = 8000;
// A page reload resumes this tab's session for this long after it started: as long as the phone upload link lasts
// (database.create_upload_token). sessionStorage ends with the tab, but a browser can restore it, so on a shared
// device an old session must not come back after that.
const SAVED_SESSION_MAX_AGE_MS = 8 * 60 * 60 * 1000;

// Language config for speech recognition
const LANG_CONFIG = {
    'en': { recognition: 'en-US', voicePrefix: 'en' },
    'es': { recognition: 'es-US', voicePrefix: 'es' },
    'ar': { recognition: 'ar-SA', voicePrefix: 'ar' }
};

// App-relative URL helpers. APP_BASE_PATH is injected by Flask templates and
// is "/microsite" in production, or "" during root-mounted local development.
window.APP_BASE_PATH = (window.APP_BASE_PATH || '').replace(/\/$/, '');

function appUrl(path = '/') {
    const normalizedPath = path.startsWith('/') ? path : `/${path}`;
    if (
        window.APP_BASE_PATH
        && (normalizedPath === window.APP_BASE_PATH || normalizedPath.startsWith(`${window.APP_BASE_PATH}/`))
    ) {
        return normalizedPath;
    }
    return `${window.APP_BASE_PATH}${normalizedPath}`;
}

function absoluteAppUrl(path = '/') {
    return new URL(appUrl(path), window.location.origin).toString();
}
