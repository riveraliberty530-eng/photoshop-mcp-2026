import hashlib, json, sys
from PIL import Image
with Image.open(sys.argv[1]) as image:
    image.load()
    rgba = image.convert('RGBA')
    digest = hashlib.sha256(str(rgba.size).encode('ascii') + rgba.tobytes()).hexdigest()
    print(json.dumps({'width': rgba.width, 'height': rgba.height, 'pixel_sha256': digest, 'alpha_extrema': rgba.getchannel('A').getextrema(), 'format': image.format}))
