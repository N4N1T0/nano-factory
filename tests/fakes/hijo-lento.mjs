#!/usr/bin/env node
// Hijo lento para el test del timeout del harness `custom`. Anota su PID, escribe un
// marcador a los 4 s y sigue vivo 30 s. Si la factory lo mata a tiempo, el marcador no se
// escribe y el proceso no sobrevive. Rutas en PID_HIJO y MARCADOR_HIJO (variables de entorno).

import { writeFileSync } from 'node:fs';

writeFileSync(process.env.PID_HIJO, String(process.pid));
setTimeout(() => writeFileSync(process.env.MARCADOR_HIJO, 'vivo'), 4000);
setTimeout(() => {}, 30000);
