"""Compare timestamped player samples in two viewer logs from the same clock."""
from pathlib import Path
import json
from statistics import median
import sys


def samples(folder, viewer, event):
    with (folder / (viewer+'.log')).open() as lines:
        for line in lines:
            if not line.startswith('{'):
                continue
            row = json.loads(line)
            if (row['event'] == event and row.get('ready', 0) >= 3 and row.get('h', 0) > 0
                    and row.get('frames', 0) > 0 and not row['paused']):
                yield row


def compare(folder):
    desk = list(samples(folder, 'one', 'watch'))
    mobile = list(samples(folder, 'two', 'sample'))
    gaps = []
    for frame in desk:
        if not mobile:
            break
        near = min(mobile, key=lambda peer: abs(peer['at'] - frame['at']))
        dt = (near['at'] - frame['at']) / 1000
        if abs(dt) < 1.02:
            gaps.append(abs(frame['t'] + dt * frame.get('rate', 1) - near['s']))
    print(folder.name, 'moving samples', len(desk), len(mobile), 'pairs', len(gaps))
    if gaps:
        print('estimated median and maximum in ms', round(1000 * median(gaps)), round(1000 * max(gaps)))


if __name__ == '__main__':
    for directory in sys.argv[1:]:
        compare(Path(directory))
