// src/utils/__tests__/winrm.test.ts
//
// Guest commands go through the console's winvm, which owns the guest address,
// account and password. These tests run the real client against a fake winvm
// (a shell script reproducing winrm_exec.py's output contract), not a mock.

import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { createWinRMClient, WinRMClient } from '../winrm';
import logger from '../logger';

const windowsVm: Record<string, unknown> = {};
jest.mock('../../config', () => ({
  getConfigManager: jest.fn(() => ({ config: { windows_vm: windowsVm } })),
}));

let dir: string;

/** A fake winvm running `body`; it records its argv and environment first. */
function fakeWinvm(body: string): string {
  const path = join(dir, 'winvm');
  writeFileSync(path, `#!/bin/sh
printf '%s\\n' "$#" "$1" > "${dir}/argv"
env > "${dir}/env"
${body}
`);
  chmodSync(path, 0o755);
  return path;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'winvm-'));
  for (const key of Object.keys(windowsVm)) delete windowsVm[key];
  for (const level of ['debug', 'info', 'warn', 'error'] as const) {
    jest.spyOn(logger, level).mockImplementation(() => logger);
  }
});

afterEach(() => {
  delete process.env.WINDOWS_ADMIN_PASSWORD;
  rmSync(dir, { recursive: true, force: true });
  jest.restoreAllMocks();
});

describe('WinRM through the console winvm', () => {
  it('needs no password of its own and returns the remote output', async () => {
    windowsVm.client = fakeWinvm(`printf '%s\\n' 'nivuus-win\\administrator'`);
    await expect(createWinRMClient().executeCommand('whoami')).resolves.toBe('nivuus-win\\administrator\n');
  });

  it('hands the whole command line to winvm as one argument, never to a host shell', async () => {
    windowsVm.client = fakeWinvm('echo ok');
    await createWinRMClient().executeCommand('tasklist /NH | findstr /i sunshine.exe & echo $(id)');
    expect(readFileSync(join(dir, 'argv'), 'utf8')).toBe('1\ntasklist /NH | findstr /i sunshine.exe & echo $(id)\n');
  });

  it('reads a remote non-zero exit as an answer: findstr finding nothing means "not running"', async () => {
    windowsVm.client = fakeWinvm('exit 1');
    const client = createWinRMClient();
    await expect(client.executeCommand('tasklist /NH | findstr /i parsecd.exe')).resolves.toBe('');
    await expect(client.isProcessRunning('parsecd.exe')).resolves.toBe(false);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('returns the remote output when the remote command also wrote to its stderr', async () => {
    windowsVm.client = fakeWinvm(`echo partial; echo '[stderr] access denied' >&2; exit 5`);
    await expect(createWinRMClient().executeCommand('smartctl -j -a /dev/sda')).resolves.toBe('partial\n');
  });

  it('rejects when the console has no password file, although its exit code equals findstr\'s', async () => {
    windowsVm.client = fakeWinvm(
      `echo 'error: password file not found: /var/lib/nivuus/guest/secrets/windows-admin.pass' >&2; exit 1`);
    await expect(createWinRMClient().executeCommand('hostname')).rejects.toThrow(/password file not found/);
  });

  it.each([
    [69, 'error: cannot reach guest at 192.168.3.2:5985: timed out'],
    [77, 'error: guest rejected the credentials at 192.168.3.2:5985 for user Administrator'],
    [76, 'error: WinRM protocol error from guest at 192.168.3.2:5985: WinRMError'],
  ])('rejects on a client failure (exit %i), so no caller parses it as output', async (code, message) => {
    windowsVm.client = fakeWinvm(`echo '${message}' >&2; exit ${code}`);
    await expect(createWinRMClient().executeCommand('hostname')).rejects.toThrow(message);
  });

  it('rejects when winvm hangs past its timeout, rather than reading the kill as "nothing found"', async () => {
    const client = new WinRMClient(fakeWinvm('exec sleep 30'), 300);
    await expect(client.executeCommand('tasklist /NH | findstr /i sunshine.exe')).rejects.toThrow(/SIGTERM/);
  });

  it('rejects when winvm floods its output past the limit, rather than returning the truncated part', async () => {
    const client = new WinRMClient(fakeWinvm('head -c 2000000 /dev/zero; exit 1'), 10000);
    await expect(client.executeCommand('hostname')).rejects.toThrow(/output limit/);
  });

  it('rejects, naming the console package, when winvm is not installed', async () => {
    windowsVm.client = join(dir, 'absent-winvm');
    await expect(createWinRMClient().executeCommand('hostname')).rejects.toThrow(/console package/);
  });

  it('ignores a password from the environment or the YAML, says so, and never passes it on', async () => {
    process.env.WINDOWS_ADMIN_PASSWORD = 'stale-copy-from-env';
    Object.assign(windowsVm, { username: 'Administrateur', password: 'stale-copy-from-yaml' });
    windowsVm.client = fakeWinvm('echo ok');
    await expect(createWinRMClient().executeCommand('hostname')).resolves.toBe('ok\n');
    const childEnv = readFileSync(join(dir, 'env'), 'utf8');
    expect(childEnv).not.toContain('stale-copy-from');
    expect(logger.warn).toHaveBeenCalledWith(expect.stringMatching(/WINDOWS_ADMIN_PASSWORD ignored/));
    expect(logger.warn).toHaveBeenCalledWith(expect.stringMatching(/windows_vm\.username, windows_vm\.password ignored/));
  });
});
