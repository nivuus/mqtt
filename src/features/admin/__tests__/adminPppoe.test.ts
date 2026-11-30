// The admin PPPoE action saves through the feature's own writer: same validation as
// the Save button, same keyfile, and an answer that never carries the password.

import { promises as fs } from 'fs';
import * as execModule from '../../../utils/exec';
import { WizardHandler } from '../../../websocket/WizardHandler';
import { registerAdminHandlers } from '../adminWebSocketHandlers';
import { makePppoeHarness, mockAgentConfig, OLD_SECRET, PppoeHarness, TOPIC } from '../../network/__tests__/pppoeHarness';

jest.mock('../../../utils/exec');
jest.mock('../../../config', () => ({
  getConfigManager: jest.fn(() => ({ config: jest.requireActual('../../network/__tests__/pppoeHarness').mockAgentConfig })),
}));

const exec = execModule as jest.Mocked<typeof execModule>;

let h: PppoeHarness;
let wizard: WizardHandler;

const admin = (params: Record<string, unknown>) =>
  wizard.handleCommand({ id: 't', type: 'action', feature: 'admin', action: 'pppoe_credentials', params }) as Promise<Record<string, unknown>>;
const keyfile = () => fs.readFile(h.keyfile, 'utf8');
const everythingSent = (answer: unknown) => JSON.stringify(answer) + h.mqtt.publishedMessages.map((m) => String(m.message)).join('\n');

beforeEach(async () => {
  expect(mockAgentConfig.features.pppoe_credentials.enabled).toBe(true);
  h = await makePppoeHarness(exec);
  await h.feature.start();
  wizard = new WizardHandler();
  registerAdminHandlers(wizard, [h.feature]);
});

afterEach(async () => {
  await h.feature.stop();
  await h.cleanup();
});

describe('admin.pppoe_credentials', () => {
  it('writes the user name and the password, and leaves an inactive link down', async () => {
    const answer = await admin({ username: 'new-user@isp.example', password: 'new-isp-secret-41' });
    expect(answer).toEqual({ ok: true, restarted: false });
    const text = await keyfile();
    expect(text).toContain('username=new-user@isp.example');
    expect(text).toContain('password=new-isp-secret-41');
    expect(h.nmcliVerbs()).not.toContain('up');
    expect(everythingSent(answer)).not.toContain('new-isp-secret-41');
    expect(h.mqtt.payloadsOn(TOPIC('username_input/state')).pop()).toBe('{"value":"new-user@isp.example"}');
  });

  it('re-activates a link that was active', async () => {
    h.active = true;
    expect(await admin({ username: 'new-user@isp.example', password: 'new-isp-secret-41' })).toEqual({ ok: true, restarted: true });
    expect(h.nmcliVerbs()).toContain('up');
  });

  it('keeps the stored password when none is given', async () => {
    expect(await admin({ username: 'new-user@isp.example' })).toMatchObject({ ok: true });
    const text = await keyfile();
    expect(text).toContain('username=new-user@isp.example');
    expect(text).toContain(`password=${OLD_SECRET}`);
  });

  it.each([
    ['an empty user name', { username: '  ', password: 'x' }, 'username'],
    ['a line break in the password', { username: 'user', password: 'a\nb' }, 'characters'],
    ['a user name that is not a string', { username: 42 }, 'username'],
  ])('refuses %s and writes nothing', async (_label, params, detail) => {
    const before = await keyfile();
    expect(await admin(params)).toEqual({ ok: false, failed: 'invalid', detail });
    expect(await keyfile()).toBe(before);
  });

  it('refuses what the Save button refuses, with the same report', async () => {
    await admin({ username: 'user', password: 'a\nb' });
    const viaWebSocket = h.lastAction();
    await h.send('username_input/set', 'user');
    await h.send('password_input/set', 'a\nb');
    await h.send('command/save_credentials', 'SAVE_CREDENTIALS');
    expect(h.lastAction()).toBe(viaWebSocket);
    expect(viaWebSocket).toBe('Error: Invalid characters in credentials');
  });

  it('answers the host\'s own message when NetworkManager does not take the file', async () => {
    h.failing.add('load');
    expect(await admin({ username: 'user', password: 'pw' })).toMatchObject({ ok: false, failed: 'save' });
  });
});
