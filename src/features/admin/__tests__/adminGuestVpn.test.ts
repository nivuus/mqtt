// admin.guest_vpn switches the guest VPN through the feature's own switch: the owner's
// choice is saved, the tunnel brought up or down, and the answer says whether that worked
// rather than leaving it to the published state.

import * as execModule from '../../../utils/exec';
import { readGuestVpnStatus } from '../../vpn/guestVpnStatus';
import { reconcileDnsRedirect } from '../../vpn/guestVpnDns';
import { fakeStatus, Harness, makeHarness } from '../../vpn/__tests__/guestVpnHarness';
import { WizardHandler } from '../../../websocket/WizardHandler';
import { registerAdminHandlers } from '../adminWebSocketHandlers';

jest.mock('../../../utils/exec');
jest.mock('../../vpn/guestVpnStatus');
jest.mock('../../vpn/guestVpnDns', () => ({
  ...jest.requireActual('../../vpn/guestVpnDns'), reconcileDnsRedirect: jest.fn(), clearDnsRedirect: jest.fn(),
}));
jest.mock('../../../config', () => ({
  getConfigManager: () => ({ config: require('../../vpn/__tests__/guestVpnHarness').mockAgentConfig }),
}));

const mockedExec = execModule as jest.Mocked<typeof execModule>;
const mockedStatus = readGuestVpnStatus as jest.MockedFunction<typeof readGuestVpnStatus>;
const mockedReconcile = reconcileDnsRedirect as jest.MockedFunction<typeof reconcileDnsRedirect>;

let h: Harness;
let wizard: WizardHandler;

const admin = (params: Record<string, unknown>) =>
  wizard.handleCommand({ id: 't', type: 'action', feature: 'admin', action: 'guest_vpn', params }) as Promise<Record<string, unknown>>;

beforeEach(async () => {
  h = await makeHarness(mockedExec);
  mockedStatus.mockImplementation((_cfg, lastError) => fakeStatus(h.nm, lastError));
  mockedReconcile.mockResolvedValue(undefined);
  wizard = new WizardHandler();
  registerAdminHandlers(wizard, [h.feature]);
});

afterEach(async () => {
  await h.feature.stop();
  await h.nm.remove();
});

describe('admin.guest_vpn', () => {
  it('switches on as the switch entity does: choice saved, tunnel up, state published', async () => {
    await h.nm.addProfile('nivuus-guest-vpn', 'nivuus-guest-vpn');
    await h.start();
    expect(await admin({ enabled: true })).toEqual({ ok: true, enabled: true, state: 'connected' });
    expect(JSON.parse((await h.desiredFile())!)).toEqual({ enabled: true });
    expect(h.upCalls()).toBe(1);
    expect(h.last('switch/state')).toBe('ON');
  });

  it('switches off and sends the guests out directly again', async () => {
    await h.nm.addProfile('nivuus-guest-vpn', 'nivuus-guest-vpn', true);
    await h.start();
    expect(await admin({ enabled: false })).toEqual({ ok: true, enabled: false, state: 'disabled' });
    expect(h.last('switch/state')).toBe('OFF');
    expect(h.last('on_orange/state')).toBe('ON');
  });

  it('answers the failure when the tunnel cannot come up, instead of a success', async () => {
    await h.start();
    // No profile imported: NetworkManager has nothing to activate.
    expect(await admin({ enabled: true })).toEqual({ ok: false, failed: 'switch', detail: 'no_config' });
    // The choice itself is kept: the supervisor retries it.
    expect(JSON.parse((await h.desiredFile())!)).toEqual({ enabled: true });
  });

  it.each([['a string', 'ON'], ['a number', 1], ['nothing', undefined]])('refuses %s as the choice', async (_label, enabled) => {
    await h.start();
    expect(await admin({ enabled })).toEqual({ ok: false, failed: 'invalid', detail: 'enabled' });
    expect(await h.desiredFile()).toBeUndefined();
  });
});
