import { parseNeighbours } from '../neighbours';

describe('parseNeighbours', () => {
  it('keeps the entries that prove a device present, MAC lowercased', () => {
    const out = [
      '192.168.0.10 lladdr AA:BB:CC:00:00:01 REACHABLE',
      '192.168.0.11 lladdr aa:bb:cc:00:00:02 STALE',
      '192.168.0.12 lladdr aa:bb:cc:00:00:03 DELAY',
      '192.168.0.13 lladdr aa:bb:cc:00:00:04 FAILED',
      '192.168.0.14  INCOMPLETE',
      'fe80::1 lladdr aa:bb:cc:00:00:05 REACHABLE',
      '',
    ].join('\n');
    expect(parseNeighbours(out)).toEqual([
      { ip: '192.168.0.10', mac: 'aa:bb:cc:00:00:01' },
      { ip: '192.168.0.11', mac: 'aa:bb:cc:00:00:02' },
      { ip: '192.168.0.12', mac: 'aa:bb:cc:00:00:03' },
    ]);
  });
});
