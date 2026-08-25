# qifu-activity development instructions

- This repository contains only the activity material and prayer-platform publishing program.
- Never commit WeChat article downloads, local activity folders, credentials, cookies, browser profiles, or platform publishing state.
- Creating a platform draft, configuring offerings, reviewing, and publishing must remain resumable and idempotent.
- Preserve the configured activity ordering and offering ordering. Add a regression test for every production defect.
- Run `npm test` and `ui/Run-Tests.ps1` before release.
