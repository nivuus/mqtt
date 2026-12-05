/**
 * The kernel's neighbour table (`ip neigh show dev <bridge>`), as the devices it proves present:
 * entries REACHABLE, STALE or DELAY. FAILED and INCOMPLETE entries have no live device behind them.
 */
export interface Neighbour {
  ip: string;
  mac: string;
}

const PRESENT_STATES = new Set(['REACHABLE', 'STALE', 'DELAY']);
const LINE = /^(\d+\.\d+\.\d+\.\d+)\s+lladdr\s+([\w:]+)\s+(\w+)/;

export function parseNeighbours(stdout: string): Neighbour[] {
  const neighbours: Neighbour[] = [];
  for (const line of stdout.split('\n')) {
    const match = LINE.exec(line);
    if (match && PRESENT_STATES.has(match[3])) neighbours.push({ ip: match[1], mac: match[2].toLowerCase() });
  }
  return neighbours;
}
