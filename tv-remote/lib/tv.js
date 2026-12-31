// The connection to one LG TV, and the state the phone shows.
import { EventEmitter } from 'node:events';
import LGTV from 'lgtv2';

export const LIVE_TV = 'com.webos.app.livetv';
export const BUTTONS = new Set([
  'UP', 'DOWN', 'LEFT', 'RIGHT', 'ENTER', 'BACK', 'EXIT', 'HOME', 'MENU', 'INFO', 'GUIDE', 'LIST',
  'CHANNELUP', 'CHANNELDOWN', 'PLAY', 'PAUSE', 'STOP', 'REWIND', 'FASTFORWARD',
  'RED', 'GREEN', 'YELLOW', 'BLUE', 'CC', 'DASH', '0', '1', '2', '3', '4', '5', '6', '7', '8', '9',
]);
const POINTER = 'ssap://com.webos.service.networkinput/getPointerInputSocket';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class TV extends EventEmitter {
  constructor(options) {
    super();
    this.state = {
      status: 'connecting', volume: null, muted: false, app: null, channel: null, textReady: null, canWake: false,
    };
    this.queue = Promise.resolve();
    this.channelSub = null;
    this.retryWait = 9000;
    const lg = this.lg = new LGTV({ reconnect: 5000, timeout: 8000, handshakeTimeout: 4000, ...options });
    this.set({ canWake: Boolean(lg.mac) });

    lg.on('prompt', () => this.set({ status: 'prompt' }));
    lg.on('connect', () => this.onConnect());
    lg.on('mac', () => this.set({ canWake: Boolean(lg.mac) }));
    lg.on('close', () => this.set({
      status: this.state.status === 'declined' ? 'declined' : 'offline',
      app: null, channel: null, textReady: null,
    }));
    lg.on('error', (err) => {
      // 403 while pairing means "Decline" was pressed on the TV.
      if (!lg.connected && /^403/.test(err.message)) this.set({ status: 'declined' });
      else if (!lg.connected && this.state.status !== 'declined') this.set({ status: 'offline' });
      console.log(`[tv] ${err.message}`);
    });
  }

  set(patch) {
    const changed = Object.keys(patch).some((k) => JSON.stringify(patch[k]) !== JSON.stringify(this.state[k]));
    Object.assign(this.state, patch);
    if (changed) this.emit('state');
  }

  onConnect() {
    this.channelSub = null;
    this.set({ status: 'connected' });
    this.lg.subscribe('ssap://audio/getVolume', (err, r) => {
      if (err || !r) return;
      if (typeof r.volume === 'number') this.set({ volume: r.volume });
      if (typeof r.muted === 'boolean') this.set({ muted: r.muted });
    });
    this.lg.subscribe('ssap://com.webos.applicationManager/getForegroundAppInfo', (err, r) => {
      if (err || !r) return;
      this.set({ app: r.appId || null });
      this.watchChannel();
    });
    // Tells us whether a text box is selected on the TV. Not every firmware has it.
    this.lg.subscribe('ssap://com.webos.service.ime/registerRemoteKeyboard', (err, r) => {
      if (err || !r?.currentWidget) return;
      this.set({ textReady: Boolean(r.currentWidget.focus) });
    });
  }

  // The TV only answers this while live TV is on screen, so subscribe again each time it is opened.
  watchChannel() {
    if (this.channelSub) this.lg.unsubscribe(this.channelSub);
    this.channelSub = null;
    if (this.state.app !== LIVE_TV) return this.set({ channel: null });
    this.channelSub = this.lg.subscribe('ssap://tv/getCurrentChannel', (err, r) => {
      if (err || !r?.channelNumber) return;
      this.set({ channel: { number: r.channelNumber, name: r.channelName || '' } });
    });
  }

  // Taps are sent strictly one after another so fast presses never swap places.
  button(name) {
    if (!BUTTONS.has(name)) throw new Error('Unknown button');
    const job = this.queue.then(async () => {
      const socket = await this.lg.getSocket(POINTER);
      socket.send('button', { name });
    });
    this.queue = job.catch(() => {});
    return job;
  }

  volume(direction) { return this.lg.request(`ssap://audio/volume${direction > 0 ? 'Up' : 'Down'}`); }
  async mute() {
    const mute = !this.state.muted;
    await this.lg.request('ssap://audio/setMute', { mute });
    this.set({ muted: mute });
  }

  type(text) { return this.lg.request('ssap://com.webos.service.ime/insertText', { text, replace: 0 }); }
  erase(count) { return this.lg.request('ssap://com.webos.service.ime/deleteCharacters', { count }); }
  // Has no reply on some firmware, so don't wait for one.
  submit() { this.lg.send('request', 'ssap://com.webos.service.ime/sendEnterKey'); }

  launch(id) { return this.lg.request('ssap://com.webos.applicationManager/launch', { id }); }
  input(inputId) { return this.lg.request('ssap://tv/switchInput', { inputId }); }

  async channel({ id, number }) {
    const target = id ? { channelId: id } : { channelNumber: String(number) };
    if (this.state.app !== LIVE_TV) {
      await this.launch(LIVE_TV);
      for (let i = 0; i < 25 && this.state.app !== LIVE_TV; i++) await sleep(200);
    }
    try {
      await this.lg.request('ssap://tv/openChannel', target);
    } catch (err) {
      if (!this.lg.connected) throw err;
      await sleep(1000); // the tuner can need a moment after live TV opens
      await this.lg.request('ssap://tv/openChannel', target).catch(() => {
        throw new Error(`The TV couldn’t open ${number ? `channel ${number}` : 'that channel'}.`);
      });
    }
  }

  // Only call when the user asks: a TV with no tuned channels drops the connection on this request.
  async channels() {
    let r;
    try {
      r = await this.lg.request('ssap://tv/getChannelList');
    } catch (err) {
      if (/connection closed/.test(err.message)) {
        throw new Error('This TV has no tuned channels. If you use a cable box, its channels are not visible to the TV.');
      }
      throw err;
    }
    return (r.channelList || []).filter((c) => c.channelId && c.channelNumber)
      .map((c) => ({ id: c.channelId, number: c.channelNumber, name: c.channelName || '' }));
  }
  async apps() {
    const r = await this.lg.request('ssap://com.webos.applicationManager/listLaunchPoints');
    return (r.launchPoints || []).map((a) => ({ id: a.id, name: a.title })).filter((a) => a.id && a.name);
  }
  async inputs() {
    const r = await this.lg.request('ssap://tv/getExternalInputList');
    return (r.devices || []).map((d) => ({ id: d.id, name: d.label || d.id, connected: Boolean(d.connected) }));
  }

  off() { return this.lg.request('ssap://system/turnOff'); }
  wake() { return this.lg.wake(); }
  retry() {
    this.set({ status: 'connecting' });
    this.lg.connect();
    // lgtv2 reports a repeated identical error only once, so notice a failed retry ourselves.
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => {
      if (this.state.status === 'connecting') this.set({ status: 'offline' });
    }, this.retryWait);
  }
  close() { clearTimeout(this.retryTimer); this.removeAllListeners(); return this.lg.disconnect(); }
}
