import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test';
import { runDoctor, type DoctorReport } from '../src/commands/doctor.ts';
import { checkManagedGuardSchemaDrift } from '../src/commands/doctor/checks/managed-guard.ts';
import { _resetCliExitVerdictForTests, currentExitCode } from '../src/core/cli-force-exit.ts';
import { PGLiteEngine } from '../src/core/pglite-engine.ts';

let engine: PGLiteEngine;

beforeAll(async () => {
  engine = new PGLiteEngine();
  await engine.connect({});
  await engine.initSchema();
}, 120_000);

afterAll(async () => { await engine.disconnect(); });

test('doctor grades the guarded table visible on the search path', async () => {
  await engine.executeRaw('CREATE SCHEMA guard_probe');
  await engine.executeRaw('SET search_path TO guard_probe, public');
  const clean = { status: 'ok', details: { extra_columns: [] } };
  expect(await checkManagedGuardSchemaDrift(engine)).toMatchObject(clean);

  await engine.executeRaw('ALTER TABLE public.pages ADD COLUMN required_extra text NOT NULL');
  await expect(engine.executeRaw("INSERT INTO pages (slug, type, title) VALUES ('probe', 'note', 'Probe')"))
    .rejects.toMatchObject({ code: '23502', column: 'required_extra' });

  const output = spyOn(console, 'log').mockImplementation(() => {});
  const previousExitCode = process.exitCode;
  _resetCliExitVerdictForTests();
  try {
    await runDoctor(engine, ['--only', 'managed_guard_schema_drift', '--scope=brain', '--json']);
    const report: DoctorReport = JSON.parse(output.mock.calls.at(-1)![0]);
    expect(report.checks.find(check => check.name === 'managed_guard_schema_drift')).toMatchObject({
      status: 'fail', details: { columns: [{ column: 'pages.required_extra', class: 'blocks_inserts' }] },
    });
    expect(currentExitCode()).toBe(1);
  } finally {
    output.mockRestore();
    _resetCliExitVerdictForTests();
    process.exitCode = previousExitCode;
  }

  await engine.executeRaw('CREATE TABLE guard_probe.pages (id integer)');
  expect(await checkManagedGuardSchemaDrift(engine)).toMatchObject(clean);
});
