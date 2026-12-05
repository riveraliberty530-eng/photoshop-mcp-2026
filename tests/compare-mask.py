import json,sys
from PIL import Image
before=Image.open(sys.argv[1]).convert('RGBA')
after=Image.open(sys.argv[2]).convert('RGBA')
mask=Image.open(sys.argv[3]).convert('L')
if before.size!=after.size or before.size!=mask.size: raise RuntimeError('canvas size mismatch')
outside_max=0;outside_changed=0;inside_changed=0;inside_pixels=0
flat=lambda image: image.get_flattened_data() if hasattr(image,'get_flattened_data') else image.getdata()
for a,b,m in zip(flat(before),flat(after),flat(mask)):
 d=max(abs(x-y) for x,y in zip(a,b))
 if m==0:
  outside_max=max(outside_max,d)
  outside_changed+=d>0
 elif m==255:
  inside_pixels+=1
  inside_changed+=d>1
print(json.dumps({'outside_max_channel_difference':outside_max,'outside_changed_pixels':outside_changed,'inside_changed_pixels':inside_changed,'inside_pixels':inside_pixels,'strict_mask_preserved':outside_max==0}))
