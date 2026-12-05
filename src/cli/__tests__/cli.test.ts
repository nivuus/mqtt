// src/cli/__tests__/cli.test.ts
//
// `mqtt-system-agent alert` was routed to the CLI, which never handled it.
// The command is gone; any positional command still goes to the CLI, so an
// unknown one exits with an error instead of starting a second agent.

import { CONFIGLESS_COMMANDS, runCli, selectMode } from '../index';
import { main as migrateDhcpHosts } from '../migrateDhcpHosts';
import { MqttMessageSender } from '../MqttMessageSender';

jest.mock('../migrateDhcpHosts', () => ({ main: jest.fn() }));
jest.mock('../MqttMessageSender', () => ({ MqttMessageSender: { send: jest.fn() } }));

describe('CLI dispatch', () => {
  it('starts the agent only without a command', () => {
    expect(selectMode(undefined)).toBe('agent');
    expect(selectMode('event')).toBe('cli');
    expect(selectMode('alert')).toBe('cli');
    expect(selectMode('typo')).toBe('cli');
  });

  it('rejects alert and other unknown commands without touching the broker', async () => {
    await expect(runCli('alert', { _: ['alert'] })).rejects.toThrow('Unknown CLI command: alert. Supported: event, migrate-dhcp-hosts.');
    expect(MqttMessageSender.send).not.toHaveBeenCalled();
  });

  it('sends an event', async () => {
    await runCli('event', { _: ['event', 'backup_done'] });
    expect(MqttMessageSender.send).toHaveBeenCalledWith('event', expect.objectContaining({ type: 'backup_done' }));
  });

  it('runs migrate-dhcp-hosts with --dry-run parsed, and needs no agent config', async () => {
    (migrateDhcpHosts as jest.Mock).mockResolvedValue(0);
    expect(CONFIGLESS_COMMANDS).toContain('migrate-dhcp-hosts');
    await runCli('migrate-dhcp-hosts', { _: ['migrate-dhcp-hosts'], 'dry-run': true });
    expect(migrateDhcpHosts).toHaveBeenCalledWith(['--dry-run']);
  });

  it('passes every --label to the migration, in order', async () => {
    (migrateDhcpHosts as jest.Mock).mockResolvedValue(0);
    await runCli('migrate-dhcp-hosts', { _: ['migrate-dhcp-hosts'], label: ['02:00:00:00:00:01=Imprimante', '02:00:00:00:00:02=طابعة'] });
    expect(migrateDhcpHosts).toHaveBeenCalledWith(
      ['--label', '02:00:00:00:00:01=Imprimante', '--label', '02:00:00:00:00:02=طابعة'],
    );
  });

  it.each([
    [{ _: ['migrate-dhcp-hosts'], dryrun: true }, '--dryrun'],
    [{ _: ['migrate-dhcp-hosts'], n: true }, '--n'],
    [{ _: ['migrate-dhcp-hosts', 'now'] }, 'now'],
    [{ _: ['migrate-dhcp-hosts'], 'dry-run': false }, '--dry-run'],
    [{ _: ['migrate-dhcp-hosts'], 'dry-run': 'yes' }, '--dry-run'],
    [{ _: ['migrate-dhcp-hosts'], label: true }, '--label'],
    [{ _: ['migrate-dhcp-hosts'], label: 5 }, '--label'],
  ])('refuses %j instead of running the real migration', async (args, said) => {
    (migrateDhcpHosts as jest.Mock).mockReset();
    await expect(runCli('migrate-dhcp-hosts', args)).rejects.toThrow(said);
    expect(migrateDhcpHosts).not.toHaveBeenCalled();
  });

  it('fails the command when the migration does not complete', async () => {
    (migrateDhcpHosts as jest.Mock).mockResolvedValue(1);
    await expect(runCli('migrate-dhcp-hosts', { _: ['migrate-dhcp-hosts'] })).rejects.toThrow('did not complete');
  });
});
