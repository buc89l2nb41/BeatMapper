"""
Records the real app on screen: file drop -> analysis -> play (orbit 3-key) -> results
-> switch to the 4-key timeline -> play -> results.

- Screen: ffmpeg gdigrab, 60 fps, Chrome switched to fullscreen (CDP) on the primary monitor.
- Input: Playwright sends real keyboard events (CDP) at each note's time. No jitter is added,
  so the timing histogram in the video shows this script's input, not a human player.
- Sound: gdigrab records no audio. The same WAV the page played is muxed in afterwards,
  aligned to the song start time the page reports, using a magenta sync flash at the start.

Usage (from the repo root, after `npm run build`):
  <python with playwright> scripts/record/record.py --ffmpeg <path to ffmpeg.exe>
"""
import argparse
import json
import os
import subprocess
import sys
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "recordings"
WAV = ROOT / "public" / "demo" / "orbit-124.wav"
PORT = 4180
KEYS = {
    "orbit3": ["ArrowLeft", "ArrowUp", "ArrowRight"],
    "orbit1": ["Space"],
    "line4": ["d", "f", "j", "k"],
}


def precise_sleep_until(t):
    while True:
        d = t - time.perf_counter()
        if d <= 0:
            return
        if d > 0.004:
            time.sleep(d - 0.003)


class Clock:
    """Maps page performance.now() (ms) to Python perf_counter() (s)."""

    def __init__(self, page):
        best = None
        for _ in range(12):
            a = time.perf_counter()
            p = page.evaluate("performance.now()")
            b = time.perf_counter()
            if best is None or (b - a) < best[0]:
                best = (b - a, (a + b) / 2 - p / 1000)
        self.rtt, self.offset = best

    def py(self, perf_ms):
        return perf_ms / 1000 + self.offset

    def perf(self, py_t):
        return (py_t - self.offset) * 1000


def play_until(page, clock, mode, stop_song_time, log):
    page.wait_for_function("window.__bm && __bm.started", timeout=20000)
    start_perf = page.evaluate("__bm.perfAtSongTime(0)")
    notes = page.evaluate("__bm.notes")
    keys = KEYS[mode]
    log.append({"event": "song_start", "mode": mode, "perf": start_perf})
    sent = []
    for n in notes:
        if n["t"] > stop_song_time:
            break
        target = clock.py(start_perf + n["t"] * 1000)
        if target < time.perf_counter():
            continue
        precise_sleep_until(target)
        page.keyboard.press(keys[n["lane"]])
        sent.append({"t": n["t"], "lane": n["lane"], "sent_perf": clock.perf(time.perf_counter())})
    precise_sleep_until(clock.py(start_perf + stop_song_time * 1000))
    stop_perf = clock.perf(time.perf_counter())
    page.keyboard.press("Escape")  # opens the pause menu
    page.click("#pause-results")
    log.append({"event": "song_stop", "mode": mode, "perf": stop_perf, "keys_sent": len(sent)})
    summary = page.evaluate("__bm.summary()")
    log.append({"event": "summary", "mode": mode, "summary": {k: v for k, v in summary.items() if k != "errs"}})
    return summary


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--ffmpeg", required=True)
    ap.add_argument("--orbit-seconds", type=float, default=21.0)
    ap.add_argument("--line-seconds", type=float, default=10.0)
    args = ap.parse_args()
    OUT.mkdir(exist_ok=True)
    raw = OUT / "raw.mp4"
    if raw.exists():
        raw.unlink()
    log = []

    server = subprocess.Popen(
        ["npx", "vite", "preview", "--port", str(PORT), "--strictPort"], cwd=ROOT, shell=True,
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    time.sleep(3)
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(
                channel="chrome", headless=False,
                args=["--autoplay-policy=no-user-gesture-required", "--hide-scrollbars", "--disable-infobars"],
                ignore_default_args=["--enable-automation"],
            )
            ctx = browser.new_context(no_viewport=True)
            page = ctx.new_page()
            page.goto(f"http://localhost:{PORT}/")
            page.wait_for_function("window.__bm !== undefined")
            page.evaluate("localStorage.clear()")
            page.reload()
            page.wait_for_function("window.__bm !== undefined")
            cdp = ctx.new_cdp_session(page)
            win = cdp.send("Browser.getWindowForTarget")["windowId"]
            cdp.send("Browser.setWindowBounds", {"windowId": win, "bounds": {"windowState": "fullscreen"}})
            page.mouse.move(5, 1075)
            time.sleep(5)  # let the fullscreen notice fade before recording
            size = page.evaluate("[innerWidth, innerHeight]")
            log.append({"event": "viewport", "size": size})
            if size != [1920, 1080]:
                raise RuntimeError(f"not fullscreen: {size}")

            ff = subprocess.Popen(
                [args.ffmpeg, "-hide_banner", "-loglevel", "error", "-f", "gdigrab", "-framerate", "60", "-draw_mouse", "0",
                 "-i", "desktop", "-c:v", "h264_nvenc", "-preset", "p5", "-cq", "18", "-pix_fmt", "yuv420p", str(raw)],
                stdin=subprocess.PIPE,
            )
            time.sleep(1.5)
            clock = Clock(page)
            log.append({"event": "clock", "rtt_ms": clock.rtt * 1000})

            flash_perf = page.evaluate(
                """() => new Promise(res => {
                  const d = document.createElement('div');
                  d.style.cssText = 'position:fixed;left:0;top:0;width:48px;height:48px;background:#ff00ff;z-index:99';
                  document.body.appendChild(d);
                  requestAnimationFrame(t => { requestAnimationFrame(() => {
                    setTimeout(() => d.remove(), 200); res(t); }); });
                })"""
            )
            log.append({"event": "flash", "perf": flash_perf})
            time.sleep(1.4)

            # drag over (shows the drop highlight), then drop the demo file
            page.evaluate("""async () => {
              const blob = await (await fetch('demo/orbit-124.wav')).blob();
              window.__dropFile = new File([blob], 'orbit-124.wav', { type: 'audio/wav' });
              const dt = new DataTransfer(); dt.items.add(window.__dropFile);
              window.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }));
            }""")
            time.sleep(1.3)
            drop_perf = page.evaluate("""() => {
              const dt = new DataTransfer(); dt.items.add(window.__dropFile);
              window.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
              return performance.now();
            }""")
            log.append({"event": "drop", "perf": drop_perf})
            page.wait_for_function("__bm.state === 'stage'", timeout=20000)
            log.append({"event": "stage_start", "perf": page.evaluate("__bm.stageStartPerf"), "analysis": page.evaluate("__bm.analysis()")})

            play_until(page, clock, "orbit3", args.orbit_seconds, log)
            time.sleep(3.6)
            log.append({"event": "results_shown", "perf": clock.perf(time.perf_counter())})

            page.select_option("#mode", "line4")
            time.sleep(0.6)
            page.click("#retry")
            page.mouse.move(5, 1075)
            log.append({"event": "retry", "perf": page.evaluate("__bm.stageStartPerf")})
            play_until(page, clock, "line4", args.line_seconds, log)
            time.sleep(3.6)
            log.append({"event": "end", "perf": clock.perf(time.perf_counter())})

            ff.stdin.write(b"q")
            ff.stdin.flush()
            ff.wait(timeout=30)
            browser.close()
    finally:
        subprocess.run(["taskkill", "/F", "/T", "/PID", str(server.pid)], capture_output=True)

    (OUT / "log.json").write_text(json.dumps(log, indent=2), encoding="utf-8")
    print(json.dumps(log, indent=2))


if __name__ == "__main__":
    sys.exit(main())
