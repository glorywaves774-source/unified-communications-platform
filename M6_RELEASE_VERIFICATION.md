# M6 Release Verification

## Static checks
- Migration `006_voice_broadcasting_tts.sql` included.
- Migration runner updated to apply M6 after M5.
- API health/version advanced to M6 / v0.7.0.
- Voice broadcast/TTS RBAC permissions added.
- Campaign creation requires opted-in contacts.
- TTS generation and broadcast queueing explicitly use mock providers.
- No live carrier or external TTS connectivity is claimed.

## Runtime verification
Not fully verified in this environment. Dependency installation previously exceeded the available execution window, and no PostgreSQL runtime was available for end-to-end migration/API testing.
