# Linking another program to MAXINE! Studio

A program on the same computer, such as the BVE-9100 emulator, can trigger the emulated MAXINE and take its picture
live:

| Direction | What | Where |
|---|---|---|
| In | GPI closures | UDP `127.0.0.1:49100` |
| Out | Fill and matte, 29.97 frames a second | HTTP `http://127.0.0.1:49101/video` |
| Out | What's running, and the picture's format | HTTP `http://127.0.0.1:49101/status` |

Both work while the app is open, and either side can start first. Neither port can be reached from another computer.
Live feed on the Emulator tab turns the HTTP side off.

## GPI in

Send a datagram with one command a line:

| Command | Effect |
|---|---|
| `gpi 4` | Pulses GPI 4: closes it for a quarter of a second |
| `gpi 4 on` | Holds GPI 4 closed |
| `gpi 4 off` | Opens it again |

**A GPI presses a function key, and does nothing until that key is programmed.** GPI 1 to 8 are F1 to F8. In Message
Compose each is a recorded set of keystrokes:

1. Press CNTL then F1 to open Function Key 1, then C to capture.
2. Type what the GPI should do, such as 2000 on the keypad and READ.
3. Press CNTL then F1 to end the capture, then Q to quit.

The keys are forgotten when the machine restarts. To keep one, press RCD in its editor, type a message number such as
3000 and press NEW LINE. After a restart, read message 3000 and the key is back.

To start an armed roll with a GPI, capture a space. The roll's "press any key" doesn't count an unprogrammed function
key.

Pulses wait in one queue, because the firmware ignores every input for the 19.5 ms it takes to debounce one:

- Pulses on different inputs close 50 ms apart, in the order they came.
- A second pulse on the same input closes it 300 ms after the first.
- A pulse on an input that's held closed does nothing. With 16 pulses waiting, more are dropped.
- `on` and `off` don't wait, so leave 50 ms between two `on`s.

### Delay

Measured in the emulator, from the first frame that shows the GPI closed:

| GPI does | Picture changes after |
|---|---|
| Recalls a one-line page | 3 frames (100 ms), the same in all 7 tries |
| Starts a roll, at speed 5 | 14 frames (467 ms), the same in all 3 tries |

The closure itself waits for the machine's next field, up to 17 ms. Bigger pages take longer to recall.

## Status

`GET /status` answers with JSON, whether or not the emulator is running:

```json
{
  "app": "MAXINE! Studio", "version": "1.8.0", "protocol": 1, "running": true, "readers": 1,
  "video": {
    "width": 720, "height": 486, "frameRate": [30000, 1001], "fieldOrder": "bottom-first", "pixelAspect": [10, 11],
    "pixelFormat": "bgra", "premultiplied": true, "headerBytes": 48, "pixelBytes": 1399680
  },
  "gpi": { "udpPort": 49100, "inputs": 8 }
}
```

## Video

`GET /video` is a response that never ends: a 48-byte header, then 1,399,680 bytes of pixels, over and over. That's
42 MB a second. Frames come only while the emulator runs, and the same response carries on when it stops and starts
again. It ends when the app closes or the feed is turned off.

The header is little-endian:

| Offset | Type | Field |
|---|---|---|
| 0 | 4 bytes | `MXVF` |
| 4 | u16 | Protocol version, 1 |
| 6 | u16 | Header bytes, 48. Skip this many, in case it grows |
| 8 | u32 | Pixel bytes |
| 12 | u16 | Width |
| 14 | u16 | Height |
| 16 | u8 | GPI inputs closed now, GPI 1 in bit 0 |
| 17 | 3 bytes | Zero |
| 20 | u32 | How many times any GPI input has closed |
| 24 | u64 | Frame number |
| 32 | u64 | The machine's own time, in microseconds |
| 40 | u64 | This computer's clock when the frame was finished, in microseconds since 1970 |

- **A jump in the frame number is dropped frames.** A reader that's more than a frame behind misses frames, so it can't
  slow the MAXINE or another reader. A number that goes down means the machine restarted.
- **The GPI fields line a trigger up with the picture.** The count goes up by one in the first frame after each closure.

### Pixels

Each pixel is four bytes: blue, green, red, key. Rows run top to bottom with no padding. Pixels aren't square: 720×486
fills a 4:3 picture. Each frame is two fields, and the odd rows, counting from 0, are the later one.

The fill is already shaped by the key, as a real MAXINE's is. To key it over a background:

```
out = fill + background × (1 − key)
```

Ordinary alpha blending multiplies by the key twice, which darkens the edges. In WebGL, swap red and blue in the shader
and use `gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)`. A WebGL canvas holding the swapped pixels unchanged, with its
default `premultipliedAlpha`, can also be drawn onto a 2D canvas with `drawImage`. Don't use `putImageData`, which
expects colour that hasn't been multiplied.

### Reading it

```js
const { body } = await fetch('http://127.0.0.1:49101/video')
const SIZE = 48 + 720 * 486 * 4
let frame = Buffer.alloc(SIZE), filled = 0
for await (const chunk of body) {
  for (let at = 0; at < chunk.length; ) {
    const count = Math.min(chunk.length - at, SIZE - filled)
    frame.set(chunk.subarray(at, at + count), filled)
    at += count
    filled += count
    if (filled < SIZE) continue
    show(frame.readBigUInt64LE(24), frame.subarray(48)) // your own function
    frame = Buffer.alloc(SIZE)
    filled = 0
  }
}
```

In an Electron app, read it in the main process. A browser page can read it only if the page itself comes from
`127.0.0.1` or `localhost`. Websites are refused, and so is a page loaded from a file, because the browser doesn't say
where such a page comes from.

`npm run test:link` runs the app with no window and checks all of this. `scripts/headless/link.mjs` is another example
of a reader.
