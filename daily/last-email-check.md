# Last email check

Last checked: 2026-12-10T11:50:00Z (Thu 10 Dec 2026, 11:50 London) — Gmail and Email.xlsx.

This timestamp covers both Gmail and the Content Bloom Email.xlsx (OneDrive-ContentBloomInc, added 4 Dec 2026; see project doc claude/content-bloom-client-ops.md, section 6).

At the next morning check-in, search Gmail with `in:inbox after:2026/12/10` and filter to messages after the time above. The epoch form (`after:<epoch>`) has come back empty several times (24 and 26 Nov) even with new mail, so use the date form directly. Note: `category:primary` also came back empty on 30 Nov, so don't rely on it. Then read Email.xlsx rows dated after the time above. When both are done, overwrite this file with the new time.

10 Dec note: Email.xlsx is working (rows through 9 Dec 17:22 UTC). Reading it in place via device_bash failed (OneDrive file not downloaded: "Resource deadlock avoided"); device_stage_files hydrates it, then read the staged copy with openpyxl.
