// The wizard's own firewall actions obey the rule the MQTT path obeys: a rule is
// only added to a zone proven local, and an uplink never changes zone. Holding the
// token must not be a way around what the command topics refuse.

import * as execModule from '../../../utils/exec';
import { WizardHandler } from '../../WizardHandler';
import logger from '../../../utils/logger';
import { FirewallHost, makeFirewallHost } from '../../../features/firewall/__tests__/firewallHost';

jest.mock('../../../utils/exec');
const mockedExec = execModule as jest.Mocked<typeof execModule>;

let host: FirewallHost;
let wizard: WizardHandler;

const run = (feature: string, action: string, params: Record<string, unknown>) =>
  wizard.handleCommand({ id: 't', type: 'action', feature: feature as never, action, params });

beforeEach(() => {
  for (const level of ['debug', 'info', 'warn', 'error'] as const) {
    jest.spyOn(logger, level).mockImplementation(() => logger);
  }
  host = makeFirewallHost();
  mockedExec.execute_argv.mockImplementation((file: string, args: string[]) => host.exec(file, args));
  wizard = new WizardHandler();
});

afterEach(() => jest.restoreAllMocks());

describe('wizard firewall actions', () => {
  it('refuses to open a port on the uplink zone', async () => {
    await expect(run('firewall', 'add_port', { port: '8443', zone: 'external' })).rejects.toThrow('interface-uplink');
    expect(host.changes).toEqual([]);
  });

  it('refuses to add a forward on a zone without interface', async () => {
    await expect(run('firewall', 'add_forward', { port: '80', toAddr: '192.168.3.2', toPort: '80', zone: 'trusted' }))
      .rejects.toThrow('zone-inactive');
    expect(host.changes).toEqual([]);
  });

  it('opens a port on a zone that only holds local interfaces', async () => {
    await run('firewall', 'add_port', { port: '8443', zone: 'home' });
    expect(host.changes).toEqual([['--permanent', '--zone=home', '--add-port=8443/tcp'], ['--zone=home', '--add-port=8443/tcp']]);
  });

  it('still closes a port on the uplink zone', async () => {
    await run('firewall', 'remove_port', { port: '8443', zone: 'external' });
    expect(host.changes).toHaveLength(2);
  });

  it('refuses to move the uplink to another zone', async () => {
    await expect(run('network', 'set_interface_zone', { interface: 'enp1s0', zone: 'home' })).rejects.toThrow('interface-uplink');
    expect(host.changes).toEqual([]);
  });

  it('moves a local interface between local zones', async () => {
    await run('network', 'set_interface_zone', { interface: 'guestBridge', zone: 'home' });
    expect(host.changes).toEqual([
      ['--permanent', '--zone=home', '--change-interface=guestBridge'], ['--zone=home', '--change-interface=guestBridge'],
    ]);
  });
});
