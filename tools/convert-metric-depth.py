# Converts the official Depth Anything V2 metric indoor model (small) to ONNX,
# for models/depth-anything-v2-metric-indoor-small.
#
# There is no official browser build of this model, so this makes one from the
# official weights. It writes a full precision and a half precision file and
# compares both with the original at four picture sizes. Only the half
# precision one (50 MB) is in the repo.
#
#   python3 -m venv venv
#   ./venv/bin/pip install torch transformers onnx onnxruntime
#   ./venv/bin/python tools/convert-metric-depth.py out
#   cp out/config.json out/preprocessor_config.json models/depth-anything-v2-metric-indoor-small/
#   cp out/onnx/model_fp16.onnx models/depth-anything-v2-metric-indoor-small/onnx/
#
# Done with torch 2.8.0, transformers 4.57.6, onnx 1.19.1, onnxruntime 1.19.2.

import sys, warnings, json, os, shutil
warnings.filterwarnings("ignore")
import torch, numpy as np, onnx, onnxruntime as ort
from transformers import AutoModelForDepthEstimation
from huggingface_hub import hf_hub_download
from onnxruntime.transformers import float16

SRC = "depth-anything/Depth-Anything-V2-Metric-Indoor-Small-hf"
OUT = sys.argv[1]
os.makedirs(OUT + "/onnx", exist_ok=True)

model = AutoModelForDepthEstimation.from_pretrained(SRC).eval()
print("params (M):", round(sum(p.numel() for p in model.parameters())/1e6, 1), "| depth_estimation_type:", model.config.depth_estimation_type, "| max_depth:", model.config.max_depth)

class Wrap(torch.nn.Module):
    def __init__(self, m): super().__init__(); self.m = m
    def forward(self, pixel_values): return self.m(pixel_values=pixel_values).predicted_depth

dummy = torch.randn(1, 3, 518, 518)
fp32 = OUT + "/onnx/model.onnx"
# The head turns its output size into plain numbers with int(), which fixes
# the size of the picture during conversion. Same code without the int().
import types
from torch import nn
def head_forward(self, hidden_states, patch_height, patch_width):
    hidden_states = hidden_states[self.head_in_index]
    d = self.conv1(hidden_states)
    d = nn.functional.interpolate(d, (patch_height * self.patch_size, patch_width * self.patch_size), mode="bilinear", align_corners=True)
    d = self.conv2(d)
    d = self.activation1(d)
    d = self.conv3(d)
    d = self.activation2(d) * self.max_depth
    return d.squeeze(dim=1)
model.head.forward = types.MethodType(head_forward, model.head)
torch.onnx.export(Wrap(model), (dummy,), fp32, input_names=["pixel_values"], output_names=["predicted_depth"],
    dynamic_axes={"pixel_values": {0: "batch", 2: "height", 3: "width"}, "predicted_depth": {0: "batch", 1: "height", 2: "width"}},
    opset_version=17, do_constant_folding=True, dynamo=False)
onnx.checker.check_model(fp32)

m16 = float16.convert_float_to_float16(onnx.load(fp32), keep_io_types=True)
fp16 = OUT + "/onnx/model_fp16.onnx"
onnx.save(m16, fp16)

for f in ["config.json", "preprocessor_config.json"]:
    shutil.copy(hf_hub_download(SRC, f), OUT + "/" + f)

# compare on inputs of several sizes
torch.manual_seed(0)
model = AutoModelForDepthEstimation.from_pretrained(SRC).eval()
for size in [(518, 518), (392, 392), (294, 392), (224, 224)]:
    x = torch.rand(1, 3, *size) * 2 - 1
    # something with structure, not only noise
    yy, xx = torch.meshgrid(torch.linspace(-1, 1, size[0]), torch.linspace(-1, 1, size[1]), indexing="ij")
    x[0, 0] = xx; x[0, 1] = yy; x[0, 2] = (xx * yy)
    with torch.no_grad(): ref = model(pixel_values=x).predicted_depth.numpy()
    row = [f"{size[0]}x{size[1]} torch range {ref.min():.2f}..{ref.max():.2f} m"]
    for name, path in [("fp32", fp32), ("fp16", fp16)]:
        out = ort.InferenceSession(path, providers=["CPUExecutionProvider"]).run(None, {"pixel_values": x.numpy()})[0]
        row.append(f"{name} shape {out.shape} max diff {np.abs(out - ref).max():.4f} m")
    print(" | ".join(row))
for f in sorted(os.listdir(OUT + "/onnx")): print(f, round(os.path.getsize(OUT + "/onnx/" + f)/1e6, 1), "MB")
