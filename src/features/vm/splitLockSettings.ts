// src/features/vm/splitLockSettings.ts
//
// How the kernel handles split locks, attached to the last trap the watcher saw.
//
// split_lock_detect is a boot parameter (arch/x86/kernel/cpu/bus_lock.c registers it with
// __setup and parses it from the command line), not a module parameter: there is no
// /sys/module/kernel/parameters/split_lock_detect to read. Its mode is on /proc/cmdline;
// without it the kernel uses "warn" on a CPU that detects split locks, which is the only
// case where this is read (a trap was seen). kernel.split_lock_mitigate (Linux 6.2+) is the
// runtime knob: 1 slows a trapping task down (the default), 0 only warns.

import { promises as fs } from 'fs';

const CMDLINE = '/proc/cmdline';
const MITIGATE_SYSCTL = '/proc/sys/kernel/split_lock_mitigate';
const KERNEL_DEFAULT_MODE = 'warn';

export interface SplitLockSettings {
  split_lock_detect_setting: string;
  split_lock_mitigate: string;
}

type ReadText = (path: string) => Promise<string>;
const readText: ReadText = (path) => fs.readFile(path, 'utf8');

/** The split_lock_detect mode on a kernel command line; the last occurrence wins. */
export function parseSplitLockDetect(cmdline: string): string {
  let mode = KERNEL_DEFAULT_MODE;
  for (const word of cmdline.trim().split(/\s+/)) {
    if (word.startsWith('split_lock_detect=')) mode = word.slice('split_lock_detect='.length);
  }
  return mode;
}

/** Both settings, read from /proc without running a command. */
export async function readSplitLockSettings(read: ReadText = readText): Promise<SplitLockSettings> {
  const cmdline = await read(CMDLINE);
  let mitigate = 'not_available';
  try {
    mitigate = (await read(MITIGATE_SYSCTL)).trim();
  } catch (error) {
    // Absent before Linux 6.2 or without CONFIG_SYSCTL: a fact about the kernel, not a fault.
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  return { split_lock_detect_setting: parseSplitLockDetect(cmdline), split_lock_mitigate: mitigate };
}
