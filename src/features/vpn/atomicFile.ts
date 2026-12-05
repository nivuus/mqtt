/**
 * Atomic replacement of a small root-owned file: write a sibling temp file, fsync, rename over,
 * fsync the directory. A reader (NetworkManager, dnsmasq, the agent after a crash or power loss)
 * sees the old file or the new one, never a truncated one. The temp file may hold a secret, so
 * it is created 0600-or-narrower and removed on every failure path.
 *
 * The temp name starts with `.`: dnsmasq skips such names in a watched directory (dnsmasq 2.91,
 * src/inotify.c:211-215 and 273-276, src/option.c:5664-5666), so a `dhcp-hostsdir` never reads
 * a half-written file.
 */
import { promises as fs } from 'fs';
import { randomBytes } from 'crypto';
import * as path from 'path';

/** Writes `content` to `file` atomically; the file ends with exactly `mode`, whatever the umask. */
export async function writeFileAtomic(file: string, content: string, mode: number): Promise<void> {
  const dir = path.dirname(file);
  const tmp = path.join(dir, `.${path.basename(file)}.${randomBytes(6).toString('hex')}.tmp`);
  const handle = await fs.open(tmp, 'wx', 0o600);
  try {
    try {
      // open() is masked by the umask; chmod is not. Widening only after the open keeps a
      // 0600 file from ever existing with wider bits.
      await handle.chmod(mode);
      await handle.writeFile(content, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.rename(tmp, file);
  } catch (err) {
    await fs.rm(tmp, { force: true });
    throw err;
  }
  const dirHandle = await fs.open(dir, 'r');
  try {
    await dirHandle.sync();
  } finally {
    await dirHandle.close();
  }
}

export function writeFileAtomic0600(file: string, content: string): Promise<void> {
  return writeFileAtomic(file, content, 0o600);
}
