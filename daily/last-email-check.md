# Last email check

Last checked: 2026-12-18T11:35:00Z (Fri 18 Dec 2026, 11:35 London) — Gmail and Email.xlsx.

This timestamp covers both Gmail and the Content Bloom Email.xlsx (OneDrive-ContentBloomInc, added 4 Dec 2026; see project doc claude/content-bloom-client-ops.md, section 6).

At the next morning check-in, search Gmail with `in:inbox after:2026/12/18` and filter to messages after the time above. The epoch form (`after:<epoch>`) has come back empty several times (24 and 26 Nov) even with new mail, so use the date form directly. Note: `category:primary` also came back empty on 30 Nov, so don't rely on it. Results page at 50 — follow nextPageToken. Then read Email.xlsx rows dated after the time above. When both are done, overwrite this file with the new time.

Email.xlsx access: the OneDrive folder must be connected each session (device_request_folder_access, read-only). device_stage_files hydrates the file; read the staged copy with openpyxl. 18 Dec: rows through 18 Dec 11:01 UTC.
