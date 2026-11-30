# M5 Implementation Notes

M5 extends the modular platform with a voice infrastructure layer. The design intentionally keeps provider-specific behavior behind a provider registry so Asterisk, FreeSWITCH, SIP trunk providers and authorised carriers can be integrated later without rewriting customer-facing identity, tenancy or billing components.

The local mock provider is for development and lifecycle testing only. Production carrier credentials, SIP secrets and regulatory arrangements must be configured separately.
