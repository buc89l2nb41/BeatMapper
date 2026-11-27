"""
Turns recordings/raw.mp4 + recordings/log.json into docs/images/demo.mp4 and three screenshots.
Audio = the demo WAV, placed at each logged song start and cut at each logged stop.

  python scripts/record/render.py --ffmpeg <path to ffmpeg.exe>
"""
import argparse
import json
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
REC = ROOT / "recordings"
IMG = ROOT / "docs" / "images"
WAV = ROOT / "public" / "demo" / "orbit-124.wav"
FPS = 60


def find_flash(ffmpeg, raw):
    """Index of the first frame whose top-left corner is magenta."""
    p = subprocess.run(
        [ffmpeg, "-v", "error", "-i", str(raw), "-t", "8", "-vf", "crop=16:16:8:8,scale=1:1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
        capture_output=True, check=True,
    )
    data = p.stdout
    for i in range(0, len(data) // 3):
        r, g, b = data[3 * i], data[3 * i + 1], data[3 * i + 2]
        if r > 200 and g < 90 and b > 200:
            return i
    raise RuntimeError("sync flash not found")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--ffmpeg", required=True)
    args = ap.parse_args()
    ff = args.ffmpeg
    raw = REC / "raw.mp4"
    log = json.loads((REC / "log.json").read_text(encoding="utf-8"))
    ev = lambda name: [e for e in log if e["event"] == name]
    flash_perf = ev("flash")[0]["perf"]
    flash_frame = find_flash(ff, raw)
    v_flash = flash_frame / FPS
    to_video = lambda perf: v_flash + (perf - flash_perf) / 1000
    trim = v_flash + 0.6  # cut the flash itself
    end = to_video(ev("end")[0]["perf"])
    print(f"flash at frame {flash_frame} ({v_flash:.3f}s); output {trim:.2f}..{end:.2f}s")

    starts = ev("song_start")
    stops = ev("song_stop")
    inputs = []
    filters = []
    for k, (s, e) in enumerate(zip(starts, stops)):
        delay = to_video(s["perf"]) - trim
        dur = (e["perf"] - s["perf"]) / 1000
        inputs += ["-i", str(WAV)]
        # song time 0 = first sample of the file; stop = Esc press
        filters.append(
            f"[{k + 1}:a]atrim=0:{dur:.3f},afade=t=out:st={max(0, dur - 0.08):.3f}:d=0.08,"
            f"adelay={int(round(delay * 1000))}:all=1,apad[a{k}]"
        )
    mix = "".join(f"[a{k}]" for k in range(len(starts)))
    filters.append(f"{mix}amix=inputs={len(starts)}:normalize=0,atrim=0:{end - trim:.3f}[aout]")

    IMG.mkdir(parents=True, exist_ok=True)
    out = IMG / "demo.mp4"
    subprocess.run(
        [ff, "-y", "-v", "error", "-ss", f"{trim:.3f}", "-to", f"{end:.3f}", "-i", str(raw), *inputs,
         "-filter_complex", ";".join(filters), "-map", "0:v", "-map", "[aout]",
         "-c:v", "libx264", "-preset", "slow", "-crf", "22", "-pix_fmt", "yuv420p", "-r", str(FPS),
         "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", str(out)],
        check=True,
    )

    # screenshots: analysis reveal (beats phase), orbit play, results
    stage = to_video(ev("stage_start")[0]["perf"])
    orbit_start = to_video(starts[0]["perf"])
    results = to_video(stops[0]["perf"])
    line_start = to_video(starts[1]["perf"])
    shots = {
        "01-analysis.png": stage + 3.3,
        "02-orbit-play.png": orbit_start + 15.0,
        "03-results.png": results + 2.5,
        "04-timeline-play.png": line_start + 7.0,
    }
    for name, t in shots.items():
        subprocess.run([ff, "-y", "-v", "error", "-ss", f"{t:.3f}", "-i", str(raw), "-frames:v", "1", str(IMG / name)], check=True)
    meta = {"flash_frame": flash_frame, "trim": trim, "end": end, "duration": end - trim, "shots": shots}
    (REC / "render.json").write_text(json.dumps(meta, indent=2), encoding="utf-8")
    print(json.dumps(meta, indent=2))


if __name__ == "__main__":
    main()
