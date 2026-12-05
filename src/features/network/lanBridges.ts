/** The host's LAN bridges, each served by its own NetworkManager "shared" dnsmasq. Docker and libvirt bridges are left out. */
export const LAN_BRIDGES: ReadonlySet<string> = new Set(['localBridge', 'publicBridge', 'internalBridge']);

/** The guest network: its devices get no reservation and its addresses are never reserved. */
export const GUEST_BRIDGE = 'publicBridge';
