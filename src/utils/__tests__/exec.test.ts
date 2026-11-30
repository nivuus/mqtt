// src/utils/__tests__/exec.test.ts

import { execute_argv, execute_argv_input, execute_command } from "../exec";
import logger from '../logger';

beforeEach(() => {
  // Pristine test output: every log line goes to a silent spy.
  jest.spyOn(logger, 'debug').mockImplementation(() => {});
  jest.spyOn(logger, 'info').mockImplementation(() => {});
  jest.spyOn(logger, 'warn').mockImplementation(() => {});
  jest.spyOn(logger, 'error').mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('execute_argv — shell metacharacters are inert', () => {
  it('passes ";" and a chained command as a single literal argument', async () => {
    // Under a shell, `echo hello; whoami` would ALSO run `whoami`. With execFile
    // there is no shell, so the whole string is one literal argv element.
    const result = await execute_argv('echo', ['hello; whoami']);
    expect(result.exitCode).toBe(0);
    expect(result.stdout.trim()).toBe('hello; whoami');
  });

  it('does not perform command substitution $(...)', async () => {
    const result = await execute_argv('echo', ['$(whoami)']);
    expect(result.exitCode).toBe(0);
    expect(result.stdout.trim()).toBe('$(whoami)');
  });

  it('does not interpret a pipe', async () => {
    const result = await execute_argv('echo', ['a | b']);
    expect(result.exitCode).toBe(0);
    expect(result.stdout.trim()).toBe('a | b');
  });

  it('does not interpret backticks', async () => {
    const result = await execute_argv('echo', ['`whoami`']);
    expect(result.exitCode).toBe(0);
    expect(result.stdout.trim()).toBe('`whoami`');
  });

  it('logs an exit code declared as an answer at debug, not as a failure', async () => {
    const result = await execute_argv('false', [], { answerExitCodes: [1] });
    expect(result.exitCode).toBe(1);
    expect(logger.warn).not.toHaveBeenCalled();
    await execute_argv('false', []);
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it('propagates a non-zero exit code', async () => {
    const result = await execute_argv('false', []);
    expect(result.exitCode).toBe(1);
  });

  it('reports a program that cannot be spawned as spawnError, distinct from an exit code', async () => {
    const missing = await execute_argv('definitely-not-a-real-program-xyz', []);
    expect(missing).toMatchObject({ exitCode: 1, spawnError: 'ENOENT' });
    const failed = await execute_argv('false', []);
    expect(failed.spawnError).toBeUndefined();
    const missingWithInput = await execute_argv_input('definitely-not-a-real-program-xyz', [], 'x');
    expect(missingWithInput.spawnError).toBe('ENOENT');
  });

  it('returns exit code 1 when the program does not exist (ENOENT)', async () => {
    const result = await execute_argv('this-binary-does-not-exist-xyz', []);
    expect(result.exitCode).toBe(1);
  });

  it('mirrors the CommandResult shape of execute_command', async () => {
    const result = await execute_argv('echo', ['ok']);
    expect(result).toHaveProperty('stdout');
    expect(result).toHaveProperty('stderr');
    expect(result).toHaveProperty('exitCode');
  });
});

describe('force-kill of a child that outlives its timeout', () => {
  // A shell that ignores the SIGTERM sent at the timeout, so only the SIGKILL
  // fallback (armed for timeout + 5 s) can end it before its loop does. The
  // loop is bounded at 20 s, past the test timeout: a regression fails the
  // test without leaving a process behind for long.
  const IGNORES_SIGTERM = 'trap "" TERM; i=0; while [ "$i" -lt 20 ]; do sleep 1; i=$((i + 1)); done';
  const TEST_TIMEOUT_MS = 15000;

  it('execute_argv kills the child itself and resolves', async () => {
    const result = await execute_argv('sh', ['-c', IGNORES_SIGTERM], { timeoutMs: 300 });

    expect(result.exitCode).toBe(1);
  }, TEST_TIMEOUT_MS);

  it('execute_command kills the shell itself and resolves', async () => {
    // A whitelisted prefix, then the same script run by the spawned shell.
    const result = await execute_command(`cat /dev/null; ${IGNORES_SIGTERM}`, false, 300);

    expect(result.exitCode).not.toBe(0);
  }, TEST_TIMEOUT_MS);
});

describe("execute_argv_input — stdin is fed, never logged", () => {
  it("feeds the input on stdin", async () => {
    const result = await execute_argv_input("cat", [], "table inet t\n");
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe("table inet t\n");
  });

  it("propagates a non-zero exit code", async () => {
    const result = await execute_argv_input("sh", ["-c", "cat >/dev/null; exit 3"], "x");
    expect(result.exitCode).toBe(3);
  });

  it("never logs the input", async () => {
    const secret = "do-not-log-this-input";
    await execute_argv_input("sh", ["-c", "cat >/dev/null; exit 2"], secret);
    const logged = [logger.debug, logger.info, logger.warn, logger.error]
      .flatMap(fn => (fn as jest.Mock).mock.calls.flat().map(String));
    expect(logged.some(line => line.includes(secret))).toBe(false);
  });

  const logged = () => [logger.debug, logger.info, logger.warn, logger.error]
    .flatMap(fn => (fn as jest.Mock).mock.calls.flat().map(String));

  it("never logs input a failing child echoes on stderr, but returns it", async () => {
    const secret = "secret-echoed-on-stderr";
    const result = await execute_argv_input("sh", ["-c", "cat >&2; exit 1"], secret);
    expect(result).toEqual({ stdout: "", stderr: secret, exitCode: 1 });
    expect(logged().some(line => line.includes(secret))).toBe(false);
  });

  it("never logs input a succeeding child echoes on stdout, but returns it", async () => {
    const secret = "secret-echoed-on-stdout";
    const result = await execute_argv_input("cat", [], secret);
    expect(result.stdout).toBe(secret);
    expect(logged().some(line => line.includes(secret))).toBe(false);
  });
});

describe("quiet option — routine read-only calls log at debug", () => {
  const attempted = (spy: jest.SpyInstance) =>
    spy.mock.calls.filter(args => String(args[0]).startsWith("Attempting to execute"));

  it("logs the attempt at info by default", async () => {
    await execute_argv("true", []);
    expect(attempted(logger.info as unknown as jest.SpyInstance)).toHaveLength(1);
    expect(attempted(logger.debug as unknown as jest.SpyInstance)).toHaveLength(0);
  });

  it("logs the attempt at debug only when quiet", async () => {
    await execute_argv("true", [], { quiet: true });
    expect(attempted(logger.info as unknown as jest.SpyInstance)).toHaveLength(0);
    expect(attempted(logger.debug as unknown as jest.SpyInstance)).toHaveLength(1);
  });

  it("still warns about a failure when quiet", async () => {
    await execute_argv("false", [], { quiet: true });
    expect(logger.warn).toHaveBeenCalled();
  });
});

describe("redactArgs — argv entries that must never be logged", () => {
  const logged = () => [logger.debug, logger.info, logger.warn, logger.error]
    .flatMap(fn => (fn as jest.Mock).mock.calls.flat().map(String));

  it("still passes the entry to the program", async () => {
    const result = await execute_argv("sh", ["-c", 'printf "%s" "$0"', "the-real-value"], { redactArgs: [2] });
    expect(result.stdout).toBe("the-real-value");
  });

  it("keeps the entry out of the attempt line and the failure line", async () => {
    const secret = "do-not-log-this-arg";
    const result = await execute_argv("sh", ["-c", "exit 2", secret], { redactArgs: [2] });
    expect(result.exitCode).toBe(2);
    expect(logged().some(line => line.includes(secret))).toBe(false);
    expect(logged().some(line => line.includes("Attempting to execute argv command: sh -c exit 2 ***"))).toBe(true);
  });

  it("keeps the entry out of the timeout line", async () => {
    const secret = "do-not-log-this-arg-either";
    await execute_argv("sh", ["-c", "sleep 5", secret], { redactArgs: [2], timeoutMs: 200 });
    expect(logged().some(line => line.includes(secret))).toBe(false);
  });
});

describe("child environment", () => {
  const SECRET_VARS = ["MQTT_PASSWORD", "NUT_PASSWORD", "NIVUUS_WS_TOKEN", "WINDOWS_ADMIN_PASSWORD"];

  beforeEach(() => { for (const name of SECRET_VARS) process.env[name] = `value-of-${name}`; });
  afterEach(() => { for (const name of SECRET_VARS) delete process.env[name]; });

  it.each([
    ["execute_argv", () => execute_argv("env", [])],
    ["execute_argv_input", () => execute_argv_input("env", [], "")],
    // A whitelisted prefix; the shell's children inherit its environment.
    ["execute_command", () => execute_command("cat /proc/self/environ | tr '\\0' '\\n'", false)],
  ])("%s does not hand the agent's secrets to the child", async (_name, run) => {
    const { stdout, exitCode } = await run();
    expect(exitCode).toBe(0);
    // Booleans only: a failure must not print the environment into the test log.
    expect(SECRET_VARS.filter(name => stdout.includes(`value-of-${name}`))).toEqual([]);
    expect(/^PATH=/m.test(stdout)).toBe(true);
    expect(/^LC_ALL=C\.utf8$/m.test(stdout)).toBe(true);
  });
});

describe("how a run ended reaches the caller", () => {
  // Past the 1 MiB maxBuffer: Node kills the child and reports a string error code.
  const OVERFLOW = "head -c 2000000 /dev/zero";
  const warned = () => (logger.warn as unknown as jest.Mock).mock.calls.flat().map(String);

  it.each([
    ["execute_command", () => execute_command("/bin/sh -c 'exit 7'", false)],
    ["execute_argv", () => execute_argv("sh", ["-c", "exit 7"])],
  ])("%s returns the program's own exit code", async (_name, run) => {
    expect(await run()).toEqual({ stdout: "", stderr: "", exitCode: 7 });
  });

  it.each([
    ["execute_command", () => execute_command("/bin/sh -c 'sleep 5'", false, 200)],
    ["execute_argv", () => execute_argv("sh", ["-c", "sleep 5"], { timeoutMs: 200 })],
  ])("%s reports a timed-out run as exit code 1 with the signal that ended it", async (_name, run) => {
    const result = await run();
    expect(result).toMatchObject({ exitCode: 1, signal: "SIGTERM" });
    expect(result.spawnError).toBeUndefined();
  });

  it.each([
    // A whitelisted prefix, then the spawned shell kills itself ($$ is that shell).
    ["execute_command", () => execute_command("cat /dev/null; kill -9 $$", false)],
    ["execute_argv", () => execute_argv("sh", ["-c", "kill -9 $$"])],
  ])("%s reports a run killed by a signal as exit code 1 with that signal", async (_name, run) => {
    expect(await run()).toMatchObject({ exitCode: 1, signal: "SIGKILL" });
  });

  it.each([
    ["execute_command", () => execute_command(`/bin/sh -c '${OVERFLOW}'`, false)],
    ["execute_argv", () => execute_argv("sh", ["-c", OVERFLOW])],
  ])("%s reports output past the buffer as an overflow, not a spawn failure nor a timeout", async (_name, run) => {
    const result = await run();
    expect(result.exitCode).toBe(1);
    expect(result.outputLimitExceeded).toBe(true);
    expect(result.spawnError).toBeUndefined();
    expect(warned().some(line => line.includes("timed out"))).toBe(false);
    expect(warned().some(line => line.includes("output limit"))).toBe(true);
  });
});
