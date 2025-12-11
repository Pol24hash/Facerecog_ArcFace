import os
from typing import Optional, Tuple

import cv2
import numpy as np
from PIL import Image
import onnxruntime as ort

BASE_DIR = os.path.dirname(__file__)
MODEL_DIR = os.path.join(BASE_DIR, "models")
MODEL_PATH = os.path.join(MODEL_DIR, "arcface.onnx")

_session: Optional[ort.InferenceSession] = None


def _get_session() -> ort.InferenceSession:
    global _session

    if _session is not None:
        return _session

    if not os.path.exists(MODEL_PATH):
        raise RuntimeError(
            f"ArcFace ONNX model not found at {MODEL_PATH}. "
            "Please download arcface.onnx and place it in backend/models/arcface.onnx."
        )

    _session = ort.InferenceSession(
        MODEL_PATH,
        providers=["CPUExecutionProvider"],
    )
    return _session


def _detect_and_crop_face(
    image_bytes: bytes,
) -> Tuple[Optional[Image.Image], Optional[Tuple[int, int, int, int]]]:
    """
    Detect largest face, return cropped PIL image and bounding box (x, y, w, h)
    in original image coordinates.
    """
    file_bytes = np.asarray(bytearray(image_bytes), dtype=np.uint8)
    img_bgr = cv2.imdecode(file_bytes, cv2.IMREAD_COLOR)
    if img_bgr is None:
        return None, None

    gray = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2GRAY)
    face_cascade = cv2.CascadeClassifier(
        os.path.join(cv2.data.haarcascades, "haarcascade_frontalface_default.xml")
    )
    faces = face_cascade.detectMultiScale(gray, scaleFactor=1.3, minNeighbors=5)

    if len(faces) == 0:
        return None, None

    # largest face
    x, y, w, h = max(faces, key=lambda b: b[2] * b[3])
    face_bgr = img_bgr[y : y + h, x : x + w]

    face_rgb = cv2.cvtColor(face_bgr, cv2.COLOR_BGR2RGB)
    face_pil = Image.fromarray(face_rgb)
    return face_pil, (int(x), int(y), int(w), int(h))


def _preprocess_for_arcface(face_img: Image.Image) -> np.ndarray:
    """Preprocess face for ArcFace ONNX."""
    img = face_img.resize((112, 112))
    img_np = np.asarray(img).astype("float32")

    # Normalize: (pixel - 127.5) / 127.5
    img_np = (img_np - 127.5) / 127.5

    # HWC -> CHW and add batch dimension: (1, 3, 112, 112)
    img_np = np.transpose(img_np, (2, 0, 1))
    img_np = np.expand_dims(img_np, axis=0)

    return img_np


def get_face_encoding_and_box(
    image_bytes: bytes,
) -> Tuple[Optional[np.ndarray], Optional[Tuple[int, int, int, int]]]:
    """
    Return (512-dim embedding, (x,y,w,h)) or (None, None) if no face.
    """
    face_img, box = _detect_and_crop_face(image_bytes)
    if face_img is None:
        print("No face detected")
        return None, None

    session = _get_session()
    input_name = session.get_inputs()[0].name

    input_tensor = _preprocess_for_arcface(face_img)
    print("Input tensor shape:", input_tensor.shape)

    outputs = session.run(None, {input_name: input_tensor})
    embedding = outputs[0][0]

    print("Model output shape:", embedding.shape)

    # Ensure output is 512-dimensional
    if embedding.shape != (512,):
        print("Warning: output shape is", embedding.shape, "not (512,)")
        embedding = embedding.flatten()[:512]
        print("Reshaped to:", embedding.shape)

    # L2 normalize embedding
    norm = np.linalg.norm(embedding)
    if norm > 0:
        embedding = embedding / norm

    print("Final embedding shape:", embedding.shape)

    return embedding.astype("float32"), box


def compare_faces(
    known_encoding: np.ndarray,
    unknown_encoding: np.ndarray,
    tolerance: float = 0.07,
) -> Tuple[bool, float]:
    distance = float(np.linalg.norm(known_encoding - unknown_encoding))
    print(f"Distance: {distance}, Threshold: {tolerance}")
    confidence = max(0.0, 1.0 - distance)
    match = distance <= tolerance
    return match, confidence
