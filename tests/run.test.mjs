import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { test } from 'node:test';
import { AGENT_FILES, BASE_CONFIG, GITATTRIBUTES, sandbox, TEMPLATE } from './helpers/sandbox.mjs';

const FILES = {
  ...AGENT_FILES,
  '.factory/pr-template.md': TEMPLATE,
  '.gitattributes': GITATTRIBUTES,
};

// Directorio de ejecuciones de un issue en el repo del sandbox.
function executionsDir(sb, number) {
  return join(sb.repo, '.factory/work', 'executions', String(number));
}

// Nombres de los subdirectorios de ejecución (timestamps).
function execTimestamps(sb, number) {
  const d = executionsDir(sb, number);
  return existsSync(d) ? readdirSync(d) : [];
}

// Directorio del worktree de un issue.
function wtDir(sb, number) {
  return join(sb.repo, '.factory/work', `issue-${number}`);
}

// Último comentario del issue en el estado del gh falso.
function lastComment(sb, number) {
  const state = sb.ghState();
  const comments = state.issues?.[number]?.comments ?? [];
  return comments[comments.length - 1];
}

// Labels actuales de un issue en el estado del gh falso.
function issueLabels(sb, number) {
  return (sb.ghState().issues?.[number]?.labels ?? []).map((l) => l.name);
}

test('factory <n> sin factory-ready lo acepta y lo marca in-progress', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'Título', body: 'Cuerpo' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [{ name: 'build', command: ['echo ok'] }],
      },
    },
  });

  const r = sb.run(['7']);

  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /Factory del issue #7 completada/);
  assert.deepEqual(issueLabels(sb, 7), ['factory-review']);

  const writes = sb.ghWrites();
  assert.ok(
    writes.some(
      (w) => w[1] === 'edit' && w.includes('--add-label') && w.includes('factory-in-progress'),
    ),
  );
});

test('factory <n> con factory-ready la quita y añade in-progress', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B', labels: [{ name: 'factory-ready' }] } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [{ name: 'build', command: ['echo ok'] }],
      },
    },
  });

  const r = sb.run(['7']);

  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(issueLabels(sb, 7), ['factory-review']);
  assert.ok(!issueLabels(sb, 7).includes('factory-ready'));

  const writes = sb.ghWrites();
  assert.ok(
    writes.some(
      (w) => w[1] === 'edit' && w.includes('--remove-label') && w.includes('factory-ready'),
    ),
  );
  assert.ok(
    writes.some(
      (w) => w[1] === 'edit' && w.includes('--add-label') && w.includes('factory-in-progress'),
    ),
  );
});

test('cada ejecución tiene su directorio executions/<N>/<timestamp>/ con context.md', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        max_iterations: 1,
        step_timeout_minutes: 5,
        setup: ['echo setup'],
        steps: [{ name: 'build', command: ['echo ok'] }],
      },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);

  const stamps = execTimestamps(sb, 7);
  assert.ok(
    stamps.length >= 1,
    `esperaba al menos una ejecución, obtuve: ${JSON.stringify(stamps)}`,
  );

  const execDir = join(executionsDir(sb, 7), stamps[0]);
  assert.ok(existsSync(join(execDir, 'context.md')));
  assert.match(readFileSync(join(execDir, 'context.md'), 'utf8'), /Contexto del paso `build`/);
  assert.match(readFileSync(join(execDir, 'context.md'), 'utf8'), /# Contexto del paso/);
});

test('fallo de setup termina en factory-failed con comentario que incluye el log', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        setup: ['exit 1'],
        steps: [{ name: 'build', command: ['echo ok'] }],
      },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr); // la CLI no falla, el issue termina en failed

  assert.deepEqual(issueLabels(sb, 7), ['factory-failed']);
  const comment = lastComment(sb, 7);
  assert.ok(comment, 'esperaba un comentario en el issue');
  assert.match(comment.body, /Factory falló/);

  // no queda factory-in-progress ni factory-review
  assert.ok(!issueLabels(sb, 7).includes('factory-review'));
});

test('pasos command escriben <paso>.log solo si fallan', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [
          { name: 'build', command: ['echo ok'] },
          { name: 'test', command: ['exit 1'] },
        ],
      },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);

  assert.deepEqual(issueLabels(sb, 7), ['factory-failed']);

  const stamps = execTimestamps(sb, 7);
  assert.ok(stamps.length >= 1);
  const execDir = join(executionsDir(sb, 7), stamps[0]);

  const files = readdirSync(execDir);
  assert.ok(!files.includes('build.log'), 'build no debe tener .log (pasó)');
  assert.ok(files.includes('test.log'), 'test debe tener .log (falló)');
  assert.match(readFileSync(join(execDir, 'test.log'), 'utf8'), /exit 1/);
});

test('paso que falla sin on_fail termina en factory-failed, comentario y worktree conserva', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [{ name: 'build', command: ['exit 1'] }],
      },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);

  assert.deepEqual(issueLabels(sb, 7), ['factory-failed']);
  const comment = lastComment(sb, 7);
  assert.ok(comment);
  assert.match(comment.body, /Factory falló/);

  // worktree se conserva tras el fallo
  assert.ok(existsSync(wtDir(sb, 7)), 'el worktree debe conservarse tras el fallo');
});

test('sin paso PR, el éxito termina en factory-review y se borra el worktree', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [{ name: 'build', command: ['echo ok'] }],
      },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);

  assert.deepEqual(issueLabels(sb, 7), ['factory-review']);
  assert.ok(!issueLabels(sb, 7).includes('factory-failed'));

  // worktree se borra tras el éxito (sin paso PR)
  assert.ok(!existsSync(wtDir(sb, 7)), 'el worktree debe borrarse tras el éxito sin PR');
});

test('lock huérfano: PID muerto se detecta y se sobrescribe', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [{ name: 'build', command: ['echo ok'] }],
      },
    },
  });

  // Escribir un lock con un PID que no existe.
  const lockDir = join(sb.repo, '.factory/work', 'locks');
  mkdirSync(lockDir, { recursive: true });
  writeFileSync(join(lockDir, 'issue-7.lock'), '999999');

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(issueLabels(sb, 7), ['factory-review']);
});

test('issue en factory-in-progress se rechaza sin --force', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B', labels: [{ name: 'factory-in-progress' }] } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [{ name: 'build', command: ['echo ok'] }],
      },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /ya está en `factory-in-progress`/);
  assert.match(r.stderr, /--force/);
});

test('con --force se reinicia un issue en factory-in-progress', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B', labels: [{ name: 'factory-in-progress' }] } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [{ name: 'build', command: ['echo ok'] }],
      },
    },
  });

  // Primera vez con --force: limpia y ejecuta.
  const r1 = sb.run(['7', '--force']);
  assert.equal(r1.code, 0, r1.stderr);
  assert.deepEqual(issueLabels(sb, 7), ['factory-review']);

  // Segunda vez con --force: el worktree de la primera ejecución ya no existe (se borró al éxito),
  // pero --force igual debe funcionar.
  const r2 = sb.run(['7', '--force']);
  assert.equal(r2.code, 0, r2.stderr);
});

test('con --force se quitan las labels de resultados anteriores (factory-failed)', (t) => {
  const sb = sandbox(t, {
    issues: {
      7: {
        title: 'T',
        body: 'B',
        labels: [{ name: 'factory-in-progress' }, { name: 'factory-failed' }],
      },
    },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [{ name: 'build', command: ['echo ok'] }],
      },
    },
  });

  const r = sb.run(['7', '--force']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(issueLabels(sb, 7), ['factory-review']);
});

test('on_fail vuelve al paso indicado y agota max_iterations', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        max_iterations: 2,
        steps: [
          { name: 'ok', command: ['echo ok'] },
          { name: 'fail', command: ['exit 1'], on_fail: 'ok' },
        ],
      },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);

  assert.deepEqual(issueLabels(sb, 7), ['factory-failed']);
  const comment = lastComment(sb, 7);
  assert.ok(comment);
  assert.match(comment.body, /Factory falló/);
});

test('factory <n> --dry-run sigue funcionando sin cambios', (t) => {
  const sb = sandbox(t, { issues: { 7: { title: 'T', body: 'B' } }, files: FILES });

  const r = sb.run(['7', '--dry-run']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /Dry-run del issue #7/);
  assert.deepEqual(sb.ghWrites(), []);
  assert.deepEqual(issueLabels(sb, 7), []);
});

test('paso agent con veredicto pass avanza y termina en factory-review', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [{ name: 'triage', agent: 'triage', needs_info: true }],
      },
    },
    claude: { triage: { verdict: 'pass' } },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(issueLabels(sb, 7), ['factory-review']);
});

test('paso agent con veredicto fail termina en factory-failed', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [{ name: 'triage', agent: 'triage', needs_info: true }],
      },
    },
    claude: { triage: { verdict: 'fail' } },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(issueLabels(sb, 7), ['factory-failed']);
});

test('paso agent triage con needs_info deja factory-needs-info y comentario', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [{ name: 'triage', agent: 'triage', needs_info: true }],
      },
    },
    claude: { triage: { verdict: 'needs_info' } },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(issueLabels(sb, 7), ['factory-needs-info']);
  const comment = lastComment(sb, 7);
  assert.ok(comment);
  assert.match(comment.body, /necesita más información/);
});

test('paso agent sin .json cuenta como fallo', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [{ name: 'triage', agent: 'triage', needs_info: true }],
      },
    },
    claude: { triage: { missing: true } },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(issueLabels(sb, 7), ['factory-failed']);
});

test('paso agent con timeout se mata y falla', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        step_timeout_minutes: 0.01,
        steps: [{ name: 'triage', agent: 'triage', needs_info: true }],
      },
    },
    claude: { triage: { hang: true } },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(issueLabels(sb, 7), ['factory-failed']);
});

test('salida de agente se muestra con prefijo #N [paso]', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [{ name: 'triage', agent: 'triage', needs_info: true }],
      },
    },
    claude: { triage: { verdict: 'pass', text: 'listo' } },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /#7 \[triage\] {3}listo/);
});

test('A6: un evento stream-json de 300 KB llega completo en una sola línea', (t) => {
  const text = `${'A'.repeat(300_000)}FIN`;
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [{ name: 'triage', agent: 'triage', needs_info: true }],
      },
    },
    claude: { triage: { verdict: 'pass', text } },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  const lines = r.stdout.split('\n').filter((l) => l.startsWith('#7 [triage]   '));
  assert.equal(lines.length, 1, 'esperaba una sola línea del agente');
  assert.ok(lines[0].endsWith(`  ${text}`), 'la línea debe contener el texto íntegro');
});

test('A7/A9: solo se muestra el texto del asistente, una vez; eventos no listados se ocultan', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [{ name: 'triage', agent: 'triage', needs_info: true }],
      },
    },
    claude: {
      triage: {
        verdict: 'pass',
        text: 'Revisión lista',
        stream: [
          { type: 'hook_started', hook: 'SessionStart' },
          { type: 'thinking_tokens', tokens: 42 },
          { type: 'rate_limit_event', status: 'allowed' },
          { type: 'system', subtype: 'init', tools: ['Read', 'Edit'], commands: ['/help'] },
        ],
      },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  const agentLines = r.stdout.split('\n').filter((l) => l.startsWith('#7 [triage]   '));
  assert.deepEqual(agentLines, ['#7 [triage]   Revisión lista']);
  for (const ruido of ['hook_started', 'thinking_tokens', 'rate_limit_event', 'commands']) {
    assert.ok(!r.stdout.includes(ruido), `no debe aparecer ${ruido}`);
  }
});

test('A8: un result con subtype distinto de success se muestra con su subtype', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [{ name: 'triage', agent: 'triage', needs_info: true }],
      },
    },
    claude: {
      triage: {
        verdict: 'pass',
        stream: [
          {
            type: 'result',
            subtype: 'error_max_turns',
            is_error: true,
            result: 'se agotaron los turnos',
          },
        ],
      },
    },
  });

  const r = sb.run(['7']);
  assert.ok(
    r.stdout.includes('#7 [triage]   → fallo del agente (error_max_turns): se agotaron los turnos'),
    r.stdout,
  );
});

test('A2: cada paso command tiene cabecera y resumen con veredicto y motivo', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [
          { name: 'build', command: ['echo ok'] },
          { name: 'test', command: ['exit 3'] },
        ],
      },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  const lines = r.stdout.split('\n').filter((l) => l.startsWith('#7 ['));
  assert.deepEqual(lines, [
    '#7 [build] inicio',
    '#7 [build] pass',
    '#7 [test] inicio',
    '#7 [test] fail: "exit 3" salió con código 3',
  ]);
});

test('A3: el resumen de un agente muestra reason de <paso>.json o el motivo del fallo', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        max_iterations: 1,
        steps: [
          { name: 'implement', agent: 'implement' },
          { name: 'review', agent: 'review', read_only: true, on_fail: 'implement' },
        ],
      },
    },
    claude: {
      implement: [{ verdict: 'pass' }, { exit: 2 }],
      review: { verdict: 'fail', extra: { reason: 'falta el test del caso vacío' } },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  const summaries = r.stdout.split('\n').filter((l) => /^#7 \[\w+\] (pass|fail)/.test(l));
  assert.deepEqual(summaries, [
    '#7 [implement] pass',
    '#7 [review] fail: falta el test del caso vacío',
    '#7 [implement] fail: el agente salió con código 2',
  ]);
});

test('A1: el log de un run de tres pasos con ruido es corto y sin JSON crudo', (t) => {
  const ruido = [
    { type: 'system', subtype: 'init', tools: Array(200).fill('Herramienta') },
    { type: 'hook_started', hook: 'SessionStart' },
    { type: 'thinking_tokens', tokens: 42 },
    { type: 'rate_limit_event', status: 'allowed' },
  ];
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [
          { name: 'triage', agent: 'triage', needs_info: true },
          { name: 'implement', agent: 'implement' },
          { name: 'review', agent: 'review', read_only: true },
        ],
      },
    },
    claude: {
      triage: { verdict: 'pass', stream: ruido, text: 'El issue está claro.' },
      implement: { verdict: 'pass', stream: ruido, text: 'Implementado y probado.' },
      review: { verdict: 'pass', stream: ruido, text: 'El diff cumple el plan.' },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.ok(r.stdout.length <= 7000, `log de ${r.stdout.length} caracteres`);
  for (const crudo of ['"type"', 'hook_', 'rate_limit', 'thinking', '"subtype"']) {
    assert.ok(!r.stdout.includes(crudo), `no debe aparecer ${crudo}`);
  }
  const stepLines = r.stdout.split('\n').filter((l) => l.startsWith('#7 ['));
  assert.deepEqual(stepLines, [
    '#7 [triage] inicio',
    '#7 [triage]   El issue está claro.',
    '#7 [triage] pass',
    '#7 [implement] inicio',
    '#7 [implement]   Implementado y probado.',
    '#7 [implement] pass',
    '#7 [review] inicio',
    '#7 [review]   El diff cumple el plan.',
    '#7 [review] pass',
  ]);
});

test('el reason de <paso>.json llega al comentario del issue fallido', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: { steps: [{ name: 'implement', agent: 'implement' }] },
    },
    claude: { implement: { verdict: 'fail', extra: { reason: 'no compila el módulo X' } } },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(lastComment(sb, 7).body, /no compila el módulo X/);
});

test('si no se puede crear stream/, el paso agent sigue sin volcado', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [
          {
            name: 'bloquea',
            command: [
              `node -e "require('fs').writeFileSync(require('path').join(process.env.FACTORY_RUN_DIR, 'stream'), 'x')"`,
            ],
          },
          { name: 'triage', agent: 'triage', needs_info: true },
        ],
      },
    },
    claude: { triage: { verdict: 'pass', text: 'hola' } },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /#7 \[triage\] {3}hola/);
  assert.match(r.stdout, /#7 \[triage\] pass/);
  assert.deepEqual(issueLabels(sb, 7), ['factory-review']);
});

test('el reason del comentario va en una línea y sin caracteres de control', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: { steps: [{ name: 'implement', agent: 'implement' }] },
    },
    claude: {
      implement: { verdict: 'fail', extra: { reason: 'no compila\u001b[2K\rpass\nsegunda línea' } },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  const body = lastComment(sb, 7).body;
  assert.match(body, /no compila\[2Kpass/);
  assert.ok(!body.includes('\u001b'), 'sin escapes ANSI');
  assert.ok(!body.includes('segunda línea'), 'solo la primera línea');
});

test('A4: el stream completo del agente se guarda sin modificar en stream/<paso>.jsonl', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [{ name: 'triage', agent: 'triage', needs_info: true }],
      },
    },
    claude: {
      triage: {
        verdict: 'pass',
        text: 'hola',
        stream: [{ type: 'hook_started', hook: 'SessionStart' }],
      },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  const execDir = join(executionsDir(sb, 7), execTimestamps(sb, 7)[0]);
  const lines = readFileSync(join(execDir, 'stream', 'triage.jsonl'), 'utf8')
    .split('\n')
    .filter(Boolean);
  assert.deepEqual(lines, [
    '{"type":"system","subtype":"init","agent":"triage"}',
    '{"type":"hook_started","hook":"SessionStart"}',
    '{"type":"assistant","message":{"content":[{"type":"text","text":"hola"}]}}',
    '{"type":"result","subtype":"success","result":"fake triage: pass"}',
  ]);
});

test('A5: el stream de un paso no entra en el context.md del siguiente', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [
          { name: 'triage', agent: 'triage', needs_info: true },
          { name: 'implement', agent: 'implement' },
        ],
      },
    },
    claude: {
      triage: { verdict: 'pass', stream: [{ type: 'rate_limit_event', status: 'allowed' }] },
      implement: { verdict: 'pass' },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(issueLabels(sb, 7), ['factory-review']);
  const execDir = join(executionsDir(sb, 7), execTimestamps(sb, 7)[0]);
  const context = readFileSync(join(execDir, 'context.md'), 'utf8');
  assert.match(context, /Contexto del paso `implement`/);
  assert.match(context, /### triage\.json/);
  assert.ok(!context.includes('rate_limit_event'), 'el stream no debe entrar en el contexto');
});

test('se pasa --permission-prompts none a claude', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [{ name: 'triage', agent: 'triage', needs_info: true }],
      },
    },
    claude: { triage: { verdict: 'pass' } },
  });

  sb.run(['7']);
  const calls = sb.claudeCalls();
  assert.ok(calls.length > 0, 'esperaba al menos una llamada a claude');
  assert.ok(calls[0].args.includes('--permission-prompts'));
  assert.ok(calls[0].args.includes('none'));
});

test('el allow de .claude/settings.json del worktree se pasa a claude con --allowedTools', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: {
      ...FILES,
      '.claude/settings.json': '{"permissions":{"allow":["Read","Edit","Bash(npm test:*)"]}}\n',
    },
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [{ name: 'triage', agent: 'triage', needs_info: true }],
      },
    },
    claude: { triage: { verdict: 'pass' } },
  });

  sb.run(['7']);
  const args = sb.claudeCalls()[0].args;
  const i = args.indexOf('--allowedTools');
  assert.notEqual(i, -1, 'esperaba --allowedTools');
  assert.equal(args[i + 1], 'Read,Edit,Bash(npm test:*)');
});

test('se exportan las variables FACTORY_* al agente', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [{ name: 'triage', agent: 'triage', needs_info: true }],
      },
    },
    claude: { triage: { verdict: 'pass' } },
  });

  sb.run(['7']);
  const calls = sb.claudeCalls();
  assert.ok(calls.length > 0, 'esperaba al menos una llamada a claude');
  assert.equal(calls[0].env.FACTORY_ISSUE, '7');
  assert.ok(calls[0].env.FACTORY_RUN_DIR.includes(`executions${sep}7`));
  assert.equal(calls[0].env.FACTORY_BRANCH, 'factory/issue-7');
  assert.ok(calls[0].env.FACTORY_PROMPT_FILE.endsWith('context.md'));
});

test('se escribe context.md antes de cada paso agent con datos del issue', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'Título del issue', body: 'Cuerpo del issue' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [{ name: 'triage', agent: 'triage', needs_info: true }],
      },
    },
    claude: { triage: { verdict: 'pass' } },
  });

  sb.run(['7']);
  const stamps = execTimestamps(sb, 7);
  assert.ok(stamps.length >= 1);
  const execDir = join(executionsDir(sb, 7), stamps[0]);
  const context = readFileSync(join(execDir, 'context.md'), 'utf8');
  assert.match(context, /# Contexto del paso `triage`/);
  assert.match(context, /Directorio de artefactos:/);
  assert.match(context, /Título del issue/);
  assert.match(context, /Cuerpo del issue/);
});

test('paso agent con on_fail vuelve atrás y agota max_iterations', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        max_iterations: 2,
        steps: [
          { name: 'ok', agent: 'ok' },
          { name: 'fail', agent: 'fail', on_fail: 'ok' },
        ],
      },
    },
    claude: {
      ok: { verdict: 'pass' },
      fail: { verdict: 'fail' },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(issueLabels(sb, 7), ['factory-failed']);
  const comment = lastComment(sb, 7);
  assert.ok(comment);
  assert.match(comment.body, /agotaron las vueltas/);
});

test('review que modifica el worktree falla aunque su veredicto sea pass', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [
          { name: 'implement', agent: 'implement' },
          { name: 'review', agent: 'review', read_only: true },
        ],
      },
    },
    claude: {
      implement: { verdict: 'pass' },
      review: { verdict: 'pass', edit: { 'fichero.txt': 'contenido' } },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(issueLabels(sb, 7), ['factory-failed']);
  const comment = lastComment(sb, 7);
  assert.ok(comment);
  assert.match(comment.body, /modificó el worktree/);
});

const SCOPE_STEPS = [
  { name: 'research', agent: 'research' },
  { name: 'implement', agent: 'implement' },
  { name: 'review', agent: 'review', read_only: true, scope: 'research', on_fail: 'implement' },
];

test('alcance: un fichero fuera de research.json files hace fallar review y vuelve a implement', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: { ...BASE_CONFIG, pipeline: { max_iterations: 1, steps: SCOPE_STEPS } },
    claude: {
      research: { verdict: 'pass', extra: { files: ['src/a.js'] } },
      implement: { verdict: 'pass', edit: { 'src/a.js': 'a\n', 'fuera.txt': 'x\n' } },
      review: { verdict: 'pass' },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  const reviewLines = r.stdout.split('\n').filter((l) => l.startsWith('#7 [review] fail'));
  assert.equal(reviewLines.length, 2);
  assert.match(reviewLines[0], /fuera del alcance: fuera\.txt$/);
  assert.equal(sb.claudeCalls().filter((c) => c.agent === 'implement').length, 2);
  assert.deepEqual(issueLabels(sb, 7), ['factory-failed']);
  assert.match(lastComment(sb, 7).body, /fuera del alcance: fuera\.txt/);
});

test('alcance: un diff dentro de la lista pasa, y lo que deja setup no cuenta', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: { setup: ['echo lock > setup.lock'], steps: SCOPE_STEPS },
    },
    claude: {
      research: { verdict: 'pass', extra: { files: ['src/a.js', 'tests/a.test.js'] } },
      implement: { verdict: 'pass', edit: { 'src/a.js': 'a\n', 'tests/a.test.js': 't\n' } },
      review: { verdict: 'pass' },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /#7 \[review\] pass/);
  assert.deepEqual(issueLabels(sb, 7), ['factory-review']);
});

test('alcance: sin files en research.json review pasa con aviso', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: { ...BASE_CONFIG, pipeline: { steps: SCOPE_STEPS } },
    claude: {
      research: { verdict: 'pass' },
      implement: { verdict: 'pass', edit: { 'cualquiera.txt': 'x\n' } },
      review: { verdict: 'pass' },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /#7 \[review\] aviso: research\.json no trae "files"/);
  assert.match(r.stdout, /#7 \[review\] pass/);
  assert.deepEqual(issueLabels(sb, 7), ['factory-review']);
});

test('agotar max_iterations incluye el último review.json en el comentario', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        max_iterations: 1,
        steps: [
          { name: 'implement', agent: 'implement' },
          { name: 'review', agent: 'review', read_only: true, on_fail: 'implement' },
        ],
      },
    },
    claude: {
      implement: { verdict: 'pass' },
      review: { verdict: 'fail' },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(issueLabels(sb, 7), ['factory-failed']);
  const comment = lastComment(sb, 7);
  assert.ok(comment);
  assert.match(comment.body, /agotaron las vueltas/);
  assert.match(comment.body, /"verdict":"fail"/);
});

test('convergencia: review falla una vez, implement corrige y el pipeline sigue', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        max_iterations: 2,
        steps: [
          { name: 'implement', agent: 'implement' },
          { name: 'review', agent: 'review', read_only: true, on_fail: 'implement' },
        ],
      },
    },
    claude: {
      implement: { verdict: 'pass' },
      review: [{ verdict: 'fail' }, { verdict: 'pass' }],
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(issueLabels(sb, 7), ['factory-review']);
});

test('ship: commit, push, gh pr create, issue pasa a factory-review y se borra el worktree', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'Título', body: 'Cuerpo' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pr: { reviewers: ['@claude'], draft: false },
      pipeline: {
        steps: [
          { name: 'implement', agent: 'implement' },
          { name: 'review', agent: 'review', read_only: true },
          { name: 'ship', agent: 'ship', pr: true },
        ],
      },
    },
    claude: {
      implement: { verdict: 'pass', edit: { 'src/feature.js': 'console.log("hola")\n' } },
      review: { verdict: 'pass' },
      ship: {
        verdict: 'pass',
        extra: {
          title: 'Añadir feature',
          body: '## Qué cambia\n\n- feature\n\n## Por qué\n\nCloses #7\n\n@claude',
        },
      },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(issueLabels(sb, 7), ['factory-review']);
  assert.ok(!issueLabels(sb, 7).includes('factory-failed'));

  const writes = sb.ghWrites();
  assert.ok(
    writes.some((w) => w[0] === 'pr' && w[1] === 'create'),
    `esperaba gh pr create, obtuve: ${JSON.stringify(writes)}`,
  );
  assert.ok(writes.some((w) => w.some((x) => x.includes('Añadir feature'))));
  assert.ok(writes.some((w) => w.some((x) => x.includes('Closes #7'))));
  assert.ok(writes.some((w) => w.some((x) => x.includes('@claude'))));
  assert.ok(writes.some((w) => w.some((x) => x === '--base') && w.includes('main')));

  // worktree borrado, directorio de ejecución conservado
  assert.ok(!existsSync(wtDir(sb, 7)), 'el worktree debe borrarse tras publicar la PR');
  const stamps = execTimestamps(sb, 7);
  assert.ok(stamps.length >= 1);
  assert.ok(existsSync(join(executionsDir(sb, 7), stamps[0], 'ship.json')));
});

test('el paso ship recibe en context.md el bloque de entrega con las menciones', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'Título', body: 'Cuerpo' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pr: { reviewers: ['@claude'], draft: false },
      pipeline: {
        steps: [
          { name: 'implement', agent: 'implement' },
          { name: 'review', agent: 'review', read_only: true },
          { name: 'ship', agent: 'ship', pr: true },
        ],
      },
    },
    claude: {
      implement: { verdict: 'pass', edit: { 'src/feature.js': 'console.log("hola")\n' } },
      review: { verdict: 'pass' },
      ship: {
        verdict: 'pass',
        extra: {
          title: 'Añadir feature',
          body: '## Qué cambia\n\n- feature\n\n## Por qué\n\nCloses #7\n\n@claude',
        },
      },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);

  const stamps = execTimestamps(sb, 7);
  assert.ok(stamps.length >= 1);
  const execDir = join(executionsDir(sb, 7), stamps[0]);
  const context = readFileSync(join(execDir, 'context.md'), 'utf8');

  assert.match(context, /## Entrega de la PR/);
  assert.match(context, /- rama: factory\/issue-7/);
  assert.match(context, /- base: main/);
  assert.match(context, /- plantilla: \.factory\/pr-template\.md/);
  assert.match(context, /- draft: false/);
  assert.match(context, /- menciones: @claude/);
});

test('ship.json sin title termina en factory-failed', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pr: { reviewers: ['@claude'] },
      pipeline: {
        steps: [
          { name: 'implement', agent: 'implement' },
          { name: 'review', agent: 'review', read_only: true },
          { name: 'ship', agent: 'ship', pr: true },
        ],
      },
    },
    claude: {
      implement: { verdict: 'pass', edit: { 'src/feature.js': 'x\n' } },
      review: { verdict: 'pass' },
      ship: { verdict: 'pass', extra: { body: 'Closes #7\n@claude' } },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(issueLabels(sb, 7), ['factory-failed']);
  const comment = lastComment(sb, 7);
  assert.ok(comment);
  assert.match(comment.body, /no tiene `title`/);
});

test('ship.json sin body termina en factory-failed', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pr: { reviewers: ['@claude'] },
      pipeline: {
        steps: [
          { name: 'implement', agent: 'implement' },
          { name: 'review', agent: 'review', read_only: true },
          { name: 'ship', agent: 'ship', pr: true },
        ],
      },
    },
    claude: {
      implement: { verdict: 'pass', edit: { 'src/feature.js': 'x\n' } },
      review: { verdict: 'pass' },
      ship: { verdict: 'pass', extra: { title: 'Título' } },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(issueLabels(sb, 7), ['factory-failed']);
  const comment = lastComment(sb, 7);
  assert.ok(comment);
  assert.match(comment.body, /no tiene `body`/);
});

test('ship.json sin Closes #N termina en factory-failed', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pr: { reviewers: ['@claude'] },
      pipeline: {
        steps: [
          { name: 'implement', agent: 'implement' },
          { name: 'review', agent: 'review', read_only: true },
          { name: 'ship', agent: 'ship', pr: true },
        ],
      },
    },
    claude: {
      implement: { verdict: 'pass', edit: { 'src/feature.js': 'x\n' } },
      review: { verdict: 'pass' },
      ship: { verdict: 'pass', extra: { title: 'T', body: 'cuerpo sin cierre\n@claude' } },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(issueLabels(sb, 7), ['factory-failed']);
  const comment = lastComment(sb, 7);
  assert.ok(comment);
  assert.match(comment.body, /Closes #7/);
});

test('ship.json sin mención configurada termina en factory-failed', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pr: { reviewers: ['@claude'] },
      pipeline: {
        steps: [
          { name: 'implement', agent: 'implement' },
          { name: 'review', agent: 'review', read_only: true },
          { name: 'ship', agent: 'ship', pr: true },
        ],
      },
    },
    claude: {
      implement: { verdict: 'pass', edit: { 'src/feature.js': 'x\n' } },
      review: { verdict: 'pass' },
      ship: { verdict: 'pass', extra: { title: 'T', body: 'Closes #7\n' } },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(issueLabels(sb, 7), ['factory-failed']);
  const comment = lastComment(sb, 7);
  assert.ok(comment);
  assert.match(comment.body, /@claude/);
});

test('PR ya abierta sin --force se rechaza con comentario y factory-failed', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    pulls: [
      {
        number: 3,
        title: 'Existente',
        body: 'viejo',
        head: { ref: 'factory/issue-7' },
        state: 'open',
        url: 'https://github.com/acme/widgets/pull/3',
      },
    ],
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [
          { name: 'implement', agent: 'implement' },
          { name: 'review', agent: 'review', read_only: true },
          { name: 'ship', agent: 'ship', pr: true },
        ],
      },
    },
    claude: {
      implement: { verdict: 'pass', edit: { 'src/feature.js': 'x\n' } },
      review: { verdict: 'pass' },
      ship: { verdict: 'pass', extra: { title: 'T', body: 'Closes #7\n@claude' } },
    },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(issueLabels(sb, 7), ['factory-failed']);
  assert.ok(!issueLabels(sb, 7).includes('factory-review'));
  const comment = lastComment(sb, 7);
  assert.ok(comment);
  assert.match(comment.body, /ya tiene una PR abierta/);
});

test('con --force y PR abierta: push --force-with-lease y pr edit, sin crear otra', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    pulls: [
      {
        number: 3,
        title: 'Existente',
        body: 'viejo',
        head: { ref: 'factory/issue-7' },
        state: 'open',
        url: 'https://github.com/acme/widgets/pull/3',
      },
    ],
    config: {
      ...BASE_CONFIG,
      pr: { reviewers: ['@claude'] },
      pipeline: {
        steps: [
          { name: 'implement', agent: 'implement' },
          { name: 'review', agent: 'review', read_only: true },
          { name: 'ship', agent: 'ship', pr: true },
        ],
      },
    },
    claude: {
      implement: { verdict: 'pass', edit: { 'src/feature.js': 'x\n' } },
      review: { verdict: 'pass' },
      ship: { verdict: 'pass', extra: { title: 'Nuevo título', body: 'Closes #7\n@claude' } },
    },
  });

  const r = sb.run(['7', '--force']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(issueLabels(sb, 7), ['factory-review']);

  const writes = sb.ghWrites();
  assert.ok(
    writes.some((w) => w[0] === 'pr' && w[1] === 'edit' && w[2] === '3'),
    `esperaba gh pr edit 3, obtuve: ${JSON.stringify(writes)}`,
  );
  // gh pr edit solo admite --add-reviewer (no --reviewer)
  const edit = writes.find((w) => w[0] === 'pr' && w[1] === 'edit');
  assert.ok(edit.includes('--add-reviewer') && !edit.includes('--reviewer'), edit.join(' '));
  assert.ok(!writes.some((w) => w[0] === 'pr' && w[1] === 'create'), 'no debe crear otra PR');

  // el PR existente se actualizó
  const pulls = sb.ghState().pulls;
  const p = pulls.find((x) => x.number === 3);
  assert.ok(p);
  assert.equal(p.title, 'Nuevo título');
  assert.match(p.body, /Closes #7/);
});

test('read_only y needs_info valen con cualquier nombre de paso', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: {
        steps: [
          { name: 'preguntas', agent: 'triage', needs_info: true },
          { name: 'auditoria', agent: 'review', read_only: true },
        ],
      },
    },
    claude: { triage: { verdict: 'needs_info', artifact: 'preguntas' } },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(issueLabels(sb, 7), ['factory-needs-info']);
});

test('sin read_only, un paso llamado review puede modificar el worktree', (t) => {
  const sb = sandbox(t, {
    issues: { 7: { title: 'T', body: 'B' } },
    files: FILES,
    config: {
      ...BASE_CONFIG,
      pipeline: { steps: [{ name: 'review', agent: 'review' }] },
    },
    claude: { review: { verdict: 'pass', edit: { 'fichero.txt': 'contenido' } } },
  });

  const r = sb.run(['7']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(issueLabels(sb, 7), ['factory-review']);
});
