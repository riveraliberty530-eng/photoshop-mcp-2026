import json
import sys
from PIL import Image, ImageChops, ImageStat

before = Image.open(sys.argv[1]).convert('RGB')
after = Image.open(sys.argv[2]).convert('RGB')
if before.size != after.size:
    raise RuntimeError('image sizes differ')
difference = ImageChops.difference(before, after)
stats = ImageStat.Stat(difference)
print(json.dumps({
    'width': before.width,
    'height': before.height,
    'max_channel_difference': max(high for low, high in difference.getextrema()),
    'mean_channel_difference': sum(stats.mean) / 3,
    'comparison': '8-bit RGB exports of the before/after native Photoshop composites'
}))
