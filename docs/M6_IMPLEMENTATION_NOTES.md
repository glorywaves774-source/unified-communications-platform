# M6 Implementation Notes — Voice Broadcasting & TTS

M6 adds tenant-scoped voice broadcast campaigns, consent-safe targets, TTS provider abstraction, audio asset records, scheduling metadata, queued call attempts, retry configuration and campaign analytics.

The release includes only a local mock TTS provider and the existing mock voice provider. Mock generation creates metadata/URI records and does not call an external TTS service or carrier. Queueing creates persisted attempts for a future worker/provider integration; it does not place real calls.

Consent is enforced from the existing SMS contact records: only contacts with `opted_in` consent can become broadcast targets. The target snapshot preserves consent status/source at campaign creation.

Production follow-up work remains: signed provider callbacks, encrypted provider credentials, real TTS storage, queue workers, concurrency controls, provider-specific call adapters, billing rules, retention policies and M14 security hardening.
