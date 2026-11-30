// src/features/vm/__tests__/splitLockSettings.test.ts
//
// split_lock_detect is a kernel boot parameter (arch/x86/kernel/cpu/bus_lock.c, __setup),
// not a module parameter: /sys/module/kernel/parameters/split_lock_detect never exists, so
// reading it failed, and logged an error, on every cycle. The mode is read from the kernel
// command line; the runtime knob is the kernel.split_lock_mitigate sysctl.

import { parseSplitLockDetect, readSplitLockSettings } from '../splitLockSettings';

describe('parseSplitLockDetect', () => {
  it('reads the mode given on the kernel command line', () => {
    expect(parseSplitLockDetect('root=UUID=x ro split_lock_detect=fatal quiet\n')).toBe('fatal');
    expect(parseSplitLockDetect('split_lock_detect=ratelimit:10')).toBe('ratelimit:10');
  });

  it('takes the last occurrence, as the kernel does', () => {
    expect(parseSplitLockDetect('split_lock_detect=off split_lock_detect=warn')).toBe('warn');
  });

  it('reports the kernel default when the command line sets nothing', () => {
    expect(parseSplitLockDetect('root=UUID=x ro quiet intel_idle.max_cstate=3\n')).toBe('warn');
  });

  it('does not mistake another parameter for it', () => {
    expect(parseSplitLockDetect('no_split_lock_detect=off')).toBe('warn');
  });
});

describe('readSplitLockSettings', () => {
  const files = (map: Record<string, string>) => async (path: string) => {
    if (path in map) return map[path];
    throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
  };

  it('reads the boot mode and the mitigation sysctl from /proc', async () => {
    const read = files({ '/proc/cmdline': 'ro quiet\n', '/proc/sys/kernel/split_lock_mitigate': '1\n' });
    await expect(readSplitLockSettings(read)).resolves.toEqual({ split_lock_detect_setting: 'warn', split_lock_mitigate: '1' });
  });

  it('says not_available for a kernel without the sysctl (before 6.2)', async () => {
    const read = files({ '/proc/cmdline': 'split_lock_detect=fatal' });
    await expect(readSplitLockSettings(read)).resolves.toEqual({ split_lock_detect_setting: 'fatal', split_lock_mitigate: 'not_available' });
  });
});
