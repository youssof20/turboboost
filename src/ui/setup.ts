// Settings: a handful of plain choices up front. Everything else lives under "Advanced", untouched, one tap away.

import type { App } from '../app.ts';
import { type LiftMode, type PopsMode, type SpeedDucking, type BoostSource } from '../model/profiles.ts';
import { h, row, segmented, stepper } from './dom.ts';
import { pageShell } from './page.ts';
import type { View } from './start.ts';
import { resetProfile, saveProfile } from '../store.ts';

const SENS = { thr: [0.7, 0.56, 0.43, 0.29, 0.15], rate: [-4, -3.4, -2.75, -2.1, -1.5] };

function sensitivityOf(thr: number): number {
  let best = 0;
  for (let i = 1; i < SENS.thr.length; i++) if (Math.abs(SENS.thr[i]! - thr) < Math.abs(SENS.thr[best]! - thr)) best = i;
  return best + 1;
}

let advancedOpen = false;

export function buildSetup(app: App): View {
  const body = h('div', { class: 'page-inner' });
  const shell = pageShell(app, 'Settings', 'setup', body);

  function build() {
    const p = app.active;
    const errs = app.profileSet.errors[p.id];
    const edit = (path: string) => (v: unknown) => app.editProfile(path, v);
    const lat = app.engine.latency();

    const cars = h('div', { class: 'choices' },
      ...app.profiles.map((x) =>
        h('button', { class: 'choice' + (x.id === p.id ? ' on' : ''), type: 'button', onclick: () => { app.setActiveProfile(x.id); build(); } }, x.name)),
    );

    // ---- advanced: every previous setting, grouped, nothing removed ----
    const adv = h('details', { class: 'group advanced', open: advancedOpen, ontoggle: (e: Event) => (advancedOpen = (e.target as HTMLDetailsElement).open) },
      h('summary', {}, 'Advanced'),
      h('div', { class: 'body' },
        h('h2', { class: 'sec' }, 'Lift'),
        row('Blow-off sensitivity', stepper({ value: sensitivityOf(p.lift.bovThreshold), min: 1, max: 5, step: 1, onChange: (v) => { edit('lift.bovThreshold')(SENS.thr[v - 1]); edit('lift.liftRate')(SENS.rate[v - 1]); } }).el, '1 = only hard lifts with lots of boost. 5 = fires on gentle lifts.'),
        row('Anti-lag (rally)', segmented<'off' | 'on'>([{ value: 'off', label: 'Off' }, { value: 'on', label: 'On' }], p.lift.antiLag ? 'on' : 'off', (v) => edit('lift.antiLag')(v === 'on')).el, 'Keeps the turbo spun on lift and adds bangs.'),

        h('h2', { class: 'sec' }, 'Car'),
        row('RPM exaggeration', stepper({ value: p.setup.rpmExaggeration, min: 1, max: 1.6, step: 0.05, digits: 2, unit: 'x', onChange: edit('setup.rpmExaggeration') }).el, 'Makes cruising sound busier. Idle stays honest.'),
        row('Idle', stepper({ value: p.engine.idle, min: 500, max: 1500, step: 10, unit: 'rpm', onChange: edit('engine.idle') }).el),
        row('Cylinders', stepper({ value: p.engine.cylinders, min: 1, max: 12, step: 1, onChange: edit('engine.cylinders') }).el),
        row('Throttle idle offset', stepper({ value: p.setup.throttleIdlePct, min: 0, max: 30, step: 1, unit: '%', onChange: edit('setup.throttleIdlePct') }).el, 'Only used when the car has no accelerator pedal PID.'),
        row('Gear ratios', h('div', { class: 'note' }, p.engine.gearRatios.map((r) => r.toFixed(2)).join(' · ') + ` · final ${p.engine.finalDrive.toFixed(2)}`), 'Used to work out the gear. Edit via JSON export in the Tuning lab.'),

        h('h2', { class: 'sec' }, 'Sound'),
        row('Speed ducking', segmented<SpeedDucking>([{ value: 'off', label: 'Off' }, { value: 'duck', label: 'Quieter' }, { value: 'boost', label: 'Louder' }], p.setup.speedDucking, edit('setup.speedDucking')).el, 'Quieter with speed, or louder to beat road noise.'),
        row('Headphone mode', segmented<'off' | 'on'>([{ value: 'off', label: 'Off' }, { value: 'on', label: 'On' }], app.settings.headphone ? 'on' : 'off', (v) => app.setHeadphone(v === 'on')).el, 'Full brightness for judging the sound at a desk.'),

        h('h2', { class: 'sec' }, 'Output'),
        row('Latency compensation', stepper({ value: p.setup.latencyMs, min: 0, max: 400, step: 5, unit: 'ms', onChange: edit('setup.latencyMs') }).el),
        row('Speaker check', h('div', { class: 'btnrow' },
          h('button', { class: 'btn', type: 'button', onclick: () => app.engine.playTestTone('left') }, 'Left'),
          h('button', { class: 'btn', type: 'button', onclick: () => app.engine.playTestTone('right') }, 'Right'),
        ), lat ? `${lat.sampleRate} Hz · output ${lat.outputMs.toFixed(0)} ms · buffer ${lat.baseMs.toFixed(0)} ms` : undefined),

        h('h2', { class: 'sec' }, 'Tools'),
        h('div', { class: 'btnrow' },
          h('button', { class: 'btn', type: 'button', onclick: () => app.go('lab') }, 'Tuning lab'),
          h('button', { class: 'btn', type: 'button', onclick: () => app.go('diag') }, 'Diagnostics'),
          h('button', {
            class: 'btn', type: 'button',
            onclick: () => {
              if (!confirm(`Reset "${p.name}" to its defaults?`)) return;
              const fresh = resetProfile(p.id);
              if (fresh) {
                const i = app.profiles.findIndex((x) => x.id === p.id);
                app.profiles[i] = fresh;
                app.active = fresh;
                app.setActiveProfile(fresh.id);
                saveProfile(fresh);
                build();
              }
            },
          }, 'Reset this car'),
        ),
      ),
    );

    body.replaceChildren(
      h('div', { class: 'note err', hidden: !errs?.length }, 'This car had invalid fields, using defaults for: ' + (errs ?? []).join('; ')),
      h('div', { class: 'field' }, h('div', { class: 'cap' }, 'Car'), cars, h('div', { class: 'note' }, p.blurb)),
      row('When you lift', segmented<LiftMode>(
        [
          { value: 'bov', label: 'Pssh' },
          { value: 'flutter', label: 'Flutter' },
          { value: 'both', label: 'Both' },
          { value: 'recirc', label: 'Quiet' },
        ],
        p.lift.mode, edit('lift.mode')).el),
      row('Pops on overrun', segmented<PopsMode>([{ value: 'off', label: 'Off' }, { value: 'mild', label: 'Mild' }, { value: 'rally', label: 'Rally' }], p.setup.pops, edit('setup.pops')).el),
      row('Boost from', segmented<BoostSource>([{ value: 'virtual', label: 'Simulated' }, { value: 'map', label: 'Car sensor' }], p.setup.boostSource, edit('setup.boostSource')).el, 'Car sensor only works on a turbo car.'),
      row('Redline', stepper({ value: p.engine.redline, min: 3000, max: 10000, step: 100, unit: 'rpm', onChange: edit('engine.redline') }).el),
      row('Sync with car audio', h('button', { class: 'btn', type: 'button', onclick: () => app.go('check') }, 'Run tap test'), 'Only needed over Bluetooth speakers.'),
      adv,
    );
  }

  return { el: shell, refresh: build };
}
