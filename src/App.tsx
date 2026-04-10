import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import { writeTextFile, writeFile } from "@tauri-apps/plugin-fs";
import "./App.css";

type CharSet = "classic" | "extended" | "blocks";

type Cell = { ch: string; r: number; g: number; b: number };

type AsciiResult = {
  width: number;
  height: number;
  cells: Cell[];
  text: string;
};

type Options = {
  width: number;
  charset: CharSet;
  contrast: number;
  brightness: number;
  invert: boolean;
  edges: boolean;
  edge_threshold: number;
  dither: boolean;
  color: boolean;
};

const DEFAULTS: Options = {
  width: 120,
  charset: "classic",
  contrast: 1.0,
  brightness: 0.0,
  invert: false,
  edges: false,
  edge_threshold: 0.55,
  dither: true,
  color: false,
};

function App() {
  const [imageBase64, setImageBase64] = useState<string | null>(null);
  const [imagePreviewUrl, setImagePreviewUrl] = useState<string | null>(null);
  const [result, setResult] = useState<AsciiResult | null>(null);
  const [opts, setOpts] = useState<Options>(DEFAULTS);
  const [dragOver, setDragOver] = useState(false);
  const [converting, setConverting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const debounceRef = useRef<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const loadFile = useCallback(async (file: File) => {
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let binary = "";
    for (let i = 0; i < bytes.byteLength; i++) {
      binary += String.fromCharCode(bytes[i]);
    }
    const b64 = btoa(binary);
    setImageBase64(b64);
    setImagePreviewUrl(URL.createObjectURL(file));
    setError(null);
  }, []);

  const onDrop = useCallback(
    async (e: React.DragEvent) => {
      e.preventDefault();
      setDragOver(false);
      const f = e.dataTransfer.files?.[0];
      if (f && f.type.startsWith("image/")) {
        await loadFile(f);
      }
    },
    [loadFile],
  );

  const onPickFile = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const f = e.target.files?.[0];
      if (f) await loadFile(f);
    },
    [loadFile],
  );

  const runConvert = useCallback(
    async (b64: string, o: Options) => {
      setConverting(true);
      setError(null);
      try {
        const r = await invoke<AsciiResult>("convert_image", {
          options: { image_base64: b64, ...o },
        });
        setResult(r);
      } catch (err) {
        setError(String(err));
      } finally {
        setConverting(false);
      }
    },
    [],
  );

  useEffect(() => {
    if (!imageBase64) return;
    if (debounceRef.current) window.clearTimeout(debounceRef.current);
    debounceRef.current = window.setTimeout(() => {
      runConvert(imageBase64, opts);
    }, 150);
    return () => {
      if (debounceRef.current) window.clearTimeout(debounceRef.current);
    };
  }, [imageBase64, opts, runConvert]);

  const exportTxt = useCallback(async () => {
    if (!result) return;
    const path = await save({
      defaultPath: "asciify.txt",
      filters: [{ name: "Text", extensions: ["txt"] }],
    });
    if (!path) return;
    await writeTextFile(path, result.text);
  }, [result]);

  const exportHtml = useCallback(async () => {
    if (!result) return;
    const path = await save({
      defaultPath: "asciify.html",
      filters: [{ name: "HTML", extensions: ["html"] }],
    });
    if (!path) return;
    const bg = opts.invert ? "#ffffff" : "#000000";
    const fg = opts.invert ? "#000000" : "#ffffff";
    const rows: string[] = [];
    for (let y = 0; y < result.height; y++) {
      const parts: string[] = [];
      for (let x = 0; x < result.width; x++) {
        const c = result.cells[y * result.width + x];
        const ch = escapeHtml(c.ch);
        if (opts.color) {
          parts.push(`<span style="color:rgb(${c.r},${c.g},${c.b})">${ch}</span>`);
        } else {
          parts.push(ch);
        }
      }
      rows.push(parts.join(""));
    }
    const html = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>Asciify</title>
<style>
  body { background:${bg}; color:${fg}; margin:0; padding:24px; }
  pre {
    font-family: "SF Mono", "Menlo", "Consolas", monospace;
    font-size: 12px;
    line-height: 2ch;
    letter-spacing: 0;
    white-space: pre;
    margin: 0;
    font-weight: 500;
  }
</style></head>
<body><pre>${rows.join("\n")}</pre></body></html>`;
    await writeTextFile(path, html);
  }, [result, opts]);

  const exportPng = useCallback(async () => {
    if (!result) return;
    const path = await save({
      defaultPath: "asciify.png",
      filters: [{ name: "PNG", extensions: ["png"] }],
    });
    if (!path) return;

    const cellW = 8;
    const cellH = 16;
    const pad = 16;
    const canvas = document.createElement("canvas");
    canvas.width = result.width * cellW + pad * 2;
    canvas.height = result.height * cellH + pad * 2;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = opts.invert ? "#ffffff" : "#000000";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.font = `${cellH - 2}px "SF Mono", "Menlo", "Consolas", monospace`;
    ctx.textBaseline = "top";

    for (let y = 0; y < result.height; y++) {
      for (let x = 0; x < result.width; x++) {
        const c = result.cells[y * result.width + x];
        ctx.fillStyle = opts.color
          ? `rgb(${c.r},${c.g},${c.b})`
          : opts.invert
            ? "#000000"
            : "#ffffff";
        ctx.fillText(c.ch, pad + x * cellW, pad + y * cellH);
      }
    }

    const blob: Blob = await new Promise((resolve) =>
      canvas.toBlob((b) => resolve(b!), "image/png"),
    );
    const buf = new Uint8Array(await blob.arrayBuffer());
    await writeFile(path, buf);
  }, [result, opts]);

  const previewRows = useMemo(() => {
    if (!result) return null;
    const rows: (string | Cell[])[] = [];
    for (let y = 0; y < result.height; y++) {
      if (opts.color) {
        const row: Cell[] = [];
        for (let x = 0; x < result.width; x++) {
          row.push(result.cells[y * result.width + x]);
        }
        rows.push(row);
      } else {
        rows.push(result.text.split("\n")[y] ?? "");
      }
    }
    return rows;
  }, [result, opts.color]);

  return (
    <main
      className="app"
      data-invert={opts.invert ? "1" : "0"}
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={onDrop}
    >
      <header className="header">
        <h1>Asciify</h1>
        <p className="subtitle">Image → ASCII art</p>
      </header>

      <section className="controls">
        <div className="control-row">
          <button
            className="primary"
            onClick={() => fileInputRef.current?.click()}
          >
            {imageBase64 ? "Change image" : "Choose image"}
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            style={{ display: "none" }}
            onChange={onPickFile}
          />
          {imagePreviewUrl && (
            <img className="thumb" src={imagePreviewUrl} alt="source" />
          )}
        </div>

        <label className="control">
          <span>Width: {opts.width}</span>
          <input
            type="range"
            min={60}
            max={240}
            step={1}
            value={opts.width}
            onChange={(e) => setOpts({ ...opts, width: Number(e.target.value) })}
          />
        </label>

        <label className="control">
          <span>Character set</span>
          <select
            value={opts.charset}
            onChange={(e) =>
              setOpts({ ...opts, charset: e.target.value as CharSet })
            }
          >
            <option value="classic">Classic (10 chars)</option>
            <option value="extended">Extended (16 chars)</option>
            <option value="blocks">Unicode blocks</option>
          </select>
        </label>

        <label className="control">
          <span>Contrast: {opts.contrast.toFixed(2)}</span>
          <input
            type="range"
            min={0.5}
            max={2.5}
            step={0.05}
            value={opts.contrast}
            onChange={(e) =>
              setOpts({ ...opts, contrast: Number(e.target.value) })
            }
          />
        </label>

        <label className="control">
          <span>Brightness: {opts.brightness.toFixed(2)}</span>
          <input
            type="range"
            min={-0.5}
            max={0.5}
            step={0.01}
            value={opts.brightness}
            onChange={(e) =>
              setOpts({ ...opts, brightness: Number(e.target.value) })
            }
          />
        </label>

        <label className="control">
          <span>Edge strength: {opts.edge_threshold.toFixed(2)}</span>
          <input
            type="range"
            min={0.2}
            max={0.9}
            step={0.02}
            value={opts.edge_threshold}
            disabled={!opts.edges}
            onChange={(e) =>
              setOpts({ ...opts, edge_threshold: Number(e.target.value) })
            }
          />
        </label>

        <div className="toggles">
          <label>
            <input
              type="checkbox"
              checked={opts.dither}
              onChange={(e) => setOpts({ ...opts, dither: e.target.checked })}
            />
            Dither (smooth gradients)
          </label>
          <label>
            <input
              type="checkbox"
              checked={opts.edges}
              onChange={(e) => setOpts({ ...opts, edges: e.target.checked })}
            />
            Edge overlay
          </label>
          <label>
            <input
              type="checkbox"
              checked={opts.invert}
              onChange={(e) => setOpts({ ...opts, invert: e.target.checked })}
            />
            Invert
          </label>
          <label>
            <input
              type="checkbox"
              checked={opts.color}
              onChange={(e) => setOpts({ ...opts, color: e.target.checked })}
            />
            Color
          </label>
        </div>

        <div className="exports">
          <button disabled={!result} onClick={exportTxt}>
            Export .txt
          </button>
          <button disabled={!result} onClick={exportHtml}>
            Export .html
          </button>
          <button disabled={!result} onClick={exportPng}>
            Export .png
          </button>
        </div>

        {error && <div className="error">{error}</div>}
        {converting && <div className="status">converting…</div>}
      </section>

      <section className={`preview ${dragOver ? "drag-over" : ""}`}>
        {!imageBase64 && (
          <div className="drop-hint">
            Drag an image anywhere, or click "Choose image"
          </div>
        )}
        {previewRows && (
          <pre className="ascii">
            {previewRows.map((row, i) =>
              typeof row === "string" ? (
                <div key={i}>{row || " "}</div>
              ) : (
                <div key={i}>
                  {row.map((c, j) => (
                    <span
                      key={j}
                      style={{ color: `rgb(${c.r},${c.g},${c.b})` }}
                    >
                      {c.ch}
                    </span>
                  ))}
                </div>
              ),
            )}
          </pre>
        )}
      </section>
    </main>
  );
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export default App;
