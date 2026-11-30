# Stage 11 — M10 Reseller & White-label

Version: 1.1.0

This release extends Stage 10 (M9 IVR & Call Flows) with reseller application and approval, reseller customer organisation onboarding, reseller-specific pricing-rule configuration, and white-label metadata.

Run the normal Windows 11 setup commands from README.md. The migration runner now applies `010_reseller_white_label.sql` after all prior migrations.

The release is a development foundation. It does not yet implement live reseller wallet transfers, billing rating from reseller price rules, sub-reseller hierarchy, invoices/statements, reseller API keys, or custom-domain verification and routing. Those limitations are detailed in `M10_IMPLEMENTATION_NOTES.md`.
