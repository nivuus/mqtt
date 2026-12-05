// src/features/wifi/__tests__/networkUpdate.test.ts

import { parseNetworkConfig } from '../hostapdConfigText';
import { RadioFile, bandsOf, planNetworkUpdate } from '../networkUpdate';

// As on the server: every BSS names its BSSID, and the radios' addresses end in an odd byte.
const radio = (iface: string, mode: string) => [
  `interface=${iface}0`, `hw_mode=${mode}`, 'ssid=home', `bssid=8e:49:e2:71:27:${mode === 'a' ? 'd9' : 'b9'}`, 'bridge=localBridge',
  'wpa=2', 'wpa_key_mgmt=WPA-PSK', 'wpa_passphrase=home-secret-1',
  `bss=${iface}1`, `bssid=8e:49:e2:71:27:${mode === 'a' ? 'da' : 'ba'}`, 'ssid=guests', 'bridge=publicBridge', 'ap_isolate=1',
  'wpa=2', 'wpa_key_mgmt=WPA-PSK', 'wpa_passphrase=guest-secret', '',
].join('\n');
// As on the server, the 2.4 GHz guest section steers clients seen on the 5 GHz guest BSS.
const FILES: RadioFile[] = [
  { path: '/2.4', content: radio('wlp11s', 'g').replace('ap_isolate=1', 'ap_isolate=1\nno_probe_resp_if_seen_on=wlp10s1') },
  { path: '/5', content: radio('wlp10s', 'a') },
];

/** The networks as the manager merges them across files. */
function networks(files: RadioFile[]) {
  const all = new Map<string, ReturnType<typeof parseNetworkConfig> extends Map<string, infer N> ? N : never>();
  for (const f of files) {
    parseNetworkConfig(f.content, f.path).forEach((n, ssid) => {
      const e = all.get(ssid);
      if (e) { e.configFiles.push(f.path); e.isPrimary ||= n.isPrimary; } else all.set(ssid, n);
    });
  }
  return all;
}
const taken = (ssid: string) => networks(FILES).has(ssid);
const after = (contents: Map<string, string>) => FILES.map((f) => ({ path: f.path, content: contents.get(f.path) ?? f.content }));

describe('planning a change to one network', () => {
  it('reads the bands from the files that carry it', () => {
    expect(bandsOf(networks(FILES).get('guests')!, FILES)).toEqual(['2.4', '5']);
  });

  it('hides and un-isolates a network on every radio with a reload', () => {
    const plan = planNetworkUpdate(FILES, networks(FILES).get('guests')!, { hidden: true, isolated: false }, taken);
    expect(plan).toMatchObject({ ok: true, mode: 'reload' });
    if (!plan.ok) return;
    expect(plan.contents.size).toBe(2);
    expect(networks(after(plan.contents)).get('guests')).toMatchObject({ hidden: true, isolated: false });
  });

  it('takes a network off a radio, then back, with a restart, keeping its settings', () => {
    const off = planNetworkUpdate(FILES, networks(FILES).get('guests')!, { bands: ['5'] }, taken);
    expect(off).toMatchObject({ ok: true, mode: 'restart' });
    if (!off.ok) return;
    const without = after(off.contents);
    expect(networks(without).get('guests')!.configFiles).toEqual(['/5']);
    const on = planNetworkUpdate(without, networks(without).get('guests')!, { bands: ['2.4', '5'] }, taken);
    if (!on.ok) throw new Error(on.failed);
    const back = networks(after(new Map([...off.contents, ...on.contents])));
    expect(back.get('guests')).toMatchObject({ isolated: true, password: 'guest-secret', bridge: 'publicBridge' });
    expect(back.get('guests')!.configFiles.sort()).toEqual(['/2.4', '/5']);
  });

  it('changes only the flag lines when only a flag changes, whatever security profile the file has', () => {
    const mixed = FILES.map((f) => ({ ...f, content: f.content.replace(/wpa_key_mgmt=WPA-PSK\n(?=rsn|wpa_passphrase=guest)/g, 'wpa_key_mgmt=WPA-PSK SAE\n') }));
    const plan = planNetworkUpdate(mixed, networks(mixed).get('guests')!, { hidden: true }, taken);
    if (!plan.ok) throw new Error(plan.failed);
    for (const f of mixed) {
      const before = f.content.split('\n');
      const after_ = plan.contents.get(f.path)!.split('\n');
      expect(after_.filter((l) => !before.includes(l))).toEqual(['ignore_broadcast_ssid=1']);
      expect(before.filter((l) => !after_.includes(l))).toEqual([]);
    }
  });

  it('gives the BSS it adds the next BSSID of that radio, never one copied from the other', () => {
    const off5 = planNetworkUpdate(FILES, networks(FILES).get('guests')!, { bands: ['2.4'] }, taken);
    if (!off5.ok) throw new Error(off5.failed);
    const without = after(off5.contents);
    const back = planNetworkUpdate(without, networks(without).get('guests')!, { bands: ['2.4', '5'] }, taken);
    if (!back.ok) throw new Error(back.failed);
    const five = back.contents.get('/5')!;
    // hostapd 2.10 would refuse a BSS without bssid= on a radio whose address ends in d9.
    expect(five.match(/^bssid=.*$/gm)).toEqual(['bssid=8e:49:e2:71:27:d9', 'bssid=8e:49:e2:71:27:da']);
  });

  it('never copies band steering, and drops the steering to a BSS it removes', () => {
    const off5 = planNetworkUpdate(FILES, networks(FILES).get('guests')!, { bands: ['2.4'] }, taken);
    if (!off5.ok) throw new Error(off5.failed);
    expect(off5.contents.get('/2.4')).not.toContain('no_probe_resp_if_seen_on');
    const off24 = planNetworkUpdate(FILES, networks(FILES).get('guests')!, { bands: ['5'] }, taken);
    if (!off24.ok) throw new Error(off24.failed);
    const without = after(off24.contents);
    const back = planNetworkUpdate(without, networks(without).get('guests')!, { bands: ['2.4', '5'] }, taken);
    if (!back.ok) throw new Error(back.failed);
    expect(back.contents.get('/2.4')).not.toContain('no_probe_resp_if_seen_on');
  });

  it('keeps a radio main network on its radio', () => {
    expect(planNetworkUpdate(FILES, networks(FILES).get('home')!, { bands: ['5'] }, taken)).toEqual({ ok: false, failed: 'primary' });
    // Hiding it is fine.
    expect(planNetworkUpdate(FILES, networks(FILES).get('home')!, { hidden: true }, taken)).toMatchObject({ ok: true, mode: 'reload' });
  });

  it('refuses no band, an unknown band and a change that changes nothing', () => {
    const guests = networks(FILES).get('guests')!;
    expect(planNetworkUpdate(FILES, guests, { bands: [] }, taken)).toEqual({ ok: false, failed: 'invalid', detail: 'bands' });
    expect(planNetworkUpdate([FILES[1]], { ...guests, configFiles: ['/5'] }, { bands: ['2.4'] }, taken))
      .toEqual({ ok: false, failed: 'invalid', detail: 'bands' });
    expect(planNetworkUpdate(FILES, guests, { isolated: true, bands: ['2.4', '5'] }, taken)).toEqual({ ok: false, failed: 'no-change' });
  });

  it('renames and changes bands in one change', () => {
    const plan = planNetworkUpdate(FILES, networks(FILES).get('guests')!, { ssid: 'visitors', bands: ['2.4'] }, taken);
    if (!plan.ok) throw new Error(plan.failed);
    const n = networks(after(plan.contents));
    expect(n.has('guests')).toBe(false);
    expect(n.get('visitors')!.configFiles).toEqual(['/2.4']);
  });
});
