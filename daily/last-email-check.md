# Last email check

Last checked: 2026-11-24T11:20:00Z (Tue 24 Nov 2026, 11:20 London)

At the next morning check-in, search Gmail with `in:inbox after:1795519200` (Unix epoch seconds for the time above). If that returns nothing (it came back empty on 24 Nov even though there was new mail), fall back to `in:inbox after:2026/11/24` and filter by date. When the sweep is done, overwrite this file with the new time and epoch.
