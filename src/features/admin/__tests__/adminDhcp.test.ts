// The admin DHCP actions reach the running feature's own methods with the params untouched,
// and refuse a field of the wrong shape before the feature sees it.

import { WizardHandler } from '../../../websocket/WizardHandler';
import { registerAdminHandlers } from '../adminWebSocketHandlers';
import { DhcpReservations } from '../../network/DhcpReservationsFeature';
import { SubscribingMqttClient } from '../../network/__tests__/subscribingMqttClient';

jest.mock('../../../config', () => ({
  getConfigManager: () => ({
    config: {
      mqtt: { host: 'localhost', port: 1883, base_topic: 'system_agent' },
      device_info: { name: 'Nivuus', identifiers: ['nivuus'], manufacturer: 'Nivuus', model: 'Agent', sw_version: '1.0' },
      features: { dhcp_reservations: { enabled: true } },
      logging: { level: 'info' },
    },
  }),
}));

const RESULT = { ok: true, mac: 'aa:bb:cc:00:00:03', ip: '192.168.2.40', label: '', moves_at_renewal: false, signalled: [], not_running: [] };

let wizard: WizardHandler;
let feature: DhcpReservations;
const admin = (action: string, params: Record<string, unknown>) =>
  wizard.handleCommand({ id: 't', type: 'action', feature: 'admin', action, params }) as Promise<Record<string, unknown>>;

beforeEach(() => {
  feature = new DhcpReservations(new SubscribingMqttClient(), 'dhcp_reservations', {} as never);
  jest.spyOn(feature, 'reserve').mockResolvedValue(RESULT);
  jest.spyOn(feature, 'release').mockResolvedValue(RESULT);
  wizard = new WizardHandler();
  registerAdminHandlers(wizard, [feature]);
});

describe('admin.dhcp_reserve and admin.dhcp_release', () => {
  it('hands the params to the feature unchanged and answers its result', async () => {
    const params = { mac: 'AA:BB:CC:00:00:03', ip: '192.168.2.40', label: 'téléphone 手机' };
    expect(await admin('dhcp_reserve', params)).toEqual(RESULT);
    expect(feature.reserve).toHaveBeenCalledWith(params);
    expect(await admin('dhcp_release', { mac: 'AA:BB:CC:00:00:03' })).toEqual(RESULT);
    expect(feature.release).toHaveBeenCalledWith({ mac: 'AA:BB:CC:00:00:03' });
  });

  it('answers unavailable when the feature is not enabled', async () => {
    wizard = new WizardHandler();
    registerAdminHandlers(wizard, []);
    expect(await admin('dhcp_reserve', { mac: 'a', ip: 'b' })).toEqual({ ok: false, failed: 'unavailable', detail: 'dhcp_reservations' });
    expect(await admin('dhcp_release', { mac: 'a' })).toEqual({ ok: false, failed: 'unavailable', detail: 'dhcp_reservations' });
  });

  it.each([
    ['an ip that is a number', 'dhcp_reserve', { mac: 'aa:bb:cc:00:00:03', ip: 42 }, 'ip'],
    ['a missing mac', 'dhcp_reserve', { ip: '192.168.2.40' }, 'mac'],
    ['a label that is a number', 'dhcp_reserve', { mac: 'aa:bb:cc:00:00:03', ip: '192.168.2.40', label: 7 }, 'label'],
    ['a mac that is not a string', 'dhcp_release', { mac: 5 }, 'mac'],
  ])('refuses %s without reaching the feature', async (_what, action, params, field) => {
    expect(await admin(action, params)).toEqual({ ok: false, failed: 'invalid', detail: field });
    expect(feature.reserve).not.toHaveBeenCalled();
    expect(feature.release).not.toHaveBeenCalled();
  });
});
