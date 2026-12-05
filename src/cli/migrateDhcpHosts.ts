/**
 * One-time move of the hand-written `dhcp-host=MAC,IP` lines of NetworkManager's `domain.conf` into
 * the reservation directory the agent owns (one `<mac>.conf` per reservation, see dhcpHostsFile.ts).
 * `planMigration` is pure; `main` does the I/O, as root, and puts everything back if `dnsmasq --test`
 * rejects the result.
 *
 * Usage: `mqtt-system-agent migrate-dhcp-hosts [--dry-run] [--label <mac>=<text>]...`. A `--label`
 * replaces the label taken from the legacy comment; it is refused, not cut, when checkLabel refuses it.
 */
import { promises as fs } from 'fs';
import * as path from 'path';
import { parseArgs } from 'util';
import {
  checkLabel,
  fileNameFor,
  formatReservation,
  hostEntriesOf,
  hostsDirConfigured,
  MAX_LABEL_CODE_POINTS,
  normaliseMac,
  ownedReservation,
  parseLegacyLines,
  unparsedHostLines,
  type Reservation,
} from '../features/network/dhcpHostsFile';
import { ForeignFile, ignoredByDnsmasq, ipToInt, isCanonicalIPv4 } from '../features/network/dhcpReservations';
import { writeFileAtomic } from '../features/vpn/atomicFile';
import { execute_argv } from '../utils/exec';

export const DEFAULT_DOMAIN_CONF = '/etc/NetworkManager/dnsmasq-shared.d/domain.conf';
export const DEFAULT_HOSTS_DIR = '/etc/dnsmasq-dhcp-hosts.d';
/**
 * Outside every directory dnsmasq loads: a backup left in NetworkManager's conf-dir is read as
 * configuration (dnsmasq skips only `.`-prefixed, `~`-suffixed and `#...#` names), so the legacy lines
 * would never retire and a rollback would duplicate every reserved address.
 */
export const DEFAULT_BACKUP_DIR = '/var/backups/nivuus';

const MANAGED_HEADER =
  '# DHCP reservations: managed from Home Assistant (Serveur → Network), files in /etc/dnsmasq-dhcp-hosts.d';

export interface MigrationPlan {
  files: { name: string; content: string }[];
  newDomainConf: string;
  conflicts: string[];
  /** Labels that could not be kept as written; `original` is the legacy comment. */
  shortened: { mac: string; original: string }[];
  /** MACs already present, identically, in the directory: nothing to write for them. */
  skipped: string[];
  /** The domain.conf lines the rewrite drops: each host line and the comment line above it. */
  removed: { line: number; text: string }[];
}

/** A comment that is a disabled config line (`dhcp-host=...`, `dhcp-option=...`), not a name. */
const looksLikeConfigLine = (text: string): boolean => /^[a-z][a-z0-9-]*=/i.test(text);

function labelFor(comment: string | undefined): { label: string; changed: boolean } {
  const cleaned = (comment ?? '').replace(/^[#\s]+/, '').trim();
  if (cleaned === '') return { label: '', changed: false };
  if (looksLikeConfigLine(cleaned) || checkLabel(cleaned) === 'control') return { label: '', changed: true };
  // Too long: no cut, which could split a grapheme and would need ICU segmentation that the
  // packaged small-icu Node crashes on. The label is left empty and listed; the operator passes --label.
  if (checkLabel(cleaned) === 'too-long') return { label: '', changed: true };
  return { label: cleaned, changed: false };
}

export function planMigration(
  domainConf: string,
  existing: Reservation[],
  labels: Record<string, string> = {},
  /**
   * Files of the directory that are not reservation files (ownedReservation): a planned file may not
   * overwrite one, and a legacy line whose MAC or address one of them names is a conflict.
   */
  foreign: ForeignFile[] = [],
): MigrationPlan {
  const plan: MigrationPlan = { files: [], newDomainConf: domainConf, conflicts: [], shortened: [], skipped: [], removed: [] };
  plan.conflicts = unparsedHostLines(domainConf).map(
    (n) => `line ${n}: this dhcp-host= line cannot be read (extra fields, bad MAC or bad address); fix it by hand`,
  );
  const legacy = parseLegacyLines(domainConf);
  const byMac = new Map<string, number[]>();
  const byIp = new Map<string, Set<string>>();
  for (const l of legacy) {
    byMac.set(l.mac, [...(byMac.get(l.mac) ?? []), l.line]);
    byIp.set(l.ip, (byIp.get(l.ip) ?? new Set()).add(l.mac));
  }
  const existingByMac = new Map(existing.map((r) => [r.mac, r]));
  const existingByIp = new Map(existing.map((r) => [r.ip, r]));

  for (const l of legacy) {
    const where = `line ${l.line} (${l.mac},${l.ip})`;
    const lines = byMac.get(l.mac) ?? [];
    if (!isCanonicalIPv4(l.ip)) plan.conflicts.push(`${where}: the address is not canonical (no leading zeros allowed)`);
    else if (lines.length > 1) plan.conflicts.push(`${where}: the MAC also appears on lines ${lines.join(', ')}`);
    else if ((byIp.get(l.ip)?.size ?? 0) > 1) plan.conflicts.push(`${where}: the address is given to several MACs`);
    else {
      const have = existingByMac.get(l.mac);
      const owner = existingByIp.get(l.ip);
      const namedBy = foreign.find((f) => f.macs.includes(l.mac));
      const givenBy = foreign.find((f) => f.ips.some((ip) => ipToInt(ip) === ipToInt(l.ip)));
      if (foreign.some((f) => f.name === fileNameFor(l.mac))) {
        plan.conflicts.push(`${where}: ${fileNameFor(l.mac)} exists in the directory but is not a reservation file`);
      } else if (namedBy) {
        plan.conflicts.push(`${where}: ${namedBy.name}, which is not a reservation file, also names this MAC`);
      } else if (givenBy) {
        plan.conflicts.push(`${where}: ${givenBy.name}, which is not a reservation file, also gives this address`);
      } else if (have && have.ip !== l.ip) plan.conflicts.push(`${where}: ${fileNameFor(l.mac)} already reserves ${have.ip}`);
      else if (!have && owner) plan.conflicts.push(`${where}: ${l.ip} is already reserved for ${owner.mac}`);
      else if (have) plan.skipped.push(l.mac);
      else {
        const fixed = labels[l.mac];
        const { label, changed } = fixed !== undefined ? { label: fixed, changed: false } : labelFor(l.comment);
        if (changed) plan.shortened.push({ mac: l.mac, original: l.comment ?? '' });
        plan.files.push({ name: fileNameFor(l.mac), content: formatReservation({ mac: l.mac, ip: l.ip, label }) });
      }
    }
  }
  if (plan.conflicts.length > 0) {
    // Nothing is to be written: a line we cannot move must never be dropped.
    return { ...plan, files: [], skipped: [], newDomainConf: domainConf };
  }

  const drop = new Set<number>(); // 0-based indexes
  const rows = domainConf.split('\n');
  for (const l of legacy) {
    drop.add(l.line - 1);
    if (l.line >= 2 && rows[l.line - 2].trim().startsWith('#')) drop.add(l.line - 2);
  }
  plan.removed = [...drop].sort((a, b) => a - b).map((i) => ({ line: i + 1, text: rows[i] }));
  if (legacy.length > 0) {
    const first = Math.min(...drop);
    plan.newDomainConf = rows.flatMap((row, i) => (i === first ? [MANAGED_HEADER] : drop.has(i) ? [] : [row])).join('\n');
  }
  return plan;
}

export interface MainOptions {
  domainConf?: string;
  hostsDir?: string;
  backupDir?: string;
  /** Effective uid; defaults to the process's. Only root may run a real migration. */
  uid?: number;
  now?: () => Date;
  log?: (line: string) => void;
}

function describePlan(plan: MigrationPlan, domainConf: string, foreign: ForeignFile[], log: (line: string) => void): void {
  for (const f of plan.files) log(`would write ${f.name}: ${f.content.trimEnd().replace(/\n/g, ' | ')}`);
  for (const mac of plan.skipped) log(`already in the directory, nothing to write: ${mac}`);
  for (const r of plan.removed) log(`would remove from ${path.basename(domainConf)}, line ${r.line}: ${r.text}`);
  for (const s of plan.shortened) log(`label not kept as written for ${s.mac} (legacy comment: ${JSON.stringify(s.original)})`);
  for (const f of foreign) log(`left untouched, not a reservation file: ${f.name}`);
  for (const c of plan.conflicts) log(`CONFLICT ${c}`);
}

/**
 * The reservation files of the directory and the other files, classified as the store does. A file
 * that cannot be read stops the migration (the error propagates); a directory entry is listed as foreign.
 */
async function readExisting(dir: string): Promise<{ existing: Reservation[]; foreign: ForeignFile[] }> {
  const existing: Reservation[] = [];
  const foreign: ForeignFile[] = [];
  let names: string[] = [];
  try {
    names = await fs.readdir(dir);
  } catch (err: any) {
    if (err.code !== 'ENOENT') throw err;
  }
  for (const name of names.sort()) {
    if (ignoredByDnsmasq(name)) continue;
    let text = '';
    try {
      text = await fs.readFile(path.join(dir, name), 'utf8');
    } catch (err: any) {
      if (err.code !== 'EISDIR') throw err;
    }
    const owned = ownedReservation(name, text);
    if (owned) existing.push(owned);
    else foreign.push({ name, ...hostEntriesOf(text) });
  }
  return { existing, foreign };
}

const USAGE = 'Usage: mqtt-system-agent migrate-dhcp-hosts [--dry-run] [--label <mac>=<text>]...';

/** The options, or the reason they are refused. Labels are keyed by normalised MAC. */
export function parseOptions(argv: string[]): { dryRun: boolean; labels: Record<string, string> } | { error: string } {
  let values: { 'dry-run'?: boolean; label?: string[] };
  try {
    ({ values } = parseArgs({
      args: argv,
      options: { 'dry-run': { type: 'boolean' }, label: { type: 'string', multiple: true } },
      strict: true,
      allowPositionals: false,
    }));
  } catch (err) {
    return { error: `${(err as Error).message}\n${USAGE}` };
  }
  const labels: Record<string, string> = {};
  for (const option of values.label ?? []) {
    const at = option.indexOf('=');
    const mac = at < 0 ? null : normaliseMac(option.slice(0, at));
    if (mac === null) return { error: `--label ${option}: expected <mac>=<text> with a unicast MAC address.\n${USAGE}` };
    const text = option.slice(at + 1);
    const check = checkLabel(text);
    if (check === 'control') return { error: `--label for ${mac}: the text holds a control, line break or bidi control character.` };
    if (check === 'too-long') return { error: `--label for ${mac}: the text is longer than ${MAX_LABEL_CODE_POINTS} code points.` };
    if (mac in labels) return { error: `--label for ${mac} is given twice.` };
    labels[mac] = text;
  }
  return { dryRun: values['dry-run'] === true, labels };
}

/** Returns the process exit code. */
export async function main(argv: string[], opts: MainOptions = {}): Promise<number> {
  const log = opts.log ?? ((line: string) => console.log(line));
  const domainConf = opts.domainConf ?? DEFAULT_DOMAIN_CONF;
  const hostsDir = opts.hostsDir ?? DEFAULT_HOSTS_DIR;
  const options = parseOptions(argv);
  if ('error' in options) {
    log(options.error);
    return 1;
  }
  const { dryRun, labels } = options;
  const uid = opts.uid ?? process.getuid?.();
  if (uid !== 0) {
    log('This command rewrites system files: run it as root.');
    return 1;
  }

  // Stat first: reading may bump the access time.
  const before = await fs.stat(domainConf);
  const original = await fs.readFile(domainConf, 'utf8');
  const mode = before.mode & 0o7777;
  if (!hostsDirConfigured(original, hostsDir)) {
    // Without it the files would be written for nobody and the legacy lines removed: every reservation lost.
    log(`${domainConf} has no dhcp-hostsdir=${hostsDir} line, so dnsmasq would not read the migrated reservations.`);
    log('Nothing was written: add that line (and restart the LAN connections) first.');
    return 1;
  }
  const legacyMacs = new Set(parseLegacyLines(original).map((l) => l.mac));
  const stray = Object.keys(labels).filter((mac) => !legacyMacs.has(mac));
  if (stray.length > 0) {
    log(`--label given for ${stray.join(', ')}, which has no dhcp-host= line in ${domainConf}. Nothing was written.`);
    return 1;
  }
  const { existing, foreign } = await readExisting(hostsDir);
  const plan = planMigration(original, existing, labels, foreign);
  describePlan(plan, domainConf, foreign, log);
  if (plan.conflicts.length > 0) {
    log('Nothing was written: resolve the conflicts above and run again.');
    return 1;
  }
  if (dryRun) {
    log(plan.files.length === 0 && plan.newDomainConf === original ? 'Nothing to migrate.' : 'Dry run: nothing was written.');
    return 0;
  }
  if (plan.newDomainConf === original) {
    log('Nothing to migrate.');
    return 0;
  }

  const backupDir = opts.backupDir ?? DEFAULT_BACKUP_DIR;
  const stamp = (opts.now?.() ?? new Date()).toISOString().replace(/[:.]/g, '-');
  const backup = path.join(backupDir, `${path.basename(domainConf)}.backup-dhcp-${stamp}`);
  await fs.mkdir(backupDir, { recursive: true, mode: 0o700 });
  await writeFileAtomic(backup, original, mode);
  log(`backup written: ${backup}`);

  const dnsmasqTest = () =>
    execute_argv('dnsmasq', ['--test', '--conf-file=/dev/null', `--conf-dir=${path.dirname(domainConf)}`]);
  const written: string[] = [];
  let failure = '';
  try {
    await fs.mkdir(hostsDir, { recursive: true, mode: 0o755 });
    for (const f of plan.files) {
      const target = path.join(hostsDir, f.name);
      await writeFileAtomic(target, f.content, 0o644);
      written.push(target);
    }
    await writeFileAtomic(domainConf, plan.newDomainConf, mode);
    const test = await dnsmasqTest();
    if (test.exitCode !== 0) failure = `dnsmasq --test failed:\n${test.stdout}${test.stderr}`.trimEnd();
  } catch (err: any) {
    failure = `migration failed: ${err.message ?? err}`;
  }
  if (failure !== '') {
    log(failure);
    await rollback(domainConf, original, before, written, dnsmasqTest, log);
    log(`Backup kept: ${backup}`);
    return 1;
  }
  log(`Migrated ${plan.files.length} reservation(s) into ${hostsDir}; ${domainConf} rewritten.`);
  log("dnsmasq --test checked the syntax of domain.conf's directory only; it does not read the reservation files.");
  log(
    'A running dnsmasq loads the new files at once but, while it still holds the old dhcp-host= lines, rejects each ' +
      'as "duplicate dhcp-host IP address" (logged, harmless: the old lines keep serving). ' +
      'Restart the NetworkManager connection (or reboot) so it drops the old lines and reads the files.',
  );
  return 0;
}

/**
 * Every step is attempted whatever the others do, then dnsmasq is tested again; each outcome is printed.
 * Restoring domain.conf also restores its times: a newer mtime would make every running dnsmasq read as
 * started before the change (stale), and the store would refuse every change until the LAN restarts.
 */
async function rollback(
  domainConf: string,
  original: string,
  before: { mode: number; atime: Date; mtime: Date },
  written: string[],
  dnsmasqTest: () => Promise<{ stdout: string; stderr: string; exitCode: number }>,
  log: (line: string) => void,
): Promise<void> {
  const step = async (what: string, action: () => Promise<void>): Promise<void> => {
    try {
      await action();
      log(`rollback: ${what}: done`);
    } catch (err: any) {
      log(`rollback: ${what}: FAILED (${err.message ?? err})`);
    }
  };
  await step(`restore ${domainConf}`, async () => {
    await writeFileAtomic(domainConf, original, before.mode & 0o7777);
    await fs.utimes(domainConf, before.atime, before.mtime);
  });
  for (const target of written) await step(`remove ${target}`, () => fs.rm(target, { force: true }));
  try {
    const test = await dnsmasqTest();
    log(
      test.exitCode === 0
        ? 'rollback: dnsmasq --test passes again.'
        : `rollback: dnsmasq --test STILL FAILS, fix by hand:\n${test.stdout}${test.stderr}`.trimEnd(),
    );
  } catch (err: any) {
    log(`rollback: dnsmasq --test could not run (${err.message ?? err})`);
  }
}
