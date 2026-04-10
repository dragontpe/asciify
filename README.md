# Asciify

Turn any image into actual ASCII art.

**[⬇ Download for macOS](https://github.com/dragontpe/asciify/releases/latest)** — universal binary (Apple Silicon + Intel)

---

## What it does

Asciify converts images into readable ASCII art using perceptual luminance mapping, auto-contrast stretching, and Floyd–Steinberg error diffusion. No cloud, no upload — everything runs locally on your Mac.

## Features

- **Drag-and-drop** any image (JPG, PNG, WebP, GIF, BMP, TIFF)
- **Three character sets** — Classic (10 chars), Extended (16 chars), Unicode blocks
- **Floyd–Steinberg dithering** for smooth tonal gradients
- **Auto-contrast** histogram stretching so every image uses the full ramp
- **Optional edge overlay** for stylized line-art results
- **Live preview** — every slider updates the output in real time
- **Color mode** — render ASCII with the source image's colors
- **Export to three formats:**
  - `.txt` — plain monospace text
  - `.html` — self-contained page with optional color
  - `.png` — rendered image so the art looks right anywhere

## Controls

| Control | What it does |
|---|---|
| **Width** | Output width in characters (60–240). More = more detail, but also needs a bigger window |
| **Character set** | Classic ramp is best for photos. Extended is slightly finer. Blocks are most dense |
| **Contrast / Brightness** | Standard adjustments on top of the auto-contrast pass |
| **Edge overlay** | Adds directional chars (`/\|-`) at strong edges. Off by default — noisy for photos, good for line art |
| **Edge strength** | Threshold for the edge overlay |
| **Dither** | Floyd–Steinberg error diffusion. On by default — gives much smoother gradients |
| **Invert** | Swap black/white backgrounds |
| **Color** | Render each char in its source pixel's color |

## How it works

1. **Resize** the source image to the target grid using a triangle (box) filter, compensating for the 2:1 aspect ratio of monospace characters
2. **Denoise** with a light Gaussian blur to kill salt-and-pepper noise that would otherwise flip adjacent ramp chars randomly
3. **Auto-contrast** by histogram-stretching the 2nd and 98th percentile of luminance to `[0, 1]` — this is why bright or dim images both work well
4. **Floyd–Steinberg dithering** distributes each pixel's quantization error to its right and bottom neighbors, giving the appearance of intermediate brightness levels via stippling
5. **Map** each cell's luminance to a character in the selected ramp
6. **Edge overlay** (optional): Difference-of-Gaussians + Sobel, thresholded at the 95th percentile to reject outliers, only firing on mid-luminance regions

## Building from source

Requires [Rust](https://rustup.rs/) and Node.js.

```bash
git clone https://github.com/dragontpe/asciify.git
cd asciify
npm install
npm run tauri dev              # development
npm run tauri build -- --target universal-apple-darwin  # release bundle
```

Release artifacts land in `src-tauri/target/universal-apple-darwin/release/bundle/`.

## Tech stack

- [Tauri v2](https://tauri.app/) — desktop shell
- [React](https://react.dev/) + TypeScript — UI
- [`image`](https://crates.io/crates/image) + [`imageproc`](https://crates.io/crates/imageproc) — Rust image processing

## License

MIT
