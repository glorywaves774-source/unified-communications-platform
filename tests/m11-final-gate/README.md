# M11 final-gate execution record

Copy `M11_EXECUTION_ACCEPTANCE_TEST_PACK.md` into your test evidence workspace and record each run. Store sanitized logs and screenshots under a dated evidence directory. Never commit secrets, live cookies, production URLs, personal data, or private keys.

Suggested evidence structure:

```text
m11-evidence/YYYY-MM-DD/
  environment.txt
  dependency-install.log
  typecheck.log
  unit-tests.log
  build.log
  migrations-clean.log
  migrations-upgrade.log
  database-roles.txt
  rls-matrix.csv
  auth-browser-tests/
  rate-limit-multireplica.log
  backup-restore-drill/
  monitoring-alert-test.txt
  penetration-test-summary.pdf
  signoff.md
```

For every test, mark only PASS, FAIL, or BLOCKED and include a reproducible reference. Do not mark unexecuted tests as passed.
