// "Performance": history first, then what the graphs do not show.
//
// A graph's legend already gives each curve's current value (load, memory,
// every temperature), and a click on it opens the history; the lists below
// hold only the rest, so nothing is read twice.

import { list, row, history, curve, section, view } from '../cards.js';
import { CORE_CARD_TYPE } from '../cpu-cores-card.js';
import { upsTestRow } from './host-actions.js';

export function performance(m, t, offers) {
  const u = m.ups;
  return view('performance', t('view.performance'), [
    section([
      history([curve(m.cpu.load, t('name.cpu')), curve(m.memory.usage, t('name.memory'))], { title: t('name.load24h') }),
      m.cpu.cores.length && {
        type: CORE_CARD_TYPE, title: t('name.cores'), cores: m.cpu.cores, grid_options: { columns: 'full' },
      },
      history([
        curve(m.cpu.temp, t('name.cpuTemp')),
        curve(m.cpu.socket, t('name.cpuSocket')),
        curve(m.gpu.temp, t('name.gpuTemp')),
        ...m.board.temps.map((s) => curve(s.entity, t(`name.temp.${s.key}`))),
      ], { title: t('name.temps24h') }),
    ], { column_span: 2 }),
    section([
      list(t('section.cpuMemory'), 'mdi:cpu-64-bit', [
        row(m.memory.available, t('name.memoryAvailable')),
        row(m.cpu.machineChecks, t('name.machineChecks')),
        row(m.cpu.thermalEvents, t('name.thermalEvents')),
        row(m.memory.errors, t('name.memoryErrors')),
      ]),
      list(t('section.gpu'), 'mdi:expansion-card', [
        row(m.gpu.utilization, t('name.gpuLoad')),
        row(m.gpu.power, t('name.gpuPower')),
        row(m.gpu.pstate, t('name.gpuPstate')),
        row(m.gpu.graphicsClock, t('name.gpuClock')),
        row(m.gpu.memoryClock, t('name.gpuMemClock')),
        row(m.gpu.fan, t('name.gpuFan')),
      ]),
    ]),
    section([
      list(t('section.board'), 'mdi:fan', [
        ...m.board.fans.map((e, i) => row(e, t('name.fan', { n: i + 1 }))),
        row(m.board.vcore, t('name.vcore')),
        ...m.board.rails.map((s) => row(s.entity, t(`name.rail.${s.key}`))),
        row(m.board.railDrift, t('name.railDrift')),
      ]),
      list(t('section.ups'), 'mdi:battery-charging', [
        row(u.powerSource, t('name.mains')),
        row(u.status, t('name.upsStatus')),
        row(u.battery, t('name.upsBattery')),
        row(u.runtime, t('name.upsRuntime')),
        row(u.load, t('name.upsLoad')),
        row(u.consumption, t('name.consumption')),
        row(u.inputVoltage, t('name.inputVoltage')),
        row(u.testResult, t('name.upsTestResult')),
        upsTestRow(u, t, offers),
      ]),
    ]),
  ], { max_columns: 2 });
}
