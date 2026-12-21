"""Offline encoder. Read JSON arrays from stdin and emit one response per line."""
import base64
import hashlib
import json
from pathlib import Path
import sys


def load(directory):
    import numpy as np
    import onnxruntime as rt
    from tokenizers import Tokenizer

    root = Path(directory)
    for name, digest in (
        ("model_quantized.onnx", "66fc00f5f29afcaff34092e1bdd20008ca3918265a82fb9695a551e510cc4ebc"),
        ("tokenizer.json", "b60b6b43406a48bf3638526314f3d232d97058bc93472ff2de930d43686fa441"),
    ):
        with (root / name).open("rb") as stream:
            if hashlib.file_digest(stream, "sha256").hexdigest() != digest:
                raise ValueError("Unexpected encoder file")
    options = rt.SessionOptions()
    options.intra_op_num_threads = 4
    session = rt.InferenceSession(str(root / "model_quantized.onnx"), sess_options=options,
                                  providers=["CPUExecutionProvider"])
    tokenizer = Tokenizer.from_file(str(root / "tokenizer.json"))
    tokenizer.enable_truncation(128)
    tokenizer.enable_padding(pad_id=1, pad_token="<pad>")

    def encode(texts):
        if not isinstance(texts, list) or not 1 <= len(texts) <= 16:
            raise ValueError("Invalid batch")
        encoded = tokenizer.encode_batch(texts)
        ids = np.asarray([item.ids for item in encoded], dtype=np.int64)
        mask = (ids != 1).astype(np.int64)
        features = session.run(None, {"input_ids": ids, "attention_mask": mask,
                                      "token_type_ids": np.zeros_like(ids)})[0]
        mean = (features * mask[:, :, None]).sum(1) / mask.sum(1, keepdims=True)
        vectors = mean / np.linalg.norm(mean, axis=1, keepdims=True)
        if vectors.shape != (len(texts), 384) or not np.isfinite(vectors).all():
            raise ValueError("Invalid vector")
        return vectors.astype("<f4")

    return encode


if __name__ == "__main__":
    encode_batch = load(sys.argv[1])
    for line in sys.stdin.buffer:
        result = encode_batch(json.loads(line))
        print(base64.b64encode(result.tobytes()).decode("ascii"), flush=True)
