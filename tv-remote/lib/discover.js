// Finds LG webOS TVs on the local network (SSDP multicast search).
import dgram from 'node:dgram';
import os from 'node:os';

const TARGET = 'urn:lge-com:service:webos-second-screen:1';

export function parseReply(text) {
  const headers = {};
  for (const line of text.split(/\r?\n/).slice(1)) {
    const i = line.indexOf(':');
    if (i > 0) headers[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
  }
  if (headers.st !== TARGET) return null;
  let name = headers['dlnadevicename.lge.com'] || 'LG TV';
  try { name = decodeURIComponent(name); } catch { /* keep the raw name */ }
  return { name };
}

export function localAddresses() {
  return Object.values(os.networkInterfaces()).flat()
    .filter((a) => a.family === 'IPv4' && !a.internal).map((a) => a.address);
}

export async function discover(ms = 3000) {
  const found = new Map();
  const query = Buffer.from(
    `M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nMX: 2\r\nST: ${TARGET}\r\n\r\n`);
  // Search from every network interface: computers with a VPN often pick the wrong one.
  await Promise.all(localAddresses().map((address) => new Promise((resolve) => {
    const socket = dgram.createSocket('udp4');
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      clearInterval(repeat);
      socket.close();
      resolve();
    };
    const send = () => socket.send(query, 1900, '239.255.255.250', () => {});
    let repeat;
    const timer = setTimeout(finish, ms);
    socket.on('error', finish);
    socket.on('message', (msg, from) => {
      const tv = parseReply(msg.toString());
      if (tv) found.set(from.address, { host: from.address, name: tv.name });
    });
    socket.bind(0, address, () => { send(); repeat = setInterval(send, 1000); });
  })));
  return [...found.values()];
}
