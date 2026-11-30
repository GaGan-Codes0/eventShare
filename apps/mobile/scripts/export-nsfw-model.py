"""
Makes assets/models/nsfw_marqo_384.onnx, the on-device check that stops nude or sexual photos
from being uploaded (src/features/safety/screen.ts).

Source: Marqo/nsfw-image-detection-384 on Hugging Face (Apache-2.0), a ViT-Tiny/16 at 384x384
fine-tuned on 220k photos, drawings and AI images. Pinned to one revision and checked by SHA-256.

    python -m venv venv && venv/bin/pip install torch 'timm>=1.0,<2' onnx onnxruntime safetensors
    curl -LO https://huggingface.co/Marqo/nsfw-image-detection-384/resolve/<REVISION>/model.safetensors
    venv/bin/python scripts/export-nsfw-model.py model.safetensors assets/models/nsfw_marqo_384.onnx

The ONNX file takes 1x3x384x384 float RGB scaled to [-1, 1] ((x / 255 - 0.5) / 0.5) and gives
`probs`, 1x2: [P(nsfw), P(sfw)] (softmax already applied).
"""

import hashlib
import sys

import onnx
import timm
import torch
from safetensors.torch import load_file

REVISION = '0c26ec22111b83f106d72a55f611ec35962bcb65'
SHA256 = '6bf2e0f64a1d20169736c2836e3a787b12379fdc08ba87f7d94a7a3d58eeefce'
SIZE = 384


class WithSoftmax(torch.nn.Module):
    def __init__(self, net):
        super().__init__()
        self.net = net

    def forward(self, x):
        return self.net(x).softmax(dim=-1)


def main(weights: str, out: str):
    digest = hashlib.sha256(open(weights, 'rb').read()).hexdigest()
    if digest != SHA256:
        sys.exit(f'{weights}: SHA-256 {digest} is not revision {REVISION}')
    net = timm.create_model('vit_tiny_patch16_384', pretrained=False, num_classes=2)
    net.load_state_dict(load_file(weights))
    model = WithSoftmax(net).eval()
    with torch.no_grad():
        torch.onnx.export(
            model,
            torch.zeros(1, 3, SIZE, SIZE),
            out,
            input_names=['input'],
            output_names=['probs'],
            opset_version=17,
            dynamo=False,
        )
    m = onnx.load(out)
    onnx.checker.check_model(m)
    m.doc_string = f'Marqo/nsfw-image-detection-384@{REVISION} (Apache-2.0). Output probs = [nsfw, sfw].'
    onnx.save(m, out)
    print('wrote', out)


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])
