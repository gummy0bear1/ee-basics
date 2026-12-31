// A pretend LG TV that speaks the same protocol, for the demo and the tests.
import { randomBytes } from 'node:crypto';
import { WebSocketServer } from 'ws';

const CHANNELS = [['2-1', 'City News'], ['5-1', 'Sports One'], ['7-1', 'Movies HD'], ['11-1', 'Kids Club'],
  ['13-1', 'Nature'], ['24-1', 'Music Box']].map(([n, name], i) => ({ channelId: `ch_${i}`, channelNumber: n, channelName: name }));
const APPS = [['com.webos.app.livetv', 'Live TV'], ['netflix', 'Netflix'], ['youtube.leanback.v4', 'YouTube'],
  ['com.webos.app.browser', 'Web Browser']].map(([id, title]) => ({ id, title }));
const INPUTS = [{ id: 'HDMI_1', label: 'Cable box', connected: true }, { id: 'HDMI_2', label: 'HDMI 2', connected: false }];

export function startFakeTV({ acceptAfter = 1500, decline = false, noChannels = false, onChange = () => {} } = {}) {
  const tv = { app: 'com.webos.app.livetv', channel: 0, volume: 12, muted: false, text: '', input: null, on: true, buttons: [], keys: new Set() };
  const subs = new Set();
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  const views = {
    'ssap://audio/getVolume': () => ({ volumeStatus: { volume: tv.volume, muteStatus: tv.muted } }),
    'ssap://com.webos.applicationManager/getForegroundAppInfo': () => ({ appId: tv.app }),
    'ssap://com.webos.service.ime/registerRemoteKeyboard': () => ({ currentWidget: { focus: tv.app !== 'com.webos.app.livetv' } }),
    'ssap://tv/getCurrentChannel': () => (tv.app === 'com.webos.app.livetv' ? CHANNELS[tv.channel] : null),
  };
  const changed = () => {
    for (const s of subs) push(s);
    onChange(tv.screen());
  };
  const push = ({ ws, id, uri }) => {
    const payload = views[uri]();
    const body = JSON.stringify(payload);
    ws.send(JSON.stringify(payload ? { type: 'response', id, payload: { returnValue: true, ...JSON.parse(body) } }
      : { type: 'error', id, error: '500 Application error', payload: {} }));
  };
  const actions = {
    'ssap://audio/volumeUp': () => { tv.volume = Math.min(100, tv.volume + 1); },
    'ssap://audio/volumeDown': () => { tv.volume = Math.max(0, tv.volume - 1); },
    'ssap://audio/setMute': (p) => { tv.muted = p.mute; },
    'ssap://com.webos.service.ime/insertText': (p) => { tv.text = p.replace ? p.text : tv.text + p.text; },
    'ssap://com.webos.service.ime/deleteCharacters': (p) => { tv.text = [...tv.text].slice(0, -p.count).join(''); },
    'ssap://com.webos.service.ime/sendEnterKey': () => { tv.buttons.push('SUBMIT'); },
    'ssap://com.webos.applicationManager/launch': (p) => { tv.app = p.id; tv.text = ''; tv.input = null; },
    'ssap://com.webos.applicationManager/listLaunchPoints': () => ({ launchPoints: APPS }),
    'ssap://tv/getExternalInputList': () => ({ devices: INPUTS }),
    'ssap://tv/switchInput': (p) => { tv.input = p.inputId; tv.app = `com.webos.app.${p.inputId.toLowerCase().replace('_', '')}`; },
    'ssap://tv/getChannelList': () => ({ channelList: CHANNELS }),
    'ssap://tv/openChannel': (p) => {
      const i = CHANNELS.findIndex((c) => c.channelId === p.channelId || c.channelNumber === p.channelNumber);
      if (i < 0 || tv.app !== 'com.webos.app.livetv') return { returnValue: false, errorText: 'No such channel' };
      tv.channel = i;
    },
    'ssap://com.webos.service.connectionmanager/getinfo': () => ({ wifiInfo: { macAddress: '02:00:00:00:00:01' } }),
    'ssap://system/turnOff': () => { setTimeout(() => wss.clients.forEach((c) => c.close()), 50); },
  };
  tv.screen = () => ({
    app: APPS.find((a) => a.id === tv.app)?.title || INPUTS.find((d) => d.id === tv.input)?.label || tv.app,
    channel: tv.app === 'com.webos.app.livetv' ? `${CHANNELS[tv.channel].channelNumber} ${CHANNELS[tv.channel].channelName}` : '',
    text: tv.text, volume: tv.volume, muted: tv.muted, lastButton: tv.buttons.at(-1) || '',
  });

  wss.on('connection', (ws, req) => {
    if (req.url === '/pointer') {
      ws.on('message', (raw) => {
        const name = /name:(.*)/.exec(raw.toString())?.[1];
        if (!name) return;
        tv.buttons.push(name);
        if (name === 'CHANNELUP') tv.channel = (tv.channel + 1) % CHANNELS.length;
        if (name === 'CHANNELDOWN') tv.channel = (tv.channel + CHANNELS.length - 1) % CHANNELS.length;
        changed();
      });
      return;
    }
    let paired = false;
    ws.on('close', () => { for (const s of subs) if (s.ws === ws) subs.delete(s); });
    ws.on('message', (raw) => {
      const { id, type, uri, payload = {} } = JSON.parse(raw);
      const reply = (p, t = 'response') => ws.readyState === 1 && ws.send(JSON.stringify({ type: t, id, payload: p }));
      if (type === 'register') {
        const accept = (key) => { paired = true; tv.keys.add(key); reply({ 'client-key': key }, 'registered'); onChange(tv.screen()); };
        if (tv.keys.has(payload['client-key'])) return accept(payload['client-key']);
        reply({ pairingType: 'PROMPT', returnValue: true });
        setTimeout(() => {
          if (decline) ws.send(JSON.stringify({ type: 'error', id, error: '403 cancelled', payload: {} }));
          else accept(randomBytes(16).toString('hex'));
        }, acceptAfter);
        return;
      }
      if (!paired) return ws.send(JSON.stringify({ type: 'error', id, error: '401 insufficient permissions', payload: {} }));
      if (type === 'unsubscribe') { for (const s of subs) if (s.id === id) subs.delete(s); return; }
      if (type === 'subscribe') { const s = { ws, id, uri }; subs.add(s); return push(s); }
      if (uri.endsWith('/getPointerInputSocket')) return reply({ returnValue: true, socketPath: `ws://127.0.0.1:${wss.address().port}/pointer` });
      if (uri === 'ssap://tv/getChannelList' && noChannels) return ws.close(); // real TVs do this
      if (!actions[uri]) return ws.send(JSON.stringify({ type: 'error', id, error: '404 no such service or method', payload: {} }));
      reply({ returnValue: true, ...(actions[uri](payload) || {}) });
      changed();
    });
  });
  tv.stop = () => new Promise((r) => { wss.clients.forEach((c) => c.terminate()); wss.close(r); });
  return new Promise((resolve) => wss.on('listening', () => { tv.url = `ws://127.0.0.1:${wss.address().port}`; resolve(tv); }));
}
