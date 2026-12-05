/**
 * Format of one DHCP reservation file, read by dnsmasq through `dhcp-hostsdir`:
 * `<mac-with-dashes>.conf` holding `# <label>` (omitted when the label is empty) then
 * `<mac>,<ip>`. Pure functions, no I/O: the store and the migration own the files, and
 * both classify them and read domain.conf through the helpers here.
 */
import * as path from 'path';
import { Validators } from '../../utils/validators';

export interface Reservation {
  mac: string;
  ip: string;
  label: string;
}

export interface LegacyLine {
  mac: string;
  ip: string;
  comment?: string;
  /** 1-based line number in the legacy file. */
  line: number;
}

/** Longest label, counted in code points so that no script is favoured. */
export const MAX_LABEL_CODE_POINTS = 64;

const MAC = /^[0-9a-f]{2}([:-][0-9a-f]{2}){5}$/i;
/**
 * Characters a label may not carry: C0/C1 controls, line and paragraph separators, and the bidi
 * embedding/override/isolate characters. Other format characters (ZWJ, ZWNJ, LRM, RLM) stay allowed:
 * Persian, Urdu, Indic scripts and emoji sequences need them.
 */
const FORBIDDEN_IN_LABEL = /[\p{Cc}\u2028\u2029\u202A-\u202E\u2066-\u2069]/u;

/** Lowercase, colon-separated MAC; null when malformed or multicast (low bit of first octet). */
export function normaliseMac(raw: string): string | null {
  if (typeof raw !== 'string' || !MAC.test(raw)) return null;
  const separator = raw[2];
  if (raw.split(separator === ':' ? '-' : ':').length !== 1) return null;
  const mac = raw.toLowerCase().replace(/-/g, ':');
  return parseInt(mac.slice(0, 2), 16) & 1 ? null : mac;
}

export function fileNameFor(mac: string): string {
  return `${mac.replace(/:/g, '-')}.conf`;
}

export function checkLabel(label: string): 'ok' | 'too-long' | 'control' {
  if (FORBIDDEN_IN_LABEL.test(label)) return 'control';
  return [...label].length > MAX_LABEL_CODE_POINTS ? 'too-long' : 'ok';
}

export function formatReservation(r: Reservation): string {
  return `${r.label === '' ? '' : `# ${r.label}\n`}${r.mac},${r.ip}\n`;
}

/** The reservation held by `text`, or null when it is not exactly the shape formatReservation writes. */
export function parseReservation(text: string): Reservation | null {
  const lines = text.split('\n');
  if (lines.pop() !== '') return null;
  const hostLine = lines.pop();
  if (hostLine === undefined || lines.length > 1) return null;
  let label = '';
  if (lines.length === 1) {
    if (!lines[0].startsWith('# ')) return null;
    label = lines[0].slice(2);
    if (label === '' || checkLabel(label) !== 'ok') return null;
  }
  const parts = hostLine.split(',');
  if (parts.length !== 2) return null;
  const mac = normaliseMac(parts[0]);
  if (mac === null || mac !== parts[0] || !Validators.isIPv4(parts[1])) return null;
  return { mac, ip: parts[1], label };
}

/**
 * The reservation a hosts-directory file holds when it is one of ours: it parses and bears its
 * MAC's name. Anything else is foreign: a file named after another MAC is never overwritten in
 * the name of the MAC it holds, nor counted as that MAC's reservation.
 */
export function ownedReservation(name: string, text: string): Reservation | null {
  const reservation = parseReservation(text);
  return reservation !== null && fileNameFor(reservation.mac) === name ? reservation : null;
}

/** Whether domain.conf has dnsmasq read `hostsDir`: an active `dhcp-hostsdir=` line naming it. */
export function hostsDirConfigured(domainConf: string, hostsDir: string): boolean {
  const wanted = path.normalize(hostsDir).replace(/\/$/, '');
  return domainConf.split('\n').some((line) => {
    const match = /^dhcp-hostsdir=(.+)$/.exec(line.trim());
    return match !== null && path.normalize(match[1]).replace(/\/$/, '') === wanted;
  });
}

/**
 * Best effort, for a file the store does not own: the MACs and IPv4 addresses among the
 * comma-separated fields of its lines (dnsmasq reads each line as a `dhcp-host=` value).
 * Whatever does not parse is ignored; these entries only ever block a change, never make one.
 */
export function hostEntriesOf(text: string): { macs: string[]; ips: string[] } {
  const macs: string[] = [];
  const ips: string[] = [];
  for (const line of text.split('\n')) {
    if (line.trim().startsWith('#')) continue;
    for (const field of line.split(',').map((f) => f.trim())) {
      const mac = normaliseMac(field);
      if (mac !== null) macs.push(mac);
      else if (Validators.isIPv4(field)) ips.push(field);
    }
  }
  return { macs, ips };
}

function parseHostLine(raw: string): { mac: string; ip: string } | null {
  const match = /^dhcp-host=([^,\s]+),([^,\s]+)$/.exec(raw.trim());
  if (!match) return null;
  const mac = normaliseMac(match[1]);
  if (mac === null || !Validators.isIPv4(match[2])) return null;
  return { mac, ip: match[2] };
}

/** The `dhcp-host=MAC,IP` lines of a legacy dnsmasq file, each with the comment line just above. */
export function parseLegacyLines(domainConf: string): LegacyLine[] {
  const lines = domainConf.split('\n');
  const found: LegacyLine[] = [];
  lines.forEach((raw, index) => {
    const host = parseHostLine(raw);
    if (!host) return;
    const entry: LegacyLine = { ...host, line: index + 1 };
    const above = index > 0 ? lines[index - 1].trim() : '';
    if (above.startsWith('#')) {
      const comment = above.replace(/^#\s*/, '');
      if (comment !== '') entry.comment = comment;
    }
    found.push(entry);
  });
  return found;
}

/** 1-based numbers of the `dhcp-host=` lines parseLegacyLines skips (extra fields, bad MAC or IP). */
export function unparsedHostLines(domainConf: string): number[] {
  const numbers: number[] = [];
  domainConf.split('\n').forEach((raw, index) => {
    if (raw.trim().startsWith('dhcp-host=') && !parseHostLine(raw)) numbers.push(index + 1);
  });
  return numbers;
}
