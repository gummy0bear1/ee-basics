# TV Remote

Use your phone as a remote for an LG smart TV (webOS, 2014 or later): arrows, volume, channels, favorites, apps, inputs, and typing.

A small program runs on a computer at home. Your phone opens it as a web page, and it passes your taps to the TV.

## Try it without a TV

1. Install [Node.js](https://nodejs.org) (the LTS version) on your computer.
2. Open a terminal in this `tv-remote` folder and run:

   ```
   npm install
   npm run demo
   ```
3. Open http://localhost:8080. A pretend TV shows what each button does.

## Use it with your TV

1. Turn the TV on. The TV, computer and phone must all be on the same home network (not a guest network).
2. On the computer, run `npm start` in this folder and leave the window open. If the firewall asks, allow access on private networks.
3. On your phone, open the "On your phone" address it prints, such as `http://192.168.1.5:8080`.
4. Tap **Find my TV** and pick your TV.
5. The TV asks whether to allow the connection. Choose **Accept** with the normal remote. This happens only once.
6. Optional: use your browser's Share or menu button, then **Add to Home Screen**.

## Good to know

- **Turning the TV on** needs a TV setting, usually under Settings > General (or Support > IP control settings on 2025 and later): "Turn on via Wi-Fi", "Mobile TV On" or "Wake on LAN". Connect once with the TV on first.
- **Typing:** the Type tab has an English and Arabic keyboard that types on the TV as you tap. It works in text boxes that open LG's own keyboard. Apps with their own keyboard, such as Netflix and YouTube, may ignore it.
- **Cable or satellite boxes** change their own channels, so the channel buttons only work for channels tuned by the TV itself.
- **TV not found?** Type its IP address, shown in the TV's network settings.
- **Privacy:** anyone on your home network can open the remote. Don't make it reachable from the internet. The TV's pairing key stays in the `.data` folder on your computer.

## For developers

`npm test` runs everything against the simulated TV in `lib/fake-tv.js`. The TV connection uses [lgtv2](https://github.com/hobbyquaker/lgtv2).
