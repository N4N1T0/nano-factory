#!/usr/bin/env node
// Slow child for the harness `custom` timeout test. It records its PID, writes a marker
// at 4 s and stays alive for 30 s. If the factory kills it in time, the marker is never
// written and the process does not survive. Paths come in CHILD_PID and MARKER_CHILD (environment variables).

import { writeFileSync } from 'node:fs';

writeFileSync(process.env.CHILD_PID, String(process.pid));
setTimeout(() => writeFileSync(process.env.MARKER_CHILD, 'alive'), 4000);
setTimeout(() => {}, 30000);
