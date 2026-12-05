import {
  checkLabel,
  fileNameFor,
  formatReservation,
  hostEntriesOf,
  hostsDirConfigured,
  normaliseMac,
  ownedReservation,
  parseLegacyLines,
  parseReservation,
  unparsedHostLines,
} from '../dhcpHostsFile';

describe('normaliseMac', () => {
  it('lowercases and accepts dashes', () => {
    expect(normaliseMac('02-00-00-00-00-0A')).toBe('02:00:00:00:00:0a');
    expect(normaliseMac('02:00:00:00:00:0A')).toBe('02:00:00:00:00:0a');
  });
  it('rejects multicast and malformed input', () => {
    expect(normaliseMac('01:00:5e:00:00:01')).toBeNull();
    expect(normaliseMac('zz:..')).toBeNull();
    expect(normaliseMac('02:00:00:00:00')).toBeNull();
    expect(normaliseMac('02:00-00:00:00:0a')).toBeNull();
  });
});

describe('fileNameFor', () => {
  it('uses dashes and a .conf suffix', () => {
    expect(fileNameFor('02:00:00:00:00:0a')).toBe('02-00-00-00-00-0a.conf');
  });
});

describe('checkLabel', () => {
  it('counts code points, whatever the script', () => {
    expect(checkLabel('a'.repeat(64))).toBe('ok');
    expect(checkLabel('猫'.repeat(64))).toBe('ok');
    expect(checkLabel('😀'.repeat(32) + 'a'.repeat(32))).toBe('ok');
    expect(checkLabel('a'.repeat(65))).toBe('too-long');
    expect(checkLabel('猫'.repeat(65))).toBe('too-long');
  });
  it('rejects controls, line separators and bidi overrides or isolates', () => {
    expect(checkLabel('a\nb')).toBe('control');
    expect(checkLabel('a\u202Eb')).toBe('control');
    expect(checkLabel('a\u2028b')).toBe('control');
    expect(checkLabel('a\u2066b')).toBe('control');
  });
  it('keeps joiners and marks that Persian, Indic scripts and emoji sequences need', () => {
    expect(checkLabel('\u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645')).toBe('ok');
    expect(checkLabel('\u{1F468}\u200D\u{1F469}\u200D\u{1F467}')).toBe('ok');
    expect(checkLabel('a\u200Fb')).toBe('ok');
  });
});

describe('reservation round trip', () => {
  it.each([
    ['Arabic', { mac: '02:00:00:00:00:0a', ip: '192.168.0.68', label: 'طابعة المكتب' }],
    ['empty label', { mac: '02:00:00:00:00:0a', ip: '192.168.0.68', label: '' }],
  ])('parses what it formats (%s)', (_name, r) => {
    expect(parseReservation(formatReservation(r))).toEqual(r);
  });

  it.each([' Imprimante ', '  ', '# not a comment', '#', 'a # b'])('keeps the label %j as it is', (label) => {
    const r = { mac: '02:00:00:00:00:0a', ip: '192.168.0.68', label };
    expect(parseReservation(formatReservation(r))).toEqual(r);
  });

  it('writes no comment line for an empty label', () => {
    expect(formatReservation({ mac: 'aa:bb:cc:dd:ee:ff', ip: '192.168.0.10', label: '' })).toBe(
      'aa:bb:cc:dd:ee:ff,192.168.0.10\n',
    );
    expect(formatReservation({ mac: 'aa:bb:cc:dd:ee:ff', ip: '192.168.0.10', label: 'TV' })).toBe(
      '# TV\naa:bb:cc:dd:ee:ff,192.168.0.10\n',
    );
  });

  it('returns null for anything else', () => {
    expect(parseReservation('dhcp-host=aa:bb:cc:dd:ee:ff,192.168.0.10\n')).toBeNull();
    expect(parseReservation('# TV\naa:bb:cc:dd:ee:ff,192.168.0.10\nextra\n')).toBeNull();
    expect(parseReservation('aa:bb:cc:dd:ee:ff,not-an-ip\n')).toBeNull();
    expect(parseReservation('')).toBeNull();
  });
});

describe('parseLegacyLines', () => {
  const conf = [
    '# domain config',
    'local=/lan/',
    'address=/box.lan/192.168.0.1',
    'dhcp-hostsdir=/etc/dnsmasq-dhcp-hosts.d',
    'dhcp-host=AA:BB:CC:DD:EE:FF,192.168.0.10',
    '# Office printer',
    'dhcp-host=02:00:00:00:00:0A,192.168.0.68',
    '',
  ].join('\n');

  it('returns host lines with their comment and line number', () => {
    expect(parseLegacyLines(conf)).toEqual([
      { mac: 'aa:bb:cc:dd:ee:ff', ip: '192.168.0.10', line: 5 },
      { mac: '02:00:00:00:00:0a', ip: '192.168.0.68', comment: 'Office printer', line: 7 },
    ]);
  });
});

describe('unparsedHostLines', () => {
  it('lists the dhcp-host lines parseLegacyLines skips', () => {
    const conf = [
      'dhcp-host=aa:bb:cc:dd:ee:ff,192.168.0.10',
      'dhcp-host=aa:bb:cc:dd:ee:01,192.168.0.20,printer,infinite',
      '# comment',
      'dhcp-host=zz,1.2.3.4',
    ].join('\n');
    expect(unparsedHostLines(conf)).toEqual([2, 4]);
    expect(parseLegacyLines(conf).map((l) => l.line)).toEqual([1]);
  });
});

describe('ownedReservation', () => {
  const content = '# Imprimante\n02:00:00:00:00:01,192.168.0.10\n';
  it('is the reservation of a file that parses and bears its MAC\'s name', () => {
    expect(ownedReservation('02-00-00-00-00-01.conf', content)).toEqual({ mac: '02:00:00:00:00:01', ip: '192.168.0.10', label: 'Imprimante' });
  });
  it('is null for a file named after another MAC, or that does not parse', () => {
    expect(ownedReservation('02-00-00-00-00-02.conf', content)).toBeNull();
    expect(ownedReservation('printer.conf', content)).toBeNull();
    expect(ownedReservation('02-00-00-00-00-01.conf', 'hand written\n')).toBeNull();
  });
});

describe('hostsDirConfigured', () => {
  it('is true only when an active dhcp-hostsdir= line names the directory', () => {
    expect(hostsDirConfigured('address=/x/1.2.3.4\ndhcp-hostsdir=/etc/hosts.d/\n', '/etc/hosts.d')).toBe(true);
    expect(hostsDirConfigured('  dhcp-hostsdir=/etc/./hosts.d\n', '/etc/hosts.d/')).toBe(true);
    expect(hostsDirConfigured('#dhcp-hostsdir=/etc/hosts.d\n', '/etc/hosts.d')).toBe(false);
    expect(hostsDirConfigured('dhcp-hostsdir=/etc/hosts.d/other\n', '/etc/hosts.d')).toBe(false);
    expect(hostsDirConfigured('', '/etc/hosts.d')).toBe(false);
  });
});

describe('hostEntriesOf', () => {
  it('collects, best effort, the MACs and addresses of a file the store does not own', () => {
    const text = [
      '# a hand-written file',
      '02-00-00-00-00-0A,192.168.0.20,printer,infinite',
      'set:tag,192.168.0.21',
      'not a host line',
      '02:00:00:00:00:0b,02:00:00:00:00:0c,192.168.0.022',
      '',
    ].join('\n');
    expect(hostEntriesOf(text)).toEqual({
      macs: ['02:00:00:00:00:0a', '02:00:00:00:00:0b', '02:00:00:00:00:0c'],
      ips: ['192.168.0.20', '192.168.0.21', '192.168.0.022'],
    });
  });
  it('finds nothing in a file that holds no host line', () => {
    expect(hostEntriesOf('\u0000\u0001 binary')).toEqual({ macs: [], ips: [] });
  });
});
