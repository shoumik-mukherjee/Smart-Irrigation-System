// LIVE tab: USB board (Web Serial) or REPLAY of a saved log through the same view.
import { Cards } from '../cards.js';
import { TimeChart } from '../charts.js';
import { downloadText } from '../csv.js';
import { FW, clockToSec, lightPct } from '../firmware.js';

export function initLive(app) {
  const { liveChannel: ch, serial, replay, twin, prefs } = app;
  const $ = (id) => document.getElementById(id);
  const cards = new Cards($('liveCards'));
  const moistChart = new TimeChart($('liveMoistChart'), 'moisture');
  const lightChart = new TimeChart($('liveLightChart'), 'light');
  let src = 'usb', win = 1800, dirty = true, connecting = false, lostNow = false;
  cards.empty('connect the board or replay a log');

  // ------------------------------------------------ source switch
  document.querySelectorAll('.conn-bar .seg-btn').forEach((b) => {
    b.onclick = async () => {
      if (b.dataset.src === src) return;
      if (src === 'usb' && serial.connected) await serial.disconnect();
      if (src === 'replay') replay.stop();
      src = b.dataset.src;
      document.querySelectorAll('.conn-bar .seg-btn').forEach((x) => x.classList.toggle('active', x === b));
      document.querySelector('.src-usb').hidden = src !== 'usb';
      document.querySelector('.src-replay').hidden = src !== 'replay';
      ch.clear(); ch.kind = src === 'usb' ? 'live' : 'replay';
      badge(); render(true);
    };
  });

  // ------------------------------------------------ USB
  $('btnConnect').onclick = async () => {
    if (serial.connected) { await serial.disconnect(); return; }
    try {
      ch.clear(); ch.kind = 'live';
      connecting = true; lostNow = false; badge();
      await serial.connect();
      connecting = false;
    } catch (e) {
      connecting = false; badge();
      if (e && e.name === 'NotFoundError') return;          // user closed the port chooser
      $('connState').textContent = 'Could not connect';
      $('connPort').textContent = e.message || String(e);
    }
  };
  serial.on('connected', (label) => { $('connState').textContent = 'Connected'; $('connPort').textContent = `${label} - 115200 baud (Windows COM number is not shown to web pages)`; app.liveEvents.add('conn', 'Connected', label); badge(); });
  serial.on('disconnected', () => { $('connState').textContent = 'Disconnected'; $('connPort').textContent = 'Click Connect to start again. The recorded log is kept until you connect again.'; app.liveEvents.add('conn', 'Disconnected', 'by user'); badge(); });
  serial.on('lost', (why) => {
    $('connState').textContent = 'Connection lost'; $('connPort').textContent = why;
    app.liveEvents.alert('connLost', 'Connection lost', `${why}. Check the USB cable and click Connect again.`, { severity: 'critical' });
    lostNow = true; badge('lost');
  });
  let staleWarned = false;
  serial.on('stale', (ms) => {
    if (staleWarned) return;
    staleWarned = true;
    app.liveEvents.alert('connLost', 'No data from the board', `Nothing received for ${Math.round(ms / 1000)} s. The board may have stopped or the cable is loose.`, { severity: 'critical' });
  });
  ch.on('row', () => { staleWarned = false; });
  if (!serial.supported) { $('connPort').textContent = 'This browser has no Web Serial. Open the dashboard in Chrome or Edge with start_dashboard.bat.'; $('btnConnect').disabled = true; }

  // ------------------------------------------------ REPLAY
  const loadReplay = (text, name) => {
    replay.load(text, name);
    $('replayPlay').disabled = false;
    replay.play();
  };
  $('btnSample').onclick = async () => { const t = await (await fetch('assets/logs/test_log.csv')).text(); loadReplay(t, 'test_log.csv'); };
  $('replayFile').onchange = async (e) => { const f = e.target.files[0]; if (f) loadReplay(await f.text(), f.name); e.target.value = ''; };
  $('replayPlay').onclick = () => (replay.playing ? replay.pause() : replay.play());
  $('replaySpeed').onchange = (e) => replay.setSpeed(+e.target.value);
  replay.setSpeed(+$('replaySpeed').value);
  replay.on('state', (s) => {
    $('replayPlay').innerHTML = app.icon(replay.playing ? 'pause' : 'play', 18);
    if (s === 'ended') app.liveEvents.add('info', 'Replay finished', replay.name);
    badge();
  });
  replay.on('loaded', (i) => { $('replayInfo').textContent = `${i.name} - ${(i.duration / 60).toFixed(1)} min of data`; app.liveEvents.add('info', 'Replay started', i.name); });
  replay.on('progress', (p, d) => { $('replayBar').style.transform = `scaleX(${d ? p / d : 0})`; $('replayInfo').textContent = `${replay.name} - ${fmtDur(p)} / ${fmtDur(d)}`; });

  // ------------------------------------------------ commands
  const reply = $('liveReply');
  document.querySelectorAll('[data-live-cmd]').forEach((b) => {
    b.onclick = async () => {
      try { await serial.send(b.dataset.liveCmd); reply.textContent = `sent ${b.dataset.liveCmd} - waiting for reply...`; reply.classList.remove('err'); }
      catch (e) { reply.textContent = src === 'replay' ? 'Commands are not available during REPLAY (it is a recording).' : 'Not connected - click Connect first.'; reply.classList.add('err'); }
    };
  });
  ch.on('hash', (h) => { if (/^# (OK|ERR|STATUS)/.test(h.line)) { reply.textContent = h.line; reply.classList.toggle('err', h.line.startsWith('# ERR')); } });

  // ------------------------------------------------ download
  $('btnDownload').onclick = () => {
    const d = new Date(), p = (n) => String(n).padStart(2, '0');
    downloadText(`${ch.kind === 'replay' ? 'replay' : 'live'}_log_${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}.csv`, ch.logText());
  };

  // ------------------------------------------------ window buttons
  document.querySelectorAll('#liveWindow .seg-btn').forEach((b) => {
    b.onclick = () => { win = +b.dataset.win; document.querySelectorAll('#liveWindow .seg-btn').forEach((x) => x.classList.toggle('active', x === b)); render(true); };
  });

  ch.on('row', () => { dirty = true; if (app.activeTab === 'live' || app.presenting === 'live') twin.pulse(); });
  ch.on('clear', () => { dirty = true; render(true); });

  function badge(forced) {
    if (forced !== 'lost' && serial.connected) lostNow = false;
    if (lostNow) forced = 'lost';
    const b = $('liveBadge'), sb = $('liveStageBadge'), pill = $('connPill');
    let cls = '', txt = 'NOT CONNECTED', ic = 'unplug', pillState = 'off', pillTxt = 'Board not connected';
    if (src === 'replay') { cls = 'replay'; txt = 'REPLAY'; ic = 'film'; pillState = 'replay'; pillTxt = replay.playing ? `Replaying ${replay.name || 'a log'}` : 'Replay mode - board not connected'; }
    else if (forced === 'lost') { cls = 'lost'; txt = 'CONNECTION LOST'; ic = 'unplug'; pillState = 'lost'; pillTxt = 'Connection lost'; }
    else if (serial.connected) { cls = 'live'; txt = 'LIVE'; ic = 'radio'; pillState = 'on'; pillTxt = 'Board connected - LIVE'; }
    else if (connecting) { pillState = 'connecting'; pillTxt = 'Connecting to the board...'; }
    else if (app.activeTab === 'simulate' || (app.presenting === 'simulate')) { pillState = 'sim'; pillTxt = 'Simulation - not real data'; }
    b.className = `source-badge ${cls}`; b.innerHTML = `${app.icon(ic, 16)}${txt}`;
    sb.className = `source-badge small ${cls}`; sb.textContent = src === 'replay' ? 'REPLAY - recorded data' : txt;
    pill.dataset.state = pillState; pill.querySelector('.txt').textContent = pillTxt;
    $('btnConnect').innerHTML = serial.connected ? `${app.icon('unplug', 18)}<span>Disconnect</span>` : `${app.icon('plug', 18)}<span>Connect</span>`;
    document.querySelectorAll('[data-live-cmd]').forEach((x) => { x.disabled = !(src === 'usb' && serial.connected); });
    if (!(src === 'usb' && serial.connected)) reply.textContent = src === 'replay' ? 'Buttons are off during REPLAY - a recording cannot be controlled.' : 'Connect to the board to use these buttons.';
    app.emitConn();
  }

  function render(force) {
    if (!force && !dirty) return;
    dirty = false;
    const r = ch.latest;
    $('liveEmpty').hidden = !!r;
    $('liveChartEmpty').hidden = !!r;
    $('btnDownload').disabled = ch.raw.length === 0;
    $('recInfo').textContent = `${ch.rows.length} rows / ${ch.raw.length} lines recorded`;
    const size = ch.status && ch.status.tankSize ? ch.status.tankSize : FW.tankMl;
    cards.update(r, { sessionWater: ch.sessionWater, tankSize: size, ldrDir: prefs.ldrDir, emptyMsg: src === 'replay' ? 'press test_log.csv to replay' : 'connect the board' });
    if (r) {
      twin.set({ pump: r.pump, moisture: r.moisture_pct, tankFrac: r.tank_left_ml == null ? 0.85 : r.tank_left_ml / size, light: lightPct(r.light_raw, prefs.ldrDir) / 100, clockSec: clockToSec(r.clock), hasData: true });
    }
    moistChart.update(ch.rows, { window: win || null });
    lightChart.update(ch.rows, { window: win || null });
  }
  setInterval(() => { if (app.activeTab === 'live') render(false); }, 250);
  badge();

  return {
    show() { twin.mount($('liveTwin')); render(true); if (!ch.latest) twin.set({ pump: 0 }); },
    get source() { return src; },
    badge,
    async startReplaySample(speed = 60) {
      document.querySelector('.conn-bar .seg-btn[data-src="replay"]').click();
      $('replaySpeed').value = String(speed); replay.setSpeed(speed);
      await $('btnSample').onclick();
    },
  };
}

function fmtDur(s) { s = Math.round(s); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; }
