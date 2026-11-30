# On-device models

All run on the phone through `modules/face-runtime` (ONNX Runtime). None of them send anything anywhere.

| File | What it does | Source | Licence |
|---|---|---|---|
| `face_detection_yunet_2023mar.onnx` | Finds faces (Find my photos) | OpenCV Zoo, YuNet | see OpenCV Zoo |
| `face_recognition_sface_2021dec_int8.onnx` | Faceprints (Find my photos) | OpenCV Zoo, SFace | see OpenCV Zoo |
| `nsfw_marqo_384.onnx` | Refuses nude or sexual photos and videos before upload (`src/features/safety/screen.ts`) | [Marqo/nsfw-image-detection-384](https://huggingface.co/Marqo/nsfw-image-detection-384) at revision `0c26ec22111b83f106d72a55f611ec35962bcb65`, exported with `scripts/export-nsfw-model.py` | Apache-2.0, © Marqo |

## nsfw_marqo_384.onnx

- A ViT-Tiny/16 at 384×384, fine-tuned by Marqo on 220,000 images (photos, drawings, AI images).
  Input `input` 1×3×384×384 RGB scaled to −1…1; output `probs` 1×2 = [nsfw, sfw].
- Checked against Marqo's own PyTorch pipeline: the ONNX file gives the same scores to within 2e-6,
  including when run by the app's ONNX Runtime 1.30 in the iOS Simulator (about 60 ms a photo).
- Threshold 0.7 (`NSFW_BLOCK_AT`). Marqo's test set: about 96–97% of NSFW images caught at that
  setting. On 450 COCO photos chosen for hard cases (beach, swimwear, babies, bathrooms, bedrooms,
  weddings), 3 were refused: a woman in lingerie on a bed, a child asleep with a dummy, and a
  pregnant belly with writing on it.
- Like any model it can be wrong, in both directions. Borderline pictures can move ±0.1–0.2 with
  small changes in resizing. Hosts can still remove photos, and guests can report them.
- It detects nudity and sexual content. It does not detect other illegal material (for example,
  known abuse imagery, which needs hash matching against a database such as PhotoDNA, server-side).
