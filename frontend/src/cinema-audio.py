#!/usr/bin/env python3
"""Temporary PipeWire audio input for Cinema. No network, files or microphone capture."""
import json
import os
import shutil
import signal
import subprocess
import sys
import time

NAME = "cinema_share"
PORTS = "cinema_tap"
APP = "Stream/Output/Audio"
OUTPUT = "Audio/Sink"


def state():
    data = json.loads(subprocess.check_output(["pw-dump"], timeout=7))
    nodes, ports = {}, []
    for obj in data:
        info = obj.get("info") or {}
        props = info.get("props") or {}
        if obj["type"].endswith(":Node"):
            nodes[obj["id"]] = props
        elif obj["type"].endswith(":Port"):
            ports.append((obj["id"], props))
    return nodes, ports


def clean(text):
    return "".join(c for c in str(text) if c.isprintable())[:78]


def choose():
    while True:
        nodes, ports = state()
        if any(n.get("node.name") in (NAME, PORTS) for n in nodes.values()):
            raise RuntimeError("Cinema Audio is already running. Stop it with Ctrl+C first.")
        choices = []
        for kind, title in [(APP, "One app / فقط صدای برنامه"), (OUTPUT, "System output / صدای کل خروجی")]:
            print("\n" + title)
            for key, n in nodes.items():
                if n.get("media.class") != kind or not n.get("object.serial"):
                    continue
                if not any(p.get("node.id") == key and p.get("port.direction") == "out" for _, p in ports):
                    continue
                label = n.get("application.name") if kind == APP else n.get("node.description")
                label = clean(label or n.get("node.name", "Audio"))
                choices.append((key, n, label))
                print(f"  {len(choices)}. {label}  (#{key})")
        answer = input("\nPlay the movie, type its number, Enter to refresh, q to quit\n> ").strip()
        if answer.lower() == "q":
            return None
        if answer.isdecimal() and 1 <= int(answer) <= len(choices):
            choice = choices[int(answer)-1]
            print("Selected:", choice[2])
            if choice[1]["media.class"] == OUTPUT:
                print("All sound on this output, including calls and notifications, may be shared.")
                if input("Continue? [y/N] ").strip().lower() not in ("y", "yes"):
                    continue
            return choice


def routes(nodes, ports, selected, original):
    node = nodes.get(selected, {})
    if any(node.get(k) != original.get(k) for k in ("object.serial", "media.class", "node.name")):
        raise RuntimeError("The chosen audio stream closed. Restart the helper to choose a new one.")
    tap = next((idx for idx, n in nodes.items() if n.get("node.name") == PORTS), None)
    if tap is None:
        return []
    dest = {p.get("audio.channel"): idx for idx, p in ports
            if p.get("node.id") == tap and p.get("port.direction") == "in"}
    if "FL" not in dest or "FR" not in dest:
        return []
    links = []
    for idx, p in ports:
        if p.get("node.id") != selected or p.get("port.direction") != "out":
            continue
        if original["media.class"] == OUTPUT and not p.get("port.monitor"):
            continue
        ch = p.get("audio.channel")
        if not ch or ch == "LFE":
            continue
        targets = ["FL"] if ch in ("FL", "SL", "RL", "FLC", "AUX0") else (
            ["FR"] if ch in ("FR", "SR", "RR", "FRC", "AUX1") else ["FL", "FR"])
        links.extend((idx, dest[side]) for side in targets)
    return links


def run():
    if os.geteuid() == 0:
        raise RuntimeError("Run as your desktop user, without sudo.")
    for tool in ("pw-dump", "pw-loopback", "pw-link"):
        if not shutil.which(tool):
            raise RuntimeError(f"Missing {tool}. Install PipeWire client tools for your distribution.")
    choice = choose()
    if not choice:
        return
    selected, original, label = choice
    mode = "App" if original["media.class"] == APP else "System"
    description = f"Cinema {mode} Audio"
    # Manual links add a branch to playback. No audio devices or defaults are changed.
    proc = subprocess.Popen([
        "pw-loopback", "-n", "cinema_audio", "-c", "2", "-m", "[ FL FR ]",
        "-i", f"node.name={PORTS} node.autoconnect=false stream.dont-remix=true node.dont-reconnect=true",
        "-o", f'node.name={NAME} media.class=Audio/Source priority.session=1 node.description="{description}"'
    ], stdin=subprocess.DEVNULL)
    try:
        for _ in range(40):
            if proc.poll() is not None:
                raise RuntimeError("PipeWire could not start a virtual input.")
            links = routes(*state(), selected, original)
            if links:
                break
            time.sleep(.1)
        if not links:
            raise RuntimeError("No compatible output ports. Start playback and try again.")
        for src, dst in links:
            if (src, dst) not in routes(*state(), selected, original):
                raise RuntimeError("The selected stream changed. Please select it again.")
            subprocess.run(["pw-link", str(src), str(dst)], check=True, timeout=5)
        print(f"Ready: {description}  |  {label}", flush=True)
        print("در پیش‌نمایش، «اتصال صدای لینوکس» را بزنید. برای پایان اینجا Ctrl+C بزنید.", flush=True)
        while proc.poll() is None:
            time.sleep(2)
            if routes(*state(), selected, original) != links:
                raise RuntimeError("The selected audio ports changed. Please restart the helper.")
    finally:
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=3)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()


def stop(*_):
    raise KeyboardInterrupt


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGHUP, stop)
    try:
        run()
    except (KeyboardInterrupt, EOFError):
        print("\nCinema Audio stopped.")
    except (OSError, RuntimeError, subprocess.SubprocessError, ValueError) as error:
        print("Cinema Audio:", error, file=sys.stderr)
        sys.exit(1)
