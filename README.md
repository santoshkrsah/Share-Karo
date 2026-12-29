# Share Karo

**Live (test site):** <https://tools.infy.click/Share-Karo/> · [How to use it](https://tools.infy.click/help.html#Share-Karo)

Send files and text straight from one device to another, in the browser. No app and
no sign-in. Part of [Jugaad Box](https://github.com/santoshkrsah/Jugaad-Box).

## Screenshots

With made-up devices and files.

**Light mode**

![Share Karo in light mode](screenshots/light.png)

**Dark mode**

![Share Karo in dark mode](screenshots/dark.png)

## How to use it

1. Open the page on both devices.
2. On the same Wi-Fi they see each other by themselves. Otherwise scan the QR code
   with the phone's camera, or type the 6-digit code of the other device.
3. Choose files or type a text, then click the device. The other side accepts, and
   the transfer starts.

## How it works

- Files travel from browser to browser over an encrypted WebRTC data channel. They
  are never stored on the server.
- `api.php` only helps the devices find each other. It keeps a list of open pages and
  passes on the short messages that set up a connection. It stores a keyed hash of
  the network address, not the address itself.
- Files over 200 MB in total are written to disk while they arrive, where the browser
  allows it. Smaller ones are kept in memory and then downloaded.
- There is no relay (TURN) server, so some pairs of networks cannot connect. Putting
  both devices on the same Wi-Fi solves it.

## Files

| File | What it does |
| --- | --- |
| `index.html` | The page |
| `share.js` | Devices, transfers and saving |
| `api.php` | Device list and connection messages (PHP 8, MySQL) |
| `qrcode.js` | Draws the QR code |
| `jsQR.js` | Reads a QR code with the phone camera, on browsers without their own reader (loaded only then) |

`api.php` reads the database details from `../link-shortener/config.php`, which is not
in git, and creates its four `share_` tables on first use.

## Credits

- Inspired by [LocalSend](https://github.com/localsend/localsend) (Apache-2.0). No
  LocalSend code is used, and the two do not talk to each other.
- QR codes: qrcode-generator by Kazuhiko Arase (MIT), see `LICENSE-qrcode.txt`.
- QR scanning: jsQR 1.4.0 by Cosmo Wolfe (Apache-2.0), unchanged, see `LICENSE-jsqr.txt`.
