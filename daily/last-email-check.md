# Last email check

Last checked: 2026-11-25T11:58:00Z (Wed 25 Nov 2026, 11:58 London)

At the next morning check-in, search Gmail with `in:inbox after:1795607880` (Unix epoch seconds for the time above). If that returns nothing, fall back to `in:inbox after:2026/11/25` and filter by date. When the sweep is done, overwrite this file with the new time and epoch.
