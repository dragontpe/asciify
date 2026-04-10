use image::{ImageBuffer, Luma, Rgba};
use imageproc::filter::gaussian_blur_f32;
use imageproc::gradients::{horizontal_sobel, vertical_sobel};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum CharSet {
    Classic,
    Extended,
    Blocks,
}

impl CharSet {
    // Ramps are ordered dark → light and calibrated for readable contrast steps.
    fn ramp(self) -> &'static [char] {
        match self {
            CharSet::Classic => &[' ', '.', ':', '-', '=', '+', '*', '#', '%', '@'],
            // Trimmed to 16 well-separated chars — too many chars = visual noise.
            CharSet::Extended => &[
                ' ', '.', '`', ':', '-', '~', '+', '=', 'o', 'x', '%', '&', '#', 'W', 'M', '@',
            ],
            CharSet::Blocks => &[' ', '░', '▒', '▓', '█'],
        }
    }
}

#[derive(Debug, Deserialize)]
pub struct ConvertOptions {
    pub image_base64: String,
    pub width: u32,
    pub charset: CharSet,
    pub contrast: f32,
    pub brightness: f32,
    pub invert: bool,
    pub edges: bool,
    pub edge_threshold: f32,
    pub dither: bool,
    pub color: bool,
}

#[derive(Debug, Serialize)]
pub struct Cell {
    pub ch: String,
    pub r: u8,
    pub g: u8,
    pub b: u8,
}

#[derive(Debug, Serialize)]
pub struct AsciiResult {
    pub width: u32,
    pub height: u32,
    pub cells: Vec<Cell>,
    pub text: String,
}

pub fn convert(opts: ConvertOptions) -> Result<AsciiResult, String> {
    use base64::{engine::general_purpose, Engine as _};

    let bytes = general_purpose::STANDARD
        .decode(opts.image_base64.as_bytes())
        .map_err(|e| format!("base64 decode: {e}"))?;
    let img = image::load_from_memory(&bytes).map_err(|e| format!("image decode: {e}"))?;

    // Char aspect ratio compensation - monospace chars are ~2x taller than wide.
    let char_aspect = 0.5f32;
    let src_w = img.width() as f32;
    let src_h = img.height() as f32;
    let target_w = opts.width.max(20);
    let target_h = ((src_h / src_w) * target_w as f32 * char_aspect).round() as u32;
    let target_h = target_h.max(10);

    // Triangle filter = box averaging, which is better than Lanczos for heavy
    // downscale to ASCII grid — Lanczos ringing creates false edges.
    let resized = img.resize_exact(target_w, target_h, image::imageops::FilterType::Triangle);
    let rgba = resized.to_rgba8();
    let gray = resized.to_luma8();

    // Slight denoise blur before luminance work kills salt-and-pepper noise
    // that would otherwise flip the ramp char randomly between neighbors.
    let gray_smooth = gaussian_blur_f32(&gray, 0.6);

    let mut lum: Vec<f32> = gray_smooth
        .pixels()
        .map(|p| p.0[0] as f32 / 255.0)
        .collect();

    // Auto-contrast: histogram stretch from 2nd to 98th percentile.
    // Photos rarely use the full 0..1 luminance range, and without this
    // a bright image maps only into the dense end of the ramp.
    {
        let mut sorted = lum.clone();
        sorted.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        let lo = sorted
            .get((sorted.len() as f32 * 0.02) as usize)
            .copied()
            .unwrap_or(0.0);
        let hi = sorted
            .get((sorted.len() as f32 * 0.98) as usize)
            .copied()
            .unwrap_or(1.0);
        let range = (hi - lo).max(0.02);
        for v in lum.iter_mut() {
            *v = ((*v - lo) / range).clamp(0.0, 1.0);
        }
    }

    // User-facing contrast/brightness on top of the normalized image.
    for v in lum.iter_mut() {
        *v = ((*v - 0.5) * opts.contrast + 0.5 + opts.brightness).clamp(0.0, 1.0);
        if opts.invert {
            *v = 1.0 - *v;
        }
    }

    // Edges computed on the pre-smoothed grayscale so we don't react to noise.
    let edges_data = if opts.edges {
        Some(compute_edges(&gray_smooth, target_w, target_h))
    } else {
        None
    };

    let ramp = opts.charset.ramp();
    let ramp_last = (ramp.len() - 1) as f32;
    let edge_thresh = opts.edge_threshold.clamp(0.0, 1.0);
    let w = target_w as usize;
    let h = target_h as usize;

    // Floyd-Steinberg error diffusion: distribute each pixel's quantization
    // error to its right and bottom neighbors so that smooth gradients in
    // the source become smooth-looking gradients in the ramp output.
    // Without this, the quantization is chunky and photos look posterized.
    let mut ch_idx = vec![0u8; w * h];
    if opts.dither {
        for y in 0..h {
            for x in 0..w {
                let i = y * w + x;
                let old = lum[i];
                let quant_f = (old * ramp_last).round().clamp(0.0, ramp_last);
                let new = quant_f / ramp_last;
                let err = old - new;
                ch_idx[i] = quant_f as u8;
                if x + 1 < w {
                    lum[i + 1] += err * 7.0 / 16.0;
                }
                if y + 1 < h {
                    if x > 0 {
                        lum[i + w - 1] += err * 3.0 / 16.0;
                    }
                    lum[i + w] += err * 5.0 / 16.0;
                    if x + 1 < w {
                        lum[i + w + 1] += err * 1.0 / 16.0;
                    }
                }
            }
        }
    } else {
        for i in 0..w * h {
            let q = (lum[i].clamp(0.0, 1.0) * ramp_last).round() as u8;
            ch_idx[i] = q;
        }
    }

    let mut cells = Vec::with_capacity(w * h);
    let mut text = String::with_capacity((w + 1) * h);

    for y in 0..h {
        for x in 0..w {
            let idx = y * w + x;
            let mut ch = ramp[ch_idx[idx] as usize];

            // Overlay edge chars only where: edge is strong AND luminance is mid-range.
            if let Some(ref e) = edges_data {
                let edge = &e[idx];
                let l = lum[idx].clamp(0.0, 1.0);
                let mid_range = l > 0.15 && l < 0.9;
                if edge.magnitude > edge_thresh && mid_range {
                    ch = edge_char(edge.angle);
                }
            }

            let Rgba([r, g, b, _]) = *rgba.get_pixel(x as u32, y as u32);
            let (r, g, b) = if opts.color {
                adjust_color(r, g, b, opts.contrast, opts.brightness, opts.invert)
            } else {
                (255, 255, 255)
            };

            cells.push(Cell {
                ch: ch.to_string(),
                r,
                g,
                b,
            });
            text.push(ch);
        }
        text.push('\n');
    }

    Ok(AsciiResult {
        width: target_w,
        height: target_h,
        cells,
        text,
    })
}

struct EdgeInfo {
    magnitude: f32,
    angle: f32,
}

fn compute_edges(gray: &ImageBuffer<Luma<u8>, Vec<u8>>, w: u32, h: u32) -> Vec<EdgeInfo> {
    // Difference of Gaussians on a wider band picks up structural edges
    // while rejecting fine texture.
    let blur_a = gaussian_blur_f32(gray, 1.2);
    let blur_b = gaussian_blur_f32(gray, 3.0);
    let mut dog: ImageBuffer<Luma<u8>, Vec<u8>> = ImageBuffer::new(w, h);
    for y in 0..h {
        for x in 0..w {
            let a = blur_a.get_pixel(x, y).0[0] as i32;
            let b = blur_b.get_pixel(x, y).0[0] as i32;
            let d = (a - b).clamp(0, 255) as u8;
            dog.put_pixel(x, y, Luma([d]));
        }
    }

    let gx = horizontal_sobel(&dog);
    let gy = vertical_sobel(&dog);

    let mut mags = Vec::with_capacity((w * h) as usize);
    let mut angles = Vec::with_capacity((w * h) as usize);
    for y in 0..h {
        for x in 0..w {
            let dx = gx.get_pixel(x, y).0[0] as f32;
            let dy = gy.get_pixel(x, y).0[0] as f32;
            let m = (dx * dx + dy * dy).sqrt();
            let a = dy.atan2(dx);
            mags.push(m);
            angles.push(a);
        }
    }

    // Normalize by the 95th percentile rather than max — a single outlier
    // pixel shouldn't squash the whole edge map.
    let mut sorted = mags.clone();
    sorted.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let p95 = sorted
        .get((sorted.len() as f32 * 0.95) as usize)
        .copied()
        .unwrap_or(1.0)
        .max(1.0);

    let mut out = Vec::with_capacity((w * h) as usize);
    for i in 0..mags.len() {
        out.push(EdgeInfo {
            magnitude: (mags[i] / p95).min(1.0),
            angle: angles[i],
        });
    }
    out
}

fn edge_char(angle: f32) -> char {
    // Quantize angle to nearest of 4 directions (-, \, |, /).
    let pi = std::f32::consts::PI;
    let mut a = angle;
    if a < 0.0 {
        a += pi;
    }
    let octant = ((a / pi) * 4.0).round() as i32 % 4;
    match octant {
        0 => '-',
        1 => '\\',
        2 => '|',
        _ => '/',
    }
}

fn adjust_color(r: u8, g: u8, b: u8, contrast: f32, brightness: f32, invert: bool) -> (u8, u8, u8) {
    let adj = |c: u8| -> u8 {
        let mut v = c as f32 / 255.0;
        v = ((v - 0.5) * contrast + 0.5 + brightness).clamp(0.0, 1.0);
        if invert {
            v = 1.0 - v;
        }
        (v * 255.0).round() as u8
    };
    (adj(r), adj(g), adj(b))
}
