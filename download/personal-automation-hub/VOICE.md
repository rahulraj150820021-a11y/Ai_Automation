# Voice assistant (Phase 25)

## Speech-to-text (works out of the box)

Send a voice message to the Telegram bot:

1. Duration ≤ 120s, size ≤ 15 MB (validated first — no download beyond).
2. The file is downloaded from Telegram and transcribed with **Groq
   Whisper** (`whisper-large-v3-turbo` free tier, override with
   `GROQ_STT_MODEL`) through the managed-key gateway.
3. The transcription becomes a normal user message (`[voice] …` in
   history) and the assistant answers through the normal pipeline.
4. Failures are reported honestly ("Transcription failed…"); usage is
   recorded without invented token counts (Whisper reports none).

## Text-to-speech (needs your own free endpoint)

There is no genuinely free hosted TTS this project is willing to depend
on, so spoken replies are **blocked without configuration** — the
assistant always keeps the text reply. To enable it, run an
open-source TTS server on your own machine:

- **Kokoro-82M** (Apache-2.0, English + others, fast on CPU)
- **AI4Bharat Indic-TTS** (Indian languages)

Contract the server must implement:

```
POST {VOICE_TTS_BASE_URL}
Authorization: Bearer {VOICE_TTS_SHARED_SECRET}   (optional)
{"text": "...", "language": "en", "speed": 1.0}
→ 200, audio/* bytes (audio/ogg sends as a voice note; other audio types send as an audio file)
```

Expose it via an authenticated https tunnel. Groq Orpheus is NOT used
as a free service (its free pricing is not verified).

## Commands

- `/voice` — toggle automatic voice replies; `/voice <text>` speaks text
- `/voice_settings` — show / set `language` and `speed`
- Dashboard → Voice Settings

## Privacy & limits

Voice files are processed in-request and never stored; only the
transcribed text enters history (you can delete it like any message).
