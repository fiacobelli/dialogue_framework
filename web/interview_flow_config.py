"""Static configuration for the donor-story interview flow."""

# Said after the patient gives their name, while the reply is prepared.
NAME_WAIT_PHRASE = "It's nice to meet you. I'm glad you're here today."

# wait_phrase: what LUDI says right after the answer to that main question, while the reply is prepared.
# It is spoken whatever the answer was, so it must fit the whole range. Two short sentences
# (about 4 seconds, under 100 characters) last until the reply is usually ready.
# followup_phrases: the same, after the answers to the first and second follow-up question.
INTERVIEW_STEPS: list[dict[str, object]] = [
    {
        'id': 'personal_background',
        'phase': 'STORY',
        'question': 'Can you tell me about yourself and the roles or relationships that matter most in your life?',
        'wait_phrase': "It's nice getting to know you. Thank you for sharing that with me.",
        'followup_phrases': (
            "Thank you. That helps me picture your life.",
            "I appreciate you telling me more about that.",
        ),
        'focus': 'who the patient is as a person, including family, work, community, hobbies, values, or identity',
        'required': ('who or what matters most to them plus at least one specific thing about it, such as what a '
                     'family member is like, what they do or did for work, or what they enjoy; naming people or '
                     'roles alone is not enough'),
        'allow_follow_up': True,
    },
    {
        'id': 'medical_history',
        'phase': 'STORY',
        'question': 'When were you first diagnosed with kidney disease or kidney failure?',
        'wait_phrase': "That must have been a lot to take in. I'm glad you're sharing this with me.",
        'focus': 'the beginning of the kidney disease journey',
        'required': 'diagnosis timing, dialysis timing, diagnosis context, or explicit uncertainty',
        'allow_follow_up': False,  # factual timeline anchor; a brief date is sufficient
    },
    {
        'id': 'daily_life',
        'phase': 'STORY',
        'question': 'How has kidney failure affected your daily life, physically or emotionally?',
        'wait_phrase': "I'm sorry, that sounds really hard. I appreciate you being open about it.",
        'followup_phrases': (
            "Thank you for explaining that. It isn't easy to talk about.",
            "I hear you. Thank you for trusting me with that.",
        ),
        'focus': 'dialysis, symptoms, daily limits, emotional burden, and what has changed',
        'required': ('at least one specific example of how life has changed, such as what a dialysis day is like, '
                     'something they can no longer do, or how it feels; a general statement like "it is hard" '
                     'alone is not enough'),
        'allow_follow_up': True,
    },
    {
        'id': 'transplant_hope',
        'phase': 'STORY',
        'question': 'How would receiving a kidney transplant change your life?',
        'wait_phrase': "Thank you for telling me what you're hoping for. It helps me tell your story.",
        'followup_phrases': (
            "I can see why you would look forward to that.",
            "Thank you. That gives me a clearer picture of your hopes.",
        ),
        'focus': 'specific hopes, activities, family moments, work, travel, energy, or independence',
        'required': ('at least one specific thing they would do or get back, with enough detail to picture it; '
                     '"spend more time" or "feel better" alone is not enough'),
        'allow_follow_up': True,
    },
    {
        'id': 'donor_message',
        'phase': 'STORY',
        'question': 'What would you want a potential donor to know about you as a person?',
        'wait_phrase': "Thank you, I'm glad you told me that. It will help people get to know you.",
        'followup_phrases': (
            "Thank you. That will help people who read your page.",
            "I'm glad you shared that. It belongs in your story.",
        ),
        'focus': 'a direct message to potential donors and what makes the story personal',
        'required': ('something personal a donor could connect with, such as a value they live by with an example, '
                     'what they give to others, or why this help would matter; a general trait like "good person" '
                     'alone is not enough'),
        'allow_follow_up': True,
    },
    {
        'id': 'support_network',
        'phase': 'STORY',
        'question': 'Who, if anyone, is supporting you through this?',
        'wait_phrase': "Thank you for telling me about that. It's an important part of your story.",
        'followup_phrases': (
            "Thank you. It helps to know what that looks like for you.",
            "I appreciate you telling me more about your support.",
        ),
        'focus': 'support network, community ties, and people who may be part of the story',
        'required': ('who supports them and at least one thing those people do or mean to them, or an explicit '
                     'statement that support is limited; naming people alone is not enough'),
        'allow_follow_up': True,
    },
    {
        'id': 'final_details',
        'phase': 'FINAL_DETAILS',
        'question': 'Is there anything else about your story, or any further details on something in particular, that you would like included?',
        'wait_phrase': "Okay, let me put that together. This will just take a moment.",
        'focus': 'final details, tone, quotes, photos, or personal stories before photo upload',
        'required': 'a final addition, tone preference, quote, story, or explicit nothing else',
        'allow_follow_up': False,  # terminal step; never probe
    },
]

# Fallback follow-up per section: spoken as-is when the model gives none, and never a repeat of
# the main question. Each gives two examples of what other people say, then asks the patient.
FOLLOWUP_EXAMPLES = {
    'personal_background': (
        'Some people talk about their work, and others about their family or a hobby they love. '
        'What would you want people to know about you?'
    ),
    'daily_life': (
        'Some people feel very tired after dialysis, and others have had to give up work or activities they enjoy. '
        'What has changed for you?'
    ),
    'transplant_hope': (
        'Some people look forward to more time with their family, and others to getting back to work or a hobby. '
        'What would you be able to do?'
    ),
    'donor_message': (
        'Some people are known for helping others, and some for how much they care for their family. '
        'What would the people close to you say about you?'
    ),
    'support_network': (
        'Some people have a spouse or children who help, and others lean on friends or a church. '
        'What do the people around you do to help?'
    ),
}

# One follow-up, then a second, easier one if the answer is still thin.
MAX_FOLLOWUPS_PER_SECTION = 2

# Exact (normalized) main answers that always get a follow-up, whatever the model decides.
VAGUE_ANSWERS = {
    'yes', 'yeah', 'yep', 'it is bad', "it's bad", 'it is hard', "it's hard",
    'it would be better', 'it will be better', "it'll be better", 'it would make it better',
    'it will make it better', "it'll make it better", 'i am a good person', "i'm a good person",
    # Spanish (accents dropped)
    'si', 'es malo', 'es dificil', 'es duro', 'seria mejor', 'estaria mejor', 'soy buena persona',
}

# A short answer matching one of these means the patient is unsure or declining: never probe.
DECLINE_MAX_WORDS = 8
DECLINE_PATTERNS = (
    r"\b(do not|don'?t|don t) know\b",
    r"\bnot sure\b",
    r"\brather not\b",
    r"\b(do not|don'?t|don t) want to (say|talk|answer|share)\b",
    r"\bnothing (else|more)\b",
    r"\b(that's|that s|that is) (it|all)\b",
    r"\bskip\b",
    # Spanish (accents dropped)
    r"\bno (lo )?se\b",
    r"\bno estoy segur[oa]\b",
    r"\bprefiero no\b",
    r"\bno quiero (decir|hablar|contestar|responder|compartir)\b",
    r"\bnada (mas|bueno)\b",
    r"\b(eso es todo|es todo)\b",
    r"\bsaltar\b",
)
# A short reply matching one of these asks LUDI to repeat the question: repeat it, record nothing.
REPEAT_MAX_WORDS = 7
REPEAT_PATTERNS = (
    r"\brepeat\b",
    r"\bsay (that|it) again\b",
    r"\bwhat did you (say|ask)\b",
    r"\bwhat (was|is) the question\b",
    r"\bpardon\b",
    r"\bcome again\b",
    r"\b(didn'?t|did not|didn t) (hear|catch|understand)\b",
    # Spanish (accents dropped)
    r"\brepit",
    r"\brepetir\b",
    r"\b(que|como) (dijo|dice)\b",
    r"\bno (le |lo )?(entendi|escuche|oi)\b",
)
# As the whole reply to a follow-up question, these also mean "no more to add".
DECLINE_FOLLOWUP_REPLIES = {'no', 'nope', 'nah', 'no thanks', 'no thank you', 'no gracias'}

# Readiness check before the first question: (ready, not ready) patterns per language, matched on
# normalized text (accents dropped). Spanish does not use a bare "no" so "si, no hay problema" is ready.
READINESS_PATTERNS = {
    'en': (r"\b(yes|yeah|yep|ready|okay|ok|sure|start|begin)\b",
           r"\b(no|wait|unsure)\b|\bnot\b.*\b(ready|sure|start|begin)\b|\bdo not\b|\bdon't\b"),
    'es': (r"\b(si|listo|lista|claro|vamos|empecemos|comencemos|empezar|comenzar|adelante|vale|bueno|de acuerdo|dale|ok|okay)\b",
           r"^no\b(?!.*\b(si|listo|lista|problema)\b)|\b(todavia|aun) no\b|\bespere?\b|\bno estoy\b"),
}

GENERATION_REQUIRED_EVIDENCE_GROUPS = {
    'identity': ('personal_background',),
    'kidney_experience': ('medical_history', 'daily_life'),
    'hope': ('transplant_hope',),
    'donor_message': ('donor_message',),
}

PROGRESS_LABELS = {
    'INTRO': 'Getting started',
    'WELCOME': 'Getting started',
    'STORY': 'Story interview',
    'FINAL_DETAILS': 'Final story details',
    'PHOTOS': 'Adding photos',
    'COMPLETE': 'Review and finish',
}

FINAL_PHOTOS_PROMPT = (
    "Thank you for sharing the details of your life with me. "
    "I will use your story to create a page to help you find a living donor. "
    "The next step is to add up to three photos for your page."
)

# Added to the model instruction when LUDI has already said a short phrase while the reply was prepared.
BACKCHANNEL_DIRECTIVE = (
    'You have just said "{phrase}" out loud while thinking. Continue naturally from it: '
    'do not repeat it and do not start your reply with the same words.'
)

# Spoken once, between the acknowledgement and the question, when the interview advances to this step index.
PROGRESS_CUES = {3: "We're about halfway through.", 5: "We're almost done."}

NO_RESPONSE_SENTINEL = '[no speech detected]'
